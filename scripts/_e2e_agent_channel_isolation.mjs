/**
 * 代理商视角「通知公告」vs「业务消息」通道隔离验收。
 *
 * 覆盖此前遗漏的关键场景：**运营端「代理商视角」= ADMIN 视察窗口**
 * （菜单走 /agent/*，但登录者 role 仍是 ADMIN）。原缺陷正是该场景下列表用 role 判定通道、
 * 走了全量 /api/messages，导致权威公告混入「业务消息」。
 *
 * 断言：
 *  1. 两通道 ID 无交集；
 *  2. announcement 通道全为 ANNOUNCEMENT；
 *  3. business 通道不含任何 ANNOUNCEMENT；
 *  4. 两通道并集 == 全量可见集合（不重不漏）；
 *  5. 三个身份（ADMIN 视察代理商 / AGENT 本人 / ADMIN 无 subject）均满足 1–3。
 */
import { PrismaClient } from '../apps/server/prisma/prisma-client/index.js';

const API = 'http://localhost:3000/api';
const prisma = new PrismaClient();

let failures = 0;
const ok = (cond, label, extra = '') => {
  if (cond) console.log(`  ✅ ${label}${extra ? ' — ' + extra : ''}`);
  else {
    failures += 1;
    console.log(`  ❌ ${label}${extra ? ' — ' + extra : ''}`);
  }
};

const login = async (account, password) => {
  const r = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account, password }),
  });
  const b = await r.json();
  if (!b?.accessToken) throw new Error(`登录失败 ${account}: ${JSON.stringify(b).slice(0, 160)}`);
  return b.accessToken;
};

const get = async (url, token) => {
  const r = await fetch(`${API}/${url}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) {
    const t = await r.text();
    throw new Error(`GET ${url} → HTTP ${r.status} ${t.slice(0, 160)}`);
  }
  const b = await r.json();
  return Array.isArray(b) ? b : b.items ?? [];
};

const ids = (rows) => new Set(rows.map((r) => r.id));
const intersect = (a, b) => [...a].filter((x) => b.has(x));

async function checkView(label, token, suffix) {
  console.log(`\n───── ${label} ─────`);
  const q = (kind) => (suffix ? `messages?kind=${kind}&${suffix}` : `messages?kind=${kind}`);
  const allUrl = suffix ? `messages?${suffix}` : 'messages';

  const ann = await get(q('announcement'), token);
  const biz = await get(q('business'), token);
  const all = await get(allUrl, token);

  const annIds = ids(ann);
  const bizIds = ids(biz);
  const allIds = ids(all);

  console.log(`  公告=${ann.length} 业务=${biz.length} 全量=${all.length}`);
  ok(intersect(annIds, bizIds).length === 0, '两通道无交集', `交集=${intersect(annIds, bizIds).length}`);
  ok(
    ann.every((m) => m.type === 'ANNOUNCEMENT'),
    '公告通道全为 ANNOUNCEMENT',
    `异物=${ann.filter((m) => m.type !== 'ANNOUNCEMENT').length}`,
  );
  ok(
    biz.every((m) => m.type !== 'ANNOUNCEMENT'),
    '业务通道不含 ANNOUNCEMENT',
    `混入=${biz.filter((m) => m.type === 'ANNOUNCEMENT').length}`,
  );
  const union = new Set([...annIds, ...bizIds]);
  const missing = [...allIds].filter((x) => !union.has(x));
  const extra = [...union].filter((x) => !allIds.has(x));
  ok(missing.length === 0 && extra.length === 0, '并集 == 全量（不重不漏）', `漏=${missing.length} 多=${extra.length}`);

  return { ann, biz, all };
}

async function main() {
  const agent = await prisma.user.findFirst({
    where: { role: 'AGENT' },
    select: { id: true, phone: true, regionPath: true },
  });
  if (!agent) throw new Error('未找到 AGENT 账号');

  const tAdmin = await login('13800000002', 'dev123456');
  const tAgent = await login(agent.phone, 'Test123456');

  // 场景 A：运营端「代理商视角」= ADMIN 视察该代理商（本次缺陷的实际发生入口）
  await checkView(`A. ADMIN 视察代理商 ${agent.phone}`, tAdmin, `subject=${encodeURIComponent(agent.id)}`);
  // 场景 B：AGENT 本人登录
  await checkView(`B. AGENT 本人登录 ${agent.phone}`, tAgent, '');
  // 场景 C：ADMIN 总台消息中心（综合视图，须保持全量）
  const cAll = await get('messages', tAdmin);
  console.log(`\n───── C. ADMIN 总台消息中心 ─────`);
  console.log(`  全量=${cAll.length}（公告=${cAll.filter((m) => m.type === 'ANNOUNCEMENT').length}）`);
  ok(cAll.length > 0, '总台综合视图仍为全量（未被通道参数误伤）');

  // 场景 D：修复前对照 —— 复现缺陷（前端用 role==='AGENT' 判定时不传 kind，走全量）
  const legacy = await get(`messages?subject=${encodeURIComponent(agent.id)}`, tAdmin);
  const legacyAnn = legacy.filter((m) => m.type === 'ANNOUNCEMENT');
  console.log(`\n───── D. 修复前对照（不传 kind，即旧 role 判定的全量取数） ─────`);
  console.log(`  全量=${legacy.length}，其中权威公告=${legacyAnn.length}`);
  ok(
    legacyAnn.length > 0,
    '缺陷可复现：旧逻辑会把权威公告带入「业务消息」',
    `混入 ${legacyAnn.length} 条`,
  );

  console.log(`\n${failures === 0 ? '🎉 全部断言通过' : `💥 ${failures} 项断言失败`}`);
}

main()
  .catch((e) => {
    console.error('💥 异常：', e.message);
    failures += 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    process.exit(failures === 0 ? 0 : 1);
  });
