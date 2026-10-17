/**
 * 决策 10「purchase 端点裸奔上线前必堵」真机验证（策划文档 §5 决策 10）。
 *
 * 覆盖（分阶段执行，阶段间由外部驱动改 .env + 重启）：
 *  pre   — 断言 apps/server/.env 含 INVITATION_PURCHASE_MODE=mock；health 探活；选定 SP 项目
 *  case1 — mock 开：SP 登录 → POST /api/invitations/purchase {projectId, headcount:2}
 *           → 期望 200 且 purchasedHeadcount +2（读前后值；证明 .env 被 ConfigModule 加载）
 *  case2 — 闸门关（.env=off 并重启后）：同一请求 → 期望 403 PURCHASE_DISABLED，
 *           且 purchasedHeadcount 不变（证明未加额度）
 *  case3 — 恢复 mock 并重启后再调一次 → 期望 200
 *  case4 — 静态确认 invitation.service.ts:673 文案已改（错误码 EMPTY_SELECTION 不动）
 *
 * 账号：SP 13800000001/dev123456（dev_provider_001 / SERVICE_PROVIDER）。
 * 用法：node scripts/_purchase_gate_e2e.cjs <pre|case1|case2|case3|case4>
 */
const fs = require('fs');
const path = require('path');

const BASE = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const SP = { type: 'phone', account: '13800000001', password: 'dev123456' };
const ENV_FILE = path.resolve(__dirname, '../apps/server/.env');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${extra !== undefined ? ' → ' + extra : ''}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(method, p, { token, body } = {}) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
    if (res.status === 429) { await sleep(2000 * (attempt + 1)); continue; }
    let data = null;
    try { data = await res.json(); } catch { /* no body */ }
    return { status: res.status, data };
  }
  throw new Error('rate-limited: ' + method + ' ' + p);
}

async function login(acc) {
  const { status, data } = await req('POST', '/auth/login', { body: acc });
  if (status !== 200 || !data?.accessToken) throw new Error(`login failed (${status}): ${JSON.stringify(data)}`);
  return data.accessToken;
}

/** 选定 SP（dev_provider_001）名下最新一个项目（orgId 维度，purchase 走 ownerType=ORG） */
async function pickProject() {
  const { PrismaClient } = require('../apps/server/prisma/prisma-client');
  const p = new PrismaClient();
  try {
    const row = await p.batchRenderProject.findFirst({
      where: { orgId: 'dev_provider_001' },
      select: { id: true, purchasedHeadcount: true, purchasedRerender: true },
      orderBy: { createdAt: 'desc' },
    });
    return row;
  } finally {
    await p.$disconnect();
  }
}

async function readHeadcount(projectId) {
  const { PrismaClient } = require('../apps/server/prisma/prisma-client');
  const p = new PrismaClient();
  try {
    const row = await p.batchRenderProject.findUnique({
      where: { id: projectId },
      select: { purchasedHeadcount: true },
    });
    return row?.purchasedHeadcount ?? null;
  } finally {
    await p.$disconnect();
  }
}

