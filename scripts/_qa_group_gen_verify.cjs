/**
 * QA 独立验证：「按分组生成」前端改动的真机 E2E（只读产品代码，不 commit）。
 * 复用 scripts/_verify_group_generate.cjs 的登录方式：SP 主账号 13800000001/dev123456。
 *
 * 步骤：
 *  1. 登录 SP 拿 token；
 *  2. GET /projects 选一个有 schema 且 pages 非空的作品作 templateId（与前端 openGenerate 过滤同口径）；
 *  3. 找/建含 GUEST_LIST 成员的营销分组；
 *  4. 用与前端完全相同的 body 形状 POST /marketing-groups/:id/generate { templateId, ownerType:'ORG' }；
 *     - 200 → 记录 projectId/jobId/rendered/skippedLists，轮询 job 到终态；
 *     - 402 QUOTA_EXCEEDED → 记录 remaining（端点工作正常的证明），购买 20 人次后重调拿 200+jobId；
 *     - 409 RENDER_IN_PROGRESS → 等 15s 重试一次；
 *     - 400 TEMPLATE_CHANGED → 分组已绑其他模板，新建分组重试；
 *  5. 错误分支：伪造 templateId → 期望 400 TEMPLATE_INVALID 且 message 是人话。
 */
const BASE = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const SP = { type: 'phone', account: '13800000001', password: 'dev123456' };

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log(`  [PASS] ${name}`); }
  else { fail++; console.log(`  [FAIL] ${name}${extra !== undefined ? ' -> ' + extra : ''}`); }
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

/** 前端 openGenerate 的模板过滤口径：(draftSchema ?? schema) 有 pages 才留；无 schema 保留 */
function frontendTplFilter(list) {
  return (Array.isArray(list) ? list : []).filter((p) => {
    const schema = p.draftSchema ?? p.schema;
    return schema ? Boolean(schema?.pages?.length) : true;
  });
}

/** 轮询 job 到终态 */
async function pollJob(token, jobId) {
  let job = null;
  for (let i = 0; i < 80; i++) {
    const j = await req('GET', `/invitations/jobs/${jobId}?ownerType=ORG`, { token });
    job = j.data;
    if (job && ['SUCCESS', 'PARTIAL', 'FAILED'].includes(job.status)) break;
    await sleep(2500);
  }
  return job;
}

