/**
 * effectiveUser 身份改写修复的真机验证（只读 API + 业务写入，不动 DB）。
 *
 * 背景缺陷：POST /api/marketing-groups/:id/generate 在 ADMIN「用户视角」监督窗口
 * （body 带 subject=<被视察SP的userId>）下恒报 400 TEMPLATE_INVALID——根因是
 * generate() 内 resolveScope 的 userId 恒为 ADMIN 自身，模板归属预检
 * （Project.userId === scope.userId）恒不命中。
 * 修复：marketing-group.service.ts generate() 参数校验后插入 effectiveUser
 * 身份改写（对标 invitation.controller.ts:50-56），resolveOrgId/resolveScope
 * 均改走 effectiveUser。
 *
 * 覆盖：
 *  用例 1（缺陷复现路径）：ADMIN+subject 生成 → 期望 200 {projectId, jobId, rendered, skippedLists}
 *     - 409 RENDER_IN_PROGRESS → 等 18s 重试（最多 4 轮），成功算通过
 *     - 402 QUOTA_EXCEEDED → 记录 remaining，purchase 20 人次后重试；仍 402 记额度问题
 *  用例 2（回归）：SP 直登（body 不带 subject）同分组同模板生成 → 200/409 均可解释
 *  用例 3（越界仍挡住）：ADMIN+subject 但 templateId 用不属于该 SP 的假 id
 *     → 仍 400 TEMPLATE_INVALID（证明归属校验没被改松）
 *
 * 登录/请求写法复用 scripts/_verify_group_generate.cjs（type:'phone' + accessToken）。
 * 账号：ADMIN 13800000002/dev123456；SP 主账号 13800000001/dev123456。
 */
const BASE = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const ADMIN = { type: 'phone', account: '13800000002', password: 'dev123456' };
const SP = { type: 'phone', account: '13800000001', password: 'dev123456' };

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${extra !== undefined ? ' → ' + extra : ''}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(method, path, { token, body } = {}) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(BASE + path, {
      method, headers, body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 429) { await sleep(2000 * (attempt + 1)); continue; }
    let data = null;
    try { data = await res.json(); } catch { /* no body */ }
    return { status: res.status, data };
  }
  throw new Error('rate-limited: ' + method + ' ' + path);
}

async function login(acc) {
  const { status, data } = await req('POST', '/auth/login', { body: acc });
  if (status !== 200 || !data?.accessToken) throw new Error(`login failed (${status}): ${JSON.stringify(data)}`);
  return data.accessToken;
}

/** 409 RENDER_IN_PROGRESS 时等待重试的 generate 包装（最多 4 轮，每轮 18s） */
async function genWithRenderRetry(token, groupId, body) {
  let last = null;
  for (let round = 1; round <= 4; round++) {
    last = await req('POST', `/marketing-groups/${groupId}/generate`, { token, body });
    if (last.status !== 409 || last.data?.code !== 'RENDER_IN_PROGRESS') return last;
    console.log(`  … 409 RENDER_IN_PROGRESS（第 ${round} 轮），等 18s 重试`);
    await sleep(18000);
  }
  return last;
}