function envMode() {
  const txt = fs.readFileSync(ENV_FILE, 'utf8');
  const m = txt.match(/^\s*INVITATION_PURCHASE_MODE\s*=\s*(.*)$/m);
  return m ? m[1].trim().replace(/^["']|["']$/g, '') : null;
}

async function main() {
  const phase = process.argv[2];
  console.log(`=== 决策 10 purchase 闸门真机验证 [${phase}] ===`);

  if (phase === 'pre') {
    const mode = envMode();
    console.log('  .env INVITATION_PURCHASE_MODE =', mode);
    ok('.env 含 INVITATION_PURCHASE_MODE=mock', mode === 'mock', mode);
    const h = await req('GET', '/health');
    ok('health ok', h.status === 200 && h.data?.status === 'ok', JSON.stringify(h.data));
    const proj = await pickProject();
    ok('存在 SP 名下项目（orgId=dev_provider_001）', !!proj, JSON.stringify(proj));
    console.log('  选用项目:', proj?.id, 'purchasedHeadcount =', proj?.purchasedHeadcount);
  }

  if (phase === 'case1' || phase === 'case2' || phase === 'case3') {
    const mode = envMode();
    console.log(`  当前 .env INVITATION_PURCHASE_MODE = ${mode}（期望 ${phase === 'case2' ? 'off' : 'mock'}）`);
    const token = await login(SP);
    const proj = await pickProject();
    ok('存在 SP 名下项目', !!proj);
    if (!proj) { console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`); process.exit(1); }
    const before = await readHeadcount(proj.id);
    console.log(`  projectId=${proj.id}，purchase 前 purchasedHeadcount=${before}`);

    const r = await req('POST', '/invitations/purchase', {
      token, body: { projectId: proj.id, headcount: 2, ownerType: 'ORG' },
    });
    console.log('  purchase 响应:', r.status, JSON.stringify(r.data));

    const after = await readHeadcount(proj.id);
    console.log(`  purchase 后 purchasedHeadcount=${after}`);

    if (phase === 'case1') {
      // 注：@Post 无 @HttpCode，NestJS 默认 201；任务书写 200，实际 2xx（201）即成功，前端按 2xx 处理
      ok('mock 开：2xx（实际 201，@Post 默认行为）', r.status === 200 || r.status === 201, r.status);
      ok('purchasedHeadcount +2', before !== null && after === before + 2, `${before} → ${after}`);
    } else if (phase === 'case2') {
      ok('闸门关：403 PURCHASE_DISABLED',
        r.status === 403 && r.data?.code === 'PURCHASE_DISABLED', JSON.stringify(r.data));
      ok('message=支付通道建设中，请稍后再试',
        r.data?.message === '支付通道建设中，请稍后再试', r.data?.message);
      ok('额度未变（purchasedHeadcount 不变）', before !== null && after === before, `${before} → ${after}`);
    } else {
      ok('恢复 mock：2xx（实际 201）', r.status === 200 || r.status === 201, r.status);
      ok('purchasedHeadcount +2', before !== null && after === before + 2, `${before} → ${after}`);
    }
  }

  if (phase === 'case4') {
    const file = path.resolve(__dirname, '../apps/server/src/invitation/invitation.service.ts');
    const txt = fs.readFileSync(file, 'utf8');
    ok('已含改后文案「勾选人员不存在或已被删除」', txt.includes("'勾选人员不存在或已被删除'"));
    ok('旧文案「勾选人员无有效姓名，无法渲染」已移除', !txt.includes('勾选人员无有效姓名，无法渲染'));
    ok('错误码 EMPTY_SELECTION 保留', txt.includes("err400('EMPTY_SELECTION', '勾选人员不存在或已被删除')"));
    ok(':658「请至少勾选 1 人」未动', txt.includes("err400('EMPTY_SELECTION', '请至少勾选 1 人')"));
  }

  if (phase === 'case4live') {
    // 动态构造 :673 分支：建项目 → 用真实记录设勾选 → 软删记录（模拟「已被删除」）→ batchGenerate
    // 预期 400 EMPTY_SELECTION「勾选人员不存在或已被删除」（无快照首渲路径，selection 解析先于配额校验）
    const { PrismaClient } = require('../apps/server/prisma/prisma-client');
    const TPL_A = 'cmu221egi000825o7aosljmxm'; // SP 名下 Project 模板（参考 _verify_group_generate.cjs）
    const p = new PrismaClient();
    let fixture = null;
    try {
      const list = await p.guestList.findFirst({
        where: { orgId: 'dev_provider_001', deletedAt: null },
        select: { id: true, name: true },
        orderBy: { createdAt: 'desc' },
      });
      const rec = await p.guestRecord.findFirst({
        where: { deletedAt: null, list: { orgId: 'dev_provider_001', deletedAt: null } },
        select: { id: true, listId: true },
        orderBy: { createdAt: 'desc' },
      });
      ok('存在 SP 名下名单与记录（构造素材）', !!list && !!rec, `list=${list?.id} rec=${rec?.id}`);
      if (!list || !rec) { console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`); process.exit(1); }
      const token = await login(SP);

      const cr = await req('POST', '/invitations/projects', {
        token, body: { templateId: TPL_A, listId: rec.listId, ownerType: 'ORG' },
      });
      console.log('  建项目:', cr.status, JSON.stringify(cr.data).slice(0, 160));
      ok('项目创建成功', (cr.status === 200 || cr.status === 201) && !!cr.data?.id, cr.status);
      const projectId = cr.data?.id;
      fixture = { projectId, recordId: rec.id };

      const sr = await req('POST', `/invitations/projects/${projectId}/selection`, {
        token, body: { listId: rec.listId, selectedRecordIds: [rec.id], ownerType: 'ORG' },
      });
      console.log('  设勾选:', sr.status, JSON.stringify(sr.data).slice(0, 160));
      ok('勾选设置成功（真实记录）', sr.status === 200 || sr.status === 201, sr.status);

      // 软删记录 → selection 引用的记录全部「已删除」
      await p.guestRecord.update({ where: { id: rec.id }, data: { deletedAt: new Date() } });
      console.log(`  已软删记录 ${rec.id}（模拟勾选后记录被删除）`);

      const gr = await req('POST', '/invitations/batch-generate', {
        token, body: { projectId, ownerType: 'ORG' },
      });
      console.log('  batch-generate 响应:', gr.status, JSON.stringify(gr.data));
      ok('400 EMPTY_SELECTION', gr.status === 400 && gr.data?.code === 'EMPTY_SELECTION', JSON.stringify(gr.data));
      ok('message=勾选人员不存在或已被删除',
        gr.data?.message === '勾选人员不存在或已被删除', gr.data?.message);
    } finally {
      // 清理夹具：恢复软删记录 + 删除临时项目及其 selection
      try {
        if (fixture?.recordId) {
          await p.guestRecord.updateMany({ where: { id: fixture.recordId }, data: { deletedAt: null } });
        }
        if (fixture?.projectId) {
          await p.renderJob.deleteMany({ where: { projectId: fixture.projectId } });
          await p.renderSnapshot.deleteMany({ where: { projectId: fixture.projectId } });
          await p.guestListSelection.deleteMany({ where: { projectId: fixture.projectId } });
          await p.batchRenderProject.deleteMany({ where: { id: fixture.projectId } });
        }
        console.log('  夹具已清理（记录恢复、临时项目已删）');
      } catch (e) { console.error('  夹具清理失败（需人工处理）:', e.message); }
      await p.$disconnect();
    }
  }

  if (!['pre', 'case1', 'case2', 'case3', 'case4', 'case4live'].includes(phase)) {
    console.error('未知阶段，用法：node scripts/_purchase_gate_e2e.cjs <pre|case1|case2|case3|case4>');
    process.exit(1);
  }

  console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => { console.error('脚本异常', e); process.exit(1); });
