// E2E：消息通道隔离验收 —— 通知公告（ANNOUNCEMENT）与业务消息（非 ANNOUNCEMENT）互斥。
// 覆盖：服务商视角（provider/notices vs provider/messages）、代理商视角（messages?kind=）、
//       用户视角 + web 端（user/notices vs user/messages）。
// 断言：两池无交集、各自类型纯净、并集 = 可见全量；并诊断区域可见方向差异。
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { PrismaClient } = require('../apps/server/prisma/prisma-client');

const API = 'http://localhost:3000/api';
const prisma = new PrismaClient();

const ACCOUNTS = {
  ADMIN: { phone: '13800000002', password: 'dev123456' },
  SP: { phone: '13800000001', password: 'dev123456' },
  AGENT: { phone: '13900003001', password: 'Test123456' },
  USER: { phone: '13900001001', password: 'Test123456' },
};

let failures = 0;
const ok = (m) => console.log('✅', m);
const bad = (m) => { console.error('❌', m); failures++; };
const assert = (cond, m) => (cond ? ok(m) : bad(m));

async function login(role) {
  const a = ACCOUNTS[role];
  const r = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account: a.phone, password: a.password }),
  });
  if (!r.ok) throw new Error(`login ${role} failed: ${(await r.text()).slice(0, 120)}`);
  return (await r.json()).accessToken;
}