async function main() {
  console.log('=== QA E2E：按分组生成（前端改动验证） ===');
  const sp = await login(SP);
  console.log('登录 SP 成功');

  // ── 1. 选模板（与前端同口径） ──
  console.log('\n[1] GET /projects 选模板');
  const projs = await req('GET', '/projects', { token: sp });
  const usable = frontendTplFilter(projs.data);
  console.log(`  作品总数 ${Array.isArray(projs.data) ? projs.data.length : '?'}，前端过滤后可用 ${usable.length}`);
  if (!usable.length) {
    console.log('  [SKIP] 无合格模板（无 schema 或 pages 为空），E2E 功能部分跳过');
    return;
  }
  const tpl = usable[0];
  const schema = tpl.draftSchema ?? tpl.schema;
  console.log(`  选用模板: ${tpl.id} (${tpl.title}) pages=${schema?.pages?.length}`);
  ok('模板含 id/title/schema/draftSchema 字段',
    typeof tpl.id === 'string' && typeof tpl.title === 'string' && 'schema' in tpl && 'draftSchema' in tpl,
    JSON.stringify(Object.keys(tpl)));

  // ── 2. 找含 GUEST_LIST 成员的分组；没有则新建 ──
  console.log('\n[2] 准备含 GUEST_LIST 成员的营销分组');
  const groups = await req('GET', '/marketing-groups', { token: sp });
  let groupId = null, glCount = 0, created = false;
  if (Array.isArray(groups.data)) {
    for (const g of groups.data) {
      const d = await req('GET', `/marketing-groups/${g.id}`, { token: sp });
      const n = (d.data?.members ?? []).filter((m) => m.memberType === 'GUEST_LIST').length;
      if (n > 0) { groupId = g.id; glCount = n; console.log(`  复用分组 ${g.id}（${g.name}），GUEST_LIST 成员 ${n} 个`); break; }
    }
  }
  if (!groupId) {
    const cands = await req('GET', '/marketing-groups/candidates?memberType=GUEST_LIST', { token: sp });
    const list = Array.isArray(cands.data) ? cands.data : [];
    console.log(`  GUEST_LIST 候选 ${list.length} 个`);
    if (!list.length) { console.log('  [SKIP] 无 GUEST_LIST 候选，无法构造分组，E2E 功能部分跳过'); return; }
    const c = await req('POST', '/marketing-groups', {
      token: sp, body: { name: `QA验证分组-${Date.now()}`, description: 'qa e2e verify' },
    });
    groupId = c.data?.id;
    if (!groupId) { console.log('  [FAIL] 新建分组失败', JSON.stringify(c.data)); fail++; return; }
    const add = await req('POST', `/marketing-groups/${groupId}/members`, {
      token: sp, body: { members: [{ memberType: 'GUEST_LIST', memberId: list[0].id }] },
    });
    glCount = 1; created = true;
    console.log(`  新建分组 ${groupId}，添加成员 ${list[0].id}（${list[0].label}）-> ${add.status} ${JSON.stringify(add.data)}`);
    ok('新建分组并添加 GUEST_LIST 成员', add.status === 200 || add.status === 201, add.status);
  }

  // ── 3. 与前端完全相同的 body 调 generate ──
  console.log('\n[3] POST /marketing-groups/:id/generate { templateId, ownerType: "ORG" }（无 subject，SP 直登）');
  const gen = (tid, gid = groupId) => req('POST', `/marketing-groups/${gid}/generate`, {
    token: sp, body: { templateId: tid, ownerType: 'ORG' },
  });

  let r = await gen(tpl.id);
  console.log('  响应:', r.status, JSON.stringify(r.data));
  let projectId = null, jobId = null;

  if (r.status === 409 && r.data?.code === 'RENDER_IN_PROGRESS') {
    console.log('  409 RENDER_IN_PROGRESS：等 15s 重试一次');
    await sleep(15000);
    r = await gen(tpl.id);
    console.log('  重试响应:', r.status, JSON.stringify(r.data));
  }

  if (r.status === 400 && r.data?.code === 'TEMPLATE_CHANGED') {
    console.log('  400 TEMPLATE_CHANGED：分组已绑其他模板，新建分组重试');
    const cands = await req('GET', '/marketing-groups/candidates?memberType=GUEST_LIST', { token: sp });
    const list = Array.isArray(cands.data) ? cands.data : [];
    if (list.length) {
      const c = await req('POST', '/marketing-groups', {
        token: sp, body: { name: `QA验证分组-${Date.now()}`, description: 'qa e2e verify (retry)' },
      });
      await req('POST', `/marketing-groups/${c.data.id}/members`, {
        token: sp, body: { members: [{ memberType: 'GUEST_LIST', memberId: list[0].id }] },
      });
      groupId = c.data.id; created = true;
      r = await gen(tpl.id);
      console.log('  新分组响应:', r.status, JSON.stringify(r.data));
    }
  }

  if (r.status === 200) {
    projectId = r.data?.projectId; jobId = r.data?.jobId;
    ok('200 且返回 projectId/jobId/rendered/skippedLists',
      !!projectId && typeof jobId === 'string' && typeof r.data?.rendered === 'number' && Array.isArray(r.data?.skippedLists),
      JSON.stringify(r.data));
    console.log(`  ★ 首调即 200: projectId=${projectId} jobId=${jobId} rendered=${r.data?.rendered} skipped=${JSON.stringify(r.data?.skippedLists)} newCycle=${r.data?.newCycle}`);
  } else if (r.status === 402 && r.data?.code === 'QUOTA_EXCEEDED') {
    ok('402 QUOTA_EXCEEDED 且 remaining 为 number（端点工作正常的证明）',
      typeof r.data?.remaining === 'number', JSON.stringify(r.data));
    ok('message 是人话', typeof r.data?.message === 'string' && r.data.message.length > 0, r.data?.message);
    console.log(`  remaining=${r.data?.remaining} message=${r.data?.message}`);
    // 402 前服务端应已建项目并写回分组（createProject 在 batchGenerate 之前）
    const g = await req('GET', `/marketing-groups/${groupId}`, { token: sp });
    projectId = g.data?.projectId ?? null;
    console.log('  分组 projectId:', projectId);
    ok('402 后分组已绑定 projectId', !!projectId, g.data?.projectId);
    if (projectId) {
      const p = await req('POST', '/invitations/purchase', {
        token: sp, body: { projectId, headcount: 20, ownerType: 'ORG' },
      });
      console.log('  purchase 响应:', p.status, JSON.stringify(p.data).slice(0, 200));
      ok('purchase 20 人次成功', (p.status === 200 || p.status === 201), p.status);
      const r2 = await gen(tpl.id);
      console.log('  购买后重调:', r2.status, JSON.stringify(r2.data));
      if (r2.status === 200) {
        jobId = r2.data?.jobId;
        ok('购买后 200 且复用同一 projectId', r2.data?.projectId === projectId, `${r2.data?.projectId} vs ${projectId}`);
        ok('返回 jobId', typeof jobId === 'string' && jobId.length > 0, jobId);
        console.log(`  ★ rendered=${r2.data?.rendered} skippedLists=${JSON.stringify(r2.data?.skippedLists)} newCycle=${r2.data?.newCycle}`);
      } else {
        ok('购买后重调返回 200', false, `${r2.status} ${JSON.stringify(r2.data)}`);
      }
    }
  } else {
    ok('generate 返回可解释状态（200/402/409）', false, `${r.status} ${JSON.stringify(r.data)}`);
  }

  // ── 4. 轮询 job 到终态 ──
  if (jobId) {
    console.log('\n[4] 轮询 job 到终态');
    const job = await pollJob(sp, jobId);
    console.log('  job 终态:', JSON.stringify(job)?.slice(0, 300));
    ok('job 到达终态（SUCCESS/PARTIAL/FAILED）',
      !!job && ['SUCCESS', 'PARTIAL', 'FAILED'].includes(job.status), job?.status ?? JSON.stringify(job));
    if (job) console.log(`  status=${job.status} succeeded=${job.succeeded ?? '?'} total=${job.total ?? '?'}`);
  } else {
    console.log('\n[4] 无 jobId，跳过轮询');
  }

  // ── 5. 错误分支：伪造 templateId → 400 TEMPLATE_INVALID ──
  console.log('\n[5] 错误分支：伪造 templateId');
  const bad = await gen('qa_bogus_template_id_zzz_999');
  console.log('  响应:', bad.status, JSON.stringify(bad.data));
  ok('400 TEMPLATE_INVALID', bad.status === 400 && bad.data?.code === 'TEMPLATE_INVALID', JSON.stringify(bad.data));
  ok('message 是人话（模板不存在或已失效）',
    typeof bad.data?.message === 'string' && bad.data.message.length >= 4, bad.data?.message);

  if (created) console.log(`\n（本次新建了验证分组 ${groupId}，保留在 dev 库中）`);
  console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => { console.error('脚本异常', e); process.exit(1); });
