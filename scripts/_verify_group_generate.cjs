/**
 * 「按分组一键生成」POST /api/marketing-groups/:id/generate 真机验证（策划文档 §3.2）。
 *
 * 覆盖：
 *  A. 空分组            → 400 EMPTY_GROUP「请先添加成员」
 *  B. 非服务商账号      → 403 FORBIDDEN_SCOPE（任务指定账号 13900001001 是无员工绑定的 USER，
 *                         说明为何必须改用 SP 主账号 13800000001 验证）
 *  C. 正常分组首调      → 402 QUOTA_EXCEEDED（响应体带 remaining）；分组 projectId 已绑定
 *  D. purchase 后再调   → 200 { projectId(同上), jobId, rendered:14 }
 *  E. 换模板            → 400 TEMPLATE_CHANGED「该分组已绑定其他模板，请新建分组」
 *  F. 伪造模板 id       → 400 TEMPLATE_INVALID（而非 TEMPLATE_CHANGED：归属预检先于模板比对）
 *  G. GuestTemplate id  → 400 TEMPLATE_INVALID（sys_wedding_invite 是名单字段模板，不是请柬作品）
 *  H. 重复同模板        → 复用同一 projectId、不新建项目（409 RENDER_IN_PROGRESS 亦属正确行为）
 *  I. 参数校验          → 400 INVALID_PARAMS（缺 templateId / ownerType 非法 / CLIENT 缺 clientId）
 *  J. DB 断言           → 分组已绑定；(templateId,主名单) 项目恰 1 个；勾选 14 条
 *
 * 脚本开始会做「夹具复位」：解绑分组并清理上次运行创建的项目链，保证可重复执行。
 * 注意：本脚本会真实创建项目、购买额度并发起渲染（预期行为）。
 * 账号说明：任务描述的 13900001001/Test123456 是普通 USER 且无 OrgStaff 绑定，
 * resolveOrgId 必抛 403；分组/名单归属 dev_provider_001，故用 SP 主账号 13800000001/dev123456。
 */
const BASE = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const SP = { type: 'phone', account: '13800000001', password: 'dev123456' }; // dev_provider_001 / SERVICE_PROVIDER
const PLAIN_USER = { type: 'phone', account: '13900001001', password: 'Test123456' };

const GROUP_GOOD = 'cmv4q0ejh00005e5n2z5hwdo6'; // 吐鲁番·葡萄节邀请函（2 个 GUEST_LIST 成员，合计 14 条记录）
const GROUP_EMPTY = 'cmv4q13zt00015e5nbze31ydg'; // 甜蜜时刻（0 成员）
const TPL_A = 'cmu221egi000825o7aosljmxm'; // Project「吐鲁番·葡萄节邀请函」（userId=dev_provider_001）
const TPL_B = 'cmtzy2ulj000ng8alj4v9ijvh'; // Project「学术交流邀请函」（userId=dev_provider_001）
const TPL_BOGUS = 'no_such_template_zzz_999';
const TPL_GUEST = 'sys_wedding_invite'; // GuestTemplate（名单字段模板），不是 Project
const PRIMARY_LIST = 'cmv4w2jmx001q8fgzqoqmf3gb'; // 主名单（第一个通过校验的成员，0 条记录）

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

/** 夹具复位：解绑分组 + 清理上次运行创建的项目链（含孤儿项目），保证脚本可重复执行 */
async function resetFixture() {
  const { PrismaClient } = require('../apps/server/prisma/prisma-client');
  const p = new PrismaClient();
  try {
    const orphans = await p.batchRenderProject.findMany({
      where: { orgId: 'dev_provider_001', templateId: TPL_A, listId: PRIMARY_LIST },
      select: { id: true },
    });
    for (const o of orphans) {
      await p.renderJob.deleteMany({ where: { projectId: o.id } });
      await p.renderSnapshot.deleteMany({ where: { projectId: o.id } });
      await p.guestListSelection.deleteMany({ where: { projectId: o.id } });
      await p.batchRenderProject.deleteMany({ where: { id: o.id } });
    }
    await p.marketingGroup.updateMany({ where: { id: GROUP_GOOD }, data: { projectId: null } });
    console.log(`  夹具复位完成（清理项目 ${orphans.length} 个，分组已解绑）`);
  } finally {
    await p.$disconnect();
  }
}