const jget = async (path, token) => {
  const r = await fetch(`${API}/${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error(`GET ${path} -> ${r.status} ${(await r.text()).slice(0, 160)}`);
  return r.json();
};

const ids = (arr) => new Set((arr || []).map((x) => x.id));
const inter = (a, b) => [...a].filter((x) => b.has(x));

/** 服务商可见性（当前实现口径）：PUBLISHED + (GLOBAL | REGION(m.rp 以 user.rp 开头) | OWN(SP) | USER(本人)) */
async function spVisibleWhere(uid, rp, typeFilter) {
  const base = { status: 'PUBLISHED', OR: [{ scope: 'GLOBAL' }] };
  if (rp) base.OR.push({ scope: 'REGION', regionPath: { startsWith: rp } });
  base.OR.push({ scope: 'OWN', targetRole: 'SERVICE_PROVIDER' });
  base.OR.push({ scope: 'USER', recipientId: uid });
  if (typeFilter === 'announcement') base.type = 'ANNOUNCEMENT';
  if (typeFilter === 'business') base.type = { not: 'ANNOUNCEMENT' };
  return base;
}

async function main() {
  const [tAdmin, tSp, tAgent, tUser] = await Promise.all([
    login('ADMIN'), login('SP'), login('AGENT'), login('USER'),
  ]);
  ok('四个角色登录成功');

  const spUser = await prisma.user.findUnique({ where: { phone: ACCOUNTS.SP.phone }, select: { id: true, regionPath: true } });
  const agUser = await prisma.user.findUnique({ where: { phone: ACCOUNTS.AGENT.phone }, select: { id: true, regionPath: true } });

  /* ══════════ 1. 服务商视角 ══════════ */
  console.log('\n───── 1. 服务商视角（/sp/notices vs /sp/messages） ─────');
  const spNotices = await jget('provider/notices?pageSize=9999', tSp);
  const spMessages = await jget('provider/messages?pageSize=9999', tSp);
  const spN = spNotices.items || [];
  const spM = spMessages.items || [];
  console.log(`   通知公告 ${spN.length} 条 / 业务消息 ${spM.length} 条`);

  assert(spN.every((m) => m.type === 'ANNOUNCEMENT'),
    `通知公告全部为 ANNOUNCEMENT（${spN.filter((m) => m.type !== 'ANNOUNCEMENT').length} 条异物）`);
  assert(spM.every((m) => m.type !== 'ANNOUNCEMENT'),
    `业务消息已排除 ANNOUNCEMENT（${spM.filter((m) => m.type === 'ANNOUNCEMENT').length} 条公告混入）`);

  const spNIds = ids(spN), spMIds = ids(spM);
  assert(inter(spNIds, spMIds).length === 0, `两池 ID 无交集（交集 ${inter(spNIds, spMIds).length} 条）`);

  // 与 DB 期望并集比对（当前实现口径）
  const expAnn = await prisma.message.findMany({ where: await spVisibleWhere(spUser.id, spUser.regionPath, 'announcement'), select: { id: true } });
  const expBus = await prisma.message.findMany({ where: await spVisibleWhere(spUser.id, spUser.regionPath, 'business'), select: { id: true } });
  const expAnnIds = ids(expAnn), expBusIds = ids(expBus);
  assert(spNIds.size === expAnnIds.size && inter(spNIds, expAnnIds).length === expAnnIds.size,
    `通知公告条数与 DB 期望一致（期望 ${expAnnIds.size}，实得 ${spNIds.size}）`);
  assert(spMIds.size === expBusIds.size && inter(spMIds, expBusIds).length === expBusIds.size,
    `业务消息条数与 DB 期望一致（期望 ${expBusIds.size}，实得 ${spMIds.size}）`);

  // 业务消息应含定向本人的系统通知（scope=USER）
  const directed = spM.filter((m) => m.scope === 'USER');
  console.log(`   其中定向本人（scope=USER）系统通知 ${directed.length} 条（修复前恒为 0）`);

  /* ══════════ 2. ADMIN 视察服务商（subject 注入） ══════════ */
  console.log('\n───── 2. ADMIN 视察服务商（?subject=）─────');
  const spN2 = await jget(`provider/notices?pageSize=9999&subject=${spUser.id}`, tAdmin);
  const spM2 = await jget(`provider/messages?pageSize=9999&subject=${spUser.id}`, tAdmin);
  assert(ids(spN2.items || []).size === spNIds.size, `视察视角通知公告条数一致（${spNIds.size}）`);
  assert(ids(spM2.items || []).size === spMIds.size, `视察视角业务消息条数一致（${spMIds.size}）`);

  /* ══════════ 3. 代理商视角 ══════════ */
  console.log('\n───── 3. 代理商视角（messages?kind=announcement vs business）─────');
  const agAnn = await jget('messages?kind=announcement', tAgent);
  const agBus = await jget('messages?kind=business', tAgent);
  const agAll = await jget('messages', tAgent);
  const agA = Array.isArray(agAnn) ? agAnn : [];
  const agB = Array.isArray(agBus) ? agBus : [];
  const agL = Array.isArray(agAll) ? agAll : [];
  console.log(`   公告 ${agA.length} 条 / 业务 ${agB.length} 条 / 全量 ${agL.length} 条`);

  assert(agA.every((m) => m.type === 'ANNOUNCEMENT'), `代理商公告页全为 ANNOUNCEMENT（${agA.filter((m) => m.type !== 'ANNOUNCEMENT').length} 条异物）`);
  assert(agB.every((m) => m.type !== 'ANNOUNCEMENT'), `代理商业务页已排除 ANNOUNCEMENT（${agB.filter((m) => m.type === 'ANNOUNCEMENT').length} 条混入）`);
  const agAIds = ids(agA), agBIds = ids(agB), agLIds = ids(agL);
  assert(inter(agAIds, agBIds).length === 0, `代理商两池无交集（交集 ${inter(agAIds, agBIds).length} 条）`);
  const union = new Set([...agAIds, ...agBIds]);
  assert(union.size === agLIds.size && inter(union, agLIds).length === agLIds.size,
    `两池并集 = 全量收件箱（并集 ${union.size} / 全量 ${agLIds.size}）`);

  /* ══════════ 4. 用户视角 + web 端（同一 /api/user/* 接口）══════════ */
  console.log('\n───── 4. 用户视角 & web 端（/api/user/notices vs /api/user/messages）─────');
  const uNotices = await jget('user/notices?pageSize=9999', tUser);
  const uMessages = await jget('user/messages?pageSize=9999', tUser);
  const uN = (uNotices.items || []).filter((r) => r.kind === 'message'); // 排除资格通知
  const uM = uMessages.items || [];
  console.log(`   公告 ${uN.length} 条（另有资格通知 ${(uNotices.items || []).length - uN.length} 条）/ 业务 ${uM.length} 条`);

  const annIdSet = new Set((await prisma.message.findMany({ where: { type: 'ANNOUNCEMENT' }, select: { id: true } })).map((x) => x.id));
  assert(uN.every((r) => annIdSet.has(r.id)), `用户公告全部属于 ANNOUNCEMENT（${uN.filter((r) => !annIdSet.has(r.id)).length} 条异物）`);
  assert(uM.every((r) => !annIdSet.has(r.id)), `用户业务消息已排除 ANNOUNCEMENT（${uM.filter((r) => annIdSet.has(r.id)).length} 条混入）`);
  assert(inter(ids(uN), ids(uM)).length === 0, `用户两池无交集（交集 ${inter(ids(uN), ids(uM)).length} 条）`);

  /* ══════════ 5. 诊断：区域可见方向差异 ══════════ */
  console.log('\n───── 5. 诊断：服务商区域可见方向（信息项，非断言）─────');
  const rp = spUser.regionPath;
  const down = await prisma.message.count({ where: { status: 'PUBLISHED', scope: 'REGION', regionPath: { startsWith: rp } } });
  const up = await prisma.message.count({ where: { status: 'PUBLISHED', scope: 'REGION' } });
  const upVisible = [];
  for (const m of await prisma.message.findMany({ where: { status: 'PUBLISHED', scope: 'REGION' }, select: { id: true, regionPath: true, type: true } })) {
    if (rp && m.regionPath && rp.startsWith(m.regionPath)) upVisible.push(m);
  }
  console.log(`   服务商 rp=${rp}`);
  console.log(`   当前实现（m.rp 以 user.rp 开头 = 下级/本级）命中 ${down} 条`);
  console.log(`   反向语义（user.rp 以 m.rp 开头 = 上级发布）命中 ${upVisible.length} 条`);
  if (upVisible.length !== down) {
    console.log(`   ⚠️  两种方向结果不同：服务商视角与用户视角的区域可见方向不一致`);
  }

  /* ══════════ 6. 动态用例：新发一般消息只进业务页 ══════════ */
  console.log('\n───── 6. 动态用例：代理商新发一条一般消息（NOTICE）─────');
  let probeId = null;
  try {
    const mk = await fetch(`${API}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tAgent}` },
      body: JSON.stringify({
        type: 'NOTICE',
        scope: 'REGION',
        title: `E2E-通道隔离探针-${Date.now()}`,
        content: '用于验证一般消息只进业务消息页，不进通知公告页。',
      }),
    });
    if (!mk.ok) throw new Error(`发布探针消息失败: ${(await mk.text()).slice(0, 160)}`);
    const probe = await mk.json();
    probeId = probe.id;
    ok(`已发布探针消息 ${probe.id}（type=${probe.type} scope=${probe.scope}）`);

    const a2 = await jget('messages?kind=announcement', tAgent);
    const b2 = await jget('messages?kind=business', tAgent);
    const inAnn = (Array.isArray(a2) ? a2 : []).some((m) => m.id === probeId);
    const inBus = (Array.isArray(b2) ? b2 : []).some((m) => m.id === probeId);
    assert(!inAnn, '探针一般消息未出现在「通知公告」页');
    assert(inBus, '探针一般消息正确出现在「业务消息」页');
  } finally {
    // 清理探针（含其已读回执），保证脚本可重复运行
    if (probeId) {
      await prisma.messageRead.deleteMany({ where: { messageId: probeId } });
      await prisma.message.delete({ where: { id: probeId } }).catch(() => {});
      console.log('   （探针消息已清理）');
    }
  }

  console.log(`\n${failures === 0 ? '🎉 全部断言通过' : `💥 ${failures} 项断言失败`}`);
  await prisma.$disconnect();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (e) => { console.error('FAIL:', e.message); await prisma.$disconnect(); process.exit(1); });