async function main() {
  console.log('=== effectiveUser 修复验证：ADMIN 监督窗口 generate ===');
  const adminTok = await login(ADMIN);
  const spTok = await login(SP);

  // SP 的 userId（登录后从 GET /auth/me 拿，与前端口径一致）
  const me = await req('GET', '/auth/me', { token: spTok });
  const spId = me.data?.id;
  console.log('SP userId:', spId, 'role:', me.data?.role);
  ok('SP 登录并取到 userId', typeof spId === 'string' && spId.length > 0, JSON.stringify(me.data)?.slice(0, 120));

  // ── 夹具：ADMIN 带 subject 找成员含 GUEST_LIST 的分组（没有就建并加成员）──
  const groups = await req('GET', `/marketing-groups?subject=${spId}`, { token: adminTok });
  let groupId = null;
  if (Array.isArray(groups.data)) {
    for (const g of groups.data) {
      const detail = await req('GET', `/marketing-groups/${g.id}?subject=${spId}`, { token: adminTok });
      const hasGuest = Array.isArray(detail.data?.members)
        && detail.data.members.some((m) => m.memberType === 'GUEST_LIST');
      if (hasGuest) { groupId = g.id; console.log(`选中分组 ${g.id}（${g.name}，GUEST_LIST 成员就绪）`); break; }
    }
  }
  if (!groupId) {
    console.log('无含 GUEST_LIST 成员的分组，新建并添加成员…');
    const cands = await req('GET', `/marketing-groups/candidates?memberType=GUEST_LIST&subject=${spId}`, { token: adminTok });
    if (!Array.isArray(cands.data) || cands.data.length === 0) throw new Error('GUEST_LIST 候选为空，无法构造夹具');
    const created = await req('POST', '/marketing-groups', {
      token: adminTok,
      body: { name: `effuser-fix-${Date.now()}`, subject: spId },
    });
    groupId = created.data?.id;
    const add = await req('POST', `/marketing-groups/${groupId}/members`, {
      token: adminTok,
      body: { members: [{ memberType: 'GUEST_LIST', memberId: cands.data[0].id }], subject: spId },
    });
    console.log('新建分组:', groupId, '添加成员:', JSON.stringify(add.data));
  }
  ok('拿到含 GUEST_LIST 成员的分组', typeof groupId === 'string' && groupId.length > 0, groupId);

  // 分组当前绑定状态（决定走「已绑定/未绑定」分支，仅用于选择 templateId 与解释结果）
  const gDetail = await req('GET', `/marketing-groups/${groupId}?subject=${spId}`, { token: adminTok });
  const boundProjectId = gDetail.data?.projectId ?? null;
  console.log('分组当前绑定 projectId:', boundProjectId);

  // ── templateId：优先分组已绑定项目的模板；否则取 SP 名下 schema.pages 非空的作品 ──
  let templateId = null;
  if (boundProjectId) {
    const bp = await req('GET', `/invitations/projects/${boundProjectId}?ownerType=ORG&subject=${spId}`, { token: adminTok });
    templateId = bp.data?.templateId ?? null;
    console.log('绑定项目模板 templateId:', templateId, '（响应', bp.status + '）');
  }
  if (!templateId) {
    const projects = await req('GET', `/projects?subject=${spId}`, { token: adminTok });
    const withPages = Array.isArray(projects.data)
      ? projects.data.find((p) => Array.isArray(p?.schema?.pages) && p.schema.pages.length > 0)
      : null;
    templateId = withPages?.id ?? null;
    console.log('SP 名下作品（schema.pages 非空）选为 templateId:', templateId, '标题:', withPages?.title);
  }
  ok('拿到 templateId', typeof templateId === 'string' && templateId.length > 0, templateId);

  // ── 用例 1（缺陷复现路径）：ADMIN+subject 生成 ──
  console.log('\n[用例 1] ADMIN 带 subject 调 generate（修复前恒 400 TEMPLATE_INVALID）');
  let case1 = await genWithRenderRetry(adminTok, groupId, { templateId, ownerType: 'ORG', subject: spId });
  console.log('  响应:', case1.status, JSON.stringify(case1.data));
  if (case1.status === 402 && case1.data?.code === 'QUOTA_EXCEEDED') {
    console.log(`  402 QUOTA_EXCEEDED，remaining=${case1.data?.remaining}（额度问题，非本缺陷）→ purchase 20 人次后重试`);
    // 402 时 createProject 已执行并写回分组，先取 projectId 再购买
    const g2 = await req('GET', `/marketing-groups/${groupId}?subject=${spId}`, { token: adminTok });
    const pid = g2.data?.projectId ?? null;
    console.log('  402 后分组绑定的 projectId:', pid);
    if (pid) {
      const p = await req('POST', '/invitations/purchase', {
        token: adminTok,
        body: { projectId: pid, headcount: 20, ownerType: 'ORG', subject: spId },
      });
      console.log('  purchase 响应:', p.status, JSON.stringify(p.data).slice(0, 200));
      case1 = await genWithRenderRetry(adminTok, groupId, { templateId, ownerType: 'ORG', subject: spId });
      console.log('  purchase 后重试 generate:', case1.status, JSON.stringify(case1.data));
    }
  }
  if (case1.status === 200) {
    ok('200 成功（修复生效：监督窗口不再恒 400）', true);
    ok('projectId 为 string', typeof case1.data?.projectId === 'string' && case1.data.projectId.length > 0, case1.data?.projectId);
    ok('rendered 为 number', typeof case1.data?.rendered === 'number', case1.data?.rendered);
    ok('skippedLists 为数组', Array.isArray(case1.data?.skippedLists), JSON.stringify(case1.data?.skippedLists));
    ok('jobId 为 string|null', case1.data?.jobId === null || typeof case1.data?.jobId === 'string', JSON.stringify(case1.data?.jobId));
  } else if (case1.status === 402 && case1.data?.code === 'QUOTA_EXCEEDED') {
    ok('402 QUOTA_EXCEEDED（purchase 后仍不足，属额度问题非本缺陷）', true, JSON.stringify(case1.data));
  } else {
    ok('200 成功（修复生效）', false, `${case1.status} ${JSON.stringify(case1.data)}`);
  }

  // ── 用例 1b（补充）：未绑定分组 + 新模板，走 createProject 全链路 ──
  // 用例 1 命中「已绑定项目」路径（rendered=0 为无待渲）；修复方案同时覆盖
  // createProject 内部 mustGetOwnedTemplate / batchRenderProject.create 的落主张，
  // 故补一轮未绑定分组 + 与当前绑定模板不同的新模板，期望 200 且新建项目
  // （projectId 与用例 1 不同）。临时分组验证后删除，不留库。
  console.log('\n[用例 1b] ADMIN 带 subject + 未绑定新分组 + 新模板（createProject 全链路）');
  {
    // 复用当前分组成员（已知有记录），保证并集非空
    const members = (gDetail.data?.members ?? []).filter((m) => m.memberType === 'GUEST_LIST');
    const created = await req('POST', '/marketing-groups', {
      token: adminTok,
      body: { name: `effuser-fix-tmp-${Date.now()}`, subject: spId },
    });
    const tmpGroupId = created.data?.id;
    console.log('  临时分组:', tmpGroupId, '成员数:', members.length);
    if (tmpGroupId && members.length > 0) {
      await req('POST', `/marketing-groups/${tmpGroupId}/members`, {
        token: adminTok,
        body: { members: members.map((m) => ({ memberType: 'GUEST_LIST', memberId: m.memberId })), subject: spId },
      });
      // 选一个与当前绑定模板不同、schema.pages 非空的作品
      const projects = await req('GET', `/projects?subject=${spId}`, { token: adminTok });
      const alt = Array.isArray(projects.data)
        ? projects.data.find((p) => p?.id !== templateId && Array.isArray(p?.schema?.pages) && p.schema.pages.length > 0)
        : null;
      console.log('  新模板 templateId:', alt?.id, '标题:', alt?.title);
      if (alt) {
        let r = await genWithRenderRetry(adminTok, tmpGroupId, { templateId: alt.id, ownerType: 'ORG', subject: spId });
        console.log('  响应:', r.status, JSON.stringify(r.data));
        if (r.status === 402 && r.data?.code === 'QUOTA_EXCEEDED') {
          console.log(`  402 QUOTA_EXCEEDED，remaining=${r.data?.remaining} → purchase 20 后重试`);
          const g3 = await req('GET', `/marketing-groups/${tmpGroupId}?subject=${spId}`, { token: adminTok });
          const pid = g3.data?.projectId ?? null;
          if (pid) {
            const p = await req('POST', '/invitations/purchase', {
              token: adminTok,
              body: { projectId: pid, headcount: 20, ownerType: 'ORG', subject: spId },
            });
            console.log('  purchase 响应:', p.status, JSON.stringify(p.data).slice(0, 200));
            r = await genWithRenderRetry(adminTok, tmpGroupId, { templateId: alt.id, ownerType: 'ORG', subject: spId });
            console.log('  purchase 后重试:', r.status, JSON.stringify(r.data));
          }
        }
        if (r.status === 200) {
          ok('200 成功（createProject 路径修复生效）', true);
          ok('projectId 为 string', typeof r.data?.projectId === 'string' && r.data.projectId.length > 0, r.data?.projectId);
          ok('新建/复用的是 SP 作用域项目（projectId 与用例 1 不同）', r.data?.projectId !== case1.data?.projectId,
            `${r.data?.projectId} vs ${case1.data?.projectId}`);
          // newCycle 语义：true=本次新建项目；undefined=402 轮已建或既有项目复用（均为正确行为）
          console.log('  newCycle:', r.data?.newCycle, '（true=本次新建；undefined=402 轮已建/既有项目复用）');
        } else if (r.status === 402 && r.data?.code === 'QUOTA_EXCEEDED') {
          ok('402 QUOTA_EXCEEDED（purchase 后仍不足，属额度问题非本缺陷）', true, JSON.stringify(r.data));
        } else {
          ok('200 成功（createProject 路径修复生效）', false, `${r.status} ${JSON.stringify(r.data)}`);
        }
      } else {
        ok('找到备用模板（pages 非空且不同于当前绑定模板）', false, 'SP 名下无第二个可用作品');
      }
      // 清理临时分组（级联删成员；项目链归属 SP 无害）
      const del = await req('DELETE', `/marketing-groups/${tmpGroupId}`, {
        token: adminTok, body: { subject: spId },
      });
      console.log('  临时分组已删除:', del.status, JSON.stringify(del.data));
    } else {
      ok('创建临时分组并添加成员', false, `tmpGroupId=${tmpGroupId}, members=${members.length}`);
    }
  }

  // ── 用例 2（回归）：SP 直登，body 不带 subject ──
  console.log('\n[用例 2] SP 直登调同一分组 generate（不带 subject，回归）');
  const case2 = await genWithRenderRetry(spTok, groupId, { templateId, ownerType: 'ORG' });
  console.log('  响应:', case2.status, JSON.stringify(case2.data));
  ok('200 或 409 RENDER_IN_PROGRESS（均为可解释结果）',
    case2.status === 200
      ? (typeof case2.data?.projectId === 'string' && typeof case2.data?.rendered === 'number')
      : (case2.status === 409 && case2.data?.code === 'RENDER_IN_PROGRESS'),
    `${case2.status} ${JSON.stringify(case2.data)}`);
  if (case2.status === 200 && case1.status === 200) {
    ok('projectId 与用例 1 一致（同一 SP 作用域复用同一项目）',
      case2.data?.projectId === case1.data?.projectId,
      `${case2.data?.projectId} vs ${case1.data?.projectId}`);
  }

  // ── 用例 3（越界仍挡住）：ADMIN+subject + 不属于该 SP 的假 templateId ──
  console.log('\n[用例 3] ADMIN 带 subject + 假 templateId（越界归属校验）');
  const BOGUS_TPL = 'no_such_template_zzz_999';
  const case3 = await req('POST', `/marketing-groups/${groupId}/generate`, {
    token: adminTok,
    body: { templateId: BOGUS_TPL, ownerType: 'ORG', subject: spId },
  });
  console.log('  响应:', case3.status, JSON.stringify(case3.data));
  ok('400 TEMPLATE_INVALID（归属校验未被改松）',
    case3.status === 400 && case3.data?.code === 'TEMPLATE_INVALID',
    `${case3.status} ${JSON.stringify(case3.data)}`);

  console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => { console.error('脚本异常', e); process.exit(1); });