async function main() {
  console.log('=== 营销分组「按分组生成」真机验证 ===');
  await resetFixture();
  const sp = await login(SP);
  const user = await login(PLAIN_USER);
  const gen = (token, groupId, body) => req('POST', `/marketing-groups/${groupId}/generate`, { token, body });

  // ── A. 空分组 → 400 EMPTY_GROUP ──
  console.log('\n[A] 空分组（甜蜜时刻，0 成员）');
  {
    const r = await gen(sp, GROUP_EMPTY, { templateId: TPL_A, ownerType: 'ORG' });
    console.log('  响应:', r.status, JSON.stringify(r.data));
    ok('400 EMPTY_GROUP', r.status === 400 && r.data?.code === 'EMPTY_GROUP', JSON.stringify(r.data));
    ok('message=请先添加成员', r.data?.message === '请先添加成员', r.data?.message);
  }

  // ── B. 任务指定账号（普通 USER 无员工绑定）→ 403 ──
  console.log('\n[B] 任务指定账号 13900001001（USER，无 OrgStaff 绑定）');
  {
    const r = await gen(user, GROUP_GOOD, { templateId: TPL_A, ownerType: 'ORG' });
    console.log('  响应:', r.status, JSON.stringify(r.data));
    ok('403 FORBIDDEN_SCOPE（该账号无服务商作用域，故正式用例改用 SP 主账号）',
      r.status === 403 && r.data?.code === 'FORBIDDEN_SCOPE', JSON.stringify(r.data));
  }

  // ── C. 正常分组首调 → 402 QUOTA_EXCEEDED（新项目 0 额度）──
  console.log('\n[C] 正常分组 + TPL_A（首次，未购买额度）');
  let projectId = null;
  {
    const r = await gen(sp, GROUP_GOOD, { templateId: TPL_A, ownerType: 'ORG' });
    console.log('  响应:', r.status, JSON.stringify(r.data));
    ok('402 QUOTA_EXCEEDED', r.status === 402 && r.data?.code === 'QUOTA_EXCEEDED', JSON.stringify(r.data));
    ok('message=渲染次数不足，请先购买', r.data?.message === '渲染次数不足，请先购买', r.data?.message);
    ok('响应体带 remaining（number）', typeof r.data?.remaining === 'number', JSON.stringify(r.data?.remaining));
    // 402 也应已建项目并写回分组（createProject 在 batchGenerate 之前）
    const g = await req('GET', `/marketing-groups/${GROUP_GOOD}`, { token: sp });
    projectId = g.data?.projectId ?? null;
    console.log('  分组 projectId:', projectId);
    ok('分组已绑定 projectId（402 前 createProject+写回已执行）', !!projectId);
  }

  // ── D. purchase 20 人次后再调 → 200 ──
  console.log('\n[D] purchase 20 人次后再次生成（同模板）');
  let firstJobId = null;
  {
    const p = await req('POST', '/invitations/purchase', {
      token: sp, body: { projectId, headcount: 20, ownerType: 'ORG' },
    });
    console.log('  purchase 响应:', p.status, JSON.stringify(p.data).slice(0, 200));
    ok('purchase 成功且 purchasedHeadcount=20',
      (p.status === 200 || p.status === 201) && p.data?.purchasedHeadcount === 20, p.status);

    const r = await gen(sp, GROUP_GOOD, { templateId: TPL_A, ownerType: 'ORG' });
    console.log('  响应:', r.status, JSON.stringify(r.data));
    ok('200 成功（契约：成功 200）', r.status === 200, r.status);
    ok('projectId 与首次绑定一致（复用未新建）', r.data?.projectId === projectId, `${r.data?.projectId} vs ${projectId}`);
    ok('返回 jobId', typeof r.data?.jobId === 'string' && r.data.jobId.length > 0, r.data?.jobId);
    ok('rendered=14（跨名单并集全量）', r.data?.rendered === 14, r.data?.rendered);
    ok('skippedLists=[]（两个名单均在作用域）', Array.isArray(r.data?.skippedLists) && r.data.skippedLists.length === 0,
      JSON.stringify(r.data?.skippedLists));
    ok('newCycle 缺省（项目在 402 那次已创建，本次为复用）', r.data?.newCycle === undefined, JSON.stringify(r.data?.newCycle));
    firstJobId = r.data?.jobId ?? null;
  }

  // ── E. 换模板 → 400 TEMPLATE_CHANGED ──
  console.log('\n[E] 同分组换模板 TPL_B');
  {
    const r = await gen(sp, GROUP_GOOD, { templateId: TPL_B, ownerType: 'ORG' });
    console.log('  响应:', r.status, JSON.stringify(r.data));
    ok('400 TEMPLATE_CHANGED', r.status === 400 && r.data?.code === 'TEMPLATE_CHANGED', JSON.stringify(r.data));
    ok('message=该分组已绑定其他模板，请新建分组',
      r.data?.message === '该分组已绑定其他模板，请新建分组', r.data?.message);
  }

  // ── F. 伪造模板 id → 400 TEMPLATE_INVALID（归属预检先于模板比对）──
  console.log('\n[F] 同分组 + 伪造模板 id（不属于该 SP）');
  {
    const r = await gen(sp, GROUP_GOOD, { templateId: TPL_BOGUS, ownerType: 'ORG' });
    console.log('  响应:', r.status, JSON.stringify(r.data));
    ok('400 TEMPLATE_INVALID（而非 TEMPLATE_CHANGED）',
      r.status === 400 && r.data?.code === 'TEMPLATE_INVALID', JSON.stringify(r.data));
    ok('message=模板不存在或已失效', r.data?.message === '模板不存在或已失效', r.data?.message);
  }

  // ── G. GuestTemplate id（sys_wedding_invite）→ 400 TEMPLATE_INVALID ──
  console.log('\n[G] 同分组 + sys_wedding_invite（GuestTemplate，非请柬作品）');
  {
    const r = await gen(sp, GROUP_GOOD, { templateId: TPL_GUEST, ownerType: 'ORG' });
    console.log('  响应:', r.status, JSON.stringify(r.data));
    ok('400 TEMPLATE_INVALID', r.status === 400 && r.data?.code === 'TEMPLATE_INVALID', JSON.stringify(r.data));
  }

  // ── H. 重复同模板 → 复用同一 projectId ──
  console.log('\n[H] 重复调用同分组同模板（渲染可能仍在进行）');
  {
    const r1 = await gen(sp, GROUP_GOOD, { templateId: TPL_A, ownerType: 'ORG' });
    console.log('  立即重调:', r1.status, JSON.stringify(r1.data));
    ok('409 RENDER_IN_PROGRESS 或 200（均为正确行为）',
      (r1.status === 409 && r1.data?.code === 'RENDER_IN_PROGRESS') || r1.status === 200,
      JSON.stringify(r1.data));
    if (r1.status === 409) {
      ok('message=有渲染任务正在进行，请稍后再试',
        r1.data?.message === '有渲染任务正在进行，请稍后再试', r1.data?.message);
    }
    // 轮询首个 job 到终态后再调一次（job 归属 ORG 作用域，查询须带 ownerType=ORG）
    if (firstJobId) {
      let job = null;
      for (let i = 0; i < 80; i++) {
        const j = await req('GET', `/invitations/jobs/${firstJobId}?ownerType=ORG`, { token: sp });
        job = j.data;
        if (job && ['SUCCESS', 'PARTIAL', 'FAILED'].includes(job.status)) break;
        await sleep(2500);
      }
      console.log('  job 终态:', JSON.stringify(job)?.slice(0, 240));
      ok('job 到达终态（SUCCESS/PARTIAL/FAILED）',
        !!job && ['SUCCESS', 'PARTIAL', 'FAILED'].includes(job.status), job?.status ?? JSON.stringify(job));
    }
    const r2 = await gen(sp, GROUP_GOOD, { templateId: TPL_A, ownerType: 'ORG' });
    console.log('  终态后重调:', r2.status, JSON.stringify(r2.data));
    ok('200 且 projectId 不变（复用同一项目）',
      r2.status === 200 && r2.data?.projectId === projectId, JSON.stringify(r2.data));
    ok('rendered 为 0（无待渲）或 14（渲染失败回退后重渲，均合理）',
      r2.data?.rendered === 0 || r2.data?.rendered === 14, r2.data?.rendered);
  }

  // ── I. 参数校验 ──
  console.log('\n[I] 参数校验');
  {
    const r1 = await gen(sp, GROUP_GOOD, { ownerType: 'ORG' });
    ok('缺 templateId → 400 INVALID_PARAMS',
      r1.status === 400 && r1.data?.code === 'INVALID_PARAMS', JSON.stringify(r1.data));
    const r2 = await gen(sp, GROUP_GOOD, { templateId: TPL_A, ownerType: 'SELF' });
    ok('ownerType=SELF → 400 INVALID_PARAMS',
      r2.status === 400 && r2.data?.code === 'INVALID_PARAMS', JSON.stringify(r2.data));
    const r3 = await gen(sp, GROUP_GOOD, { templateId: TPL_A, ownerType: 'CLIENT' });
    ok('CLIENT 缺 clientId → 400 INVALID_PARAMS',
      r3.status === 400 && r3.data?.code === 'INVALID_PARAMS', JSON.stringify(r3.data));
    const r4 = await gen(sp, 'no_such_group', { templateId: TPL_A, ownerType: 'ORG' });
    ok('分组不存在 → 404', r4.status === 404, JSON.stringify(r4.data));
  }

  // ── J. DB 断言 ──
  console.log('\n[J] DB 断言');
  {
    const { PrismaClient } = require('../apps/server/prisma/prisma-client');
    const p = new PrismaClient();
    try {
      const g = await p.marketingGroup.findUnique({ where: { id: GROUP_GOOD }, select: { projectId: true } });
      ok('分组 projectId 已绑定且与响应一致', g?.projectId === projectId, `${g?.projectId} vs ${projectId}`);
      const projects = await p.batchRenderProject.findMany({
        where: { templateId: TPL_A, listId: PRIMARY_LIST, orgId: 'dev_provider_001' },
        select: { id: true, state: true },
      });
      ok('(TPL_A, 主名单) 项目恰 1 个（未重复新建）', projects.length === 1, JSON.stringify(projects));
      const sel = await p.guestListSelection.findUnique({ where: { projectId }, select: { selectedRecordIds: true } });
      const ids = Array.isArray(sel?.selectedRecordIds) ? sel.selectedRecordIds : [];
      ok('勾选并集 14 条（全量提交）', ids.length === 14, ids.length);
      const recCount = await p.guestRecord.count({
        where: { listId: { in: [PRIMARY_LIST, 'cmv4w3v3k001r8fgzilk2dqys'] }, deletedAt: null },
      });
      ok('两名单在库记录合计 14（0+14）', recCount === 14, recCount);
    } finally {
      await p.$disconnect();
    }
  }

  console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => { console.error('脚本异常', e); process.exit(1); });
