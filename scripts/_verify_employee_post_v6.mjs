/**
 * 岗位管理 v1.6 接口验证（真实 API + DB 直连清理，幂等）：
 *  1) 编码隐式生成：createPost 不传 code → code=`${层代号}::${名称}`（PROVIDER→SP）；
 *  2) 来源判定：ADMIN 建任意层→builtin=true（内置）；AGENT/PROVIDER owner 建本层→builtin=false（自定义）；
 *  3) sort 字段彻底移除：入参 sort 被忽略、列表不返回 sort 语义异常、reorder 端点 404；
 *  4) 越层门禁仍 403；perms 恒空；seed 端点保留但不影响列表。
 *  🔴 内置岗位不可经 API 删除，清理走 DB 直连 deleteMany（按 code contains RUN）。
 */
import { createRequire } from 'node:module';
const localRequire = createRequire(import.meta.url);
process.env.DATABASE_URL = process.env.DATABASE_URL ||
  'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const { PrismaClient } = localRequire('../apps/server/prisma/prisma-client/index.js');
const prisma = new PrismaClient();

const API = 'http://localhost:3000/api';
const RUN = Date.now().toString().slice(-8);
let pass = 0, fail = 0;
const ok = (c, l, x = '') => { if (c) { pass++; console.log(`  ✅ ${l}${x ? ' — ' + x : ''}`); } else { fail++; console.log(`  ❌ ${l}${x ? ' — ' + x : ''}`); } };

async function login(account, password) {
  const r = await fetch(`${API}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account, password }),
  });
  const j = await r.json();
  const token = j.accessToken || j?.data?.accessToken;
  return { token, H: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } };
}
async function gov(H, p, m = 'get', b) {
  const r = await fetch(`${API}/org-governance${p}`, { method: m.toUpperCase(), headers: H, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
const arr = (x) => Array.isArray(x) ? x : (Array.isArray(x?.data) ? x.data : []);
const mk = (name, orgType) => ({ name: `${name}_${RUN}`, orgType, dataScope: 'self' });

const admin = await login('13800000002', 'dev123456');
const agent = await login('13900003004', 'Test123456');
const sp = await login('13800000001', 'dev123456');
ok('ADMIN/AGENT/SP 登录', !!admin.token && !!agent.token && !!sp.token,
  `admin=${!!admin.token} agent=${!!agent.token} sp=${!!sp.token}`);
if (!admin.token || !agent.token || !sp.token) { await prisma.$disconnect(); process.exit(1); }

try {
  console.log('\n[1] 编码隐式生成（不传 code）');
  const cAgg = await gov(admin.H, '/posts', 'post', mk('管理内置岗', 'CONSOLE'));
  ok([200, 201].includes(cAgg.status), 'ADMIN 建 CONSOLE 岗位成功', `status=${cAgg.status}`);
  ok(cAgg.body?.code === `CONSOLE::管理内置岗_${RUN}`, 'CONSOLE code 隐式生成为 CONSOLE::名称', cAgg.body?.code);

  const cAgt = await gov(admin.H, '/posts', 'post', mk('代理内置岗', 'AGENT'));
  ok(cAgt.body?.code === `AGENT::代理内置岗_${RUN}`, 'AGENT code 隐式生成为 AGENT::名称', cAgt.body?.code);

  const cSp = await gov(admin.H, '/posts', 'post', mk('服务商内置岗', 'PROVIDER'));
  ok(cSp.body?.code === `SP::服务商内置岗_${RUN}`, 'PROVIDER code 隐式生成为 SP::名称', cSp.body?.code);
  ok(cSp.body?.orgType === 'PROVIDER', 'PROVIDER code 前缀 SP 但 orgType=PROVIDER', `${cSp.body?.code} / ${cSp.body?.orgType}`);

  // 即便前端传了伪造 code，后端也必须忽略并按名称生成
  const forged = await gov(admin.H, '/posts', 'post', { ...mk('伪造编码岗', 'CONSOLE'), code: 'HACKED::CODE' });
  ok(forged.body?.code === `CONSOLE::伪造编码岗_${RUN}`, '伪造 code 入参被忽略（隐式生成覆盖）', forged.body?.code);

  console.log('\n[2] 来源按创建者身份判定（与 orgType 无关）');
  ok(cAgg.body?.builtin === true, 'ADMIN 建 CONSOLE → builtin=true（内置）', `builtin=${cAgg.body?.builtin}`);
  ok(cAgt.body?.builtin === true, 'ADMIN 建 AGENT → builtin=true（内置）', `builtin=${cAgt.body?.builtin}`);
  ok(cSp.body?.builtin === true, 'ADMIN 建 PROVIDER → builtin=true（内置）', `builtin=${cSp.body?.builtin}`);

  const agtOwn = await gov(agent.H, '/posts', 'post', mk('代理自定义岗', 'AGENT'));
  ok([200, 201].includes(agtOwn.status), 'AGENT owner 建本层岗位成功', `status=${agtOwn.status}`);
  ok(agtOwn.body?.builtin === false, 'AGENT owner 建 AGENT → builtin=false（自定义）', `builtin=${agtOwn.body?.builtin}`);

  const spOwn = await gov(sp.H, '/posts', 'post', mk('服务商自定义岗', 'PROVIDER'));
  ok([200, 201].includes(spOwn.status), 'SP owner 建本层岗位成功', `status=${spOwn.status}`);
  ok(spOwn.body?.builtin === false, 'SP owner 建 PROVIDER → builtin=false（自定义）', `builtin=${spOwn.body?.builtin}`);

  console.log('\n[3] 分层门禁与 perms');
  const cross = await gov(agent.H, '/posts', 'post', mk('越层测试岗', 'PROVIDER'));
  ok(cross.status === 403, 'AGENT 越层建 PROVIDER 仍 403', `status=${cross.status}`);
  ok(Array.isArray(cAgg.body?.perms) && cAgg.body.perms.length === 0, '新建岗位 perms 恒空', JSON.stringify(cAgg.body?.perms));

  console.log('\n[4] 排序/重排端点彻底移除');
  const rr = await gov(admin.H, '/posts/reorder', 'post', { ids: [] });
  ok(rr.status === 404, 'reorder 端点已移除（404）', `status=${rr.status}`);
  // 带 sort 入参不影响落库语义（后端 DTO 不再消费 sort）
  const withSort = await gov(admin.H, '/posts', 'post', { ...mk('携sort岗', 'CONSOLE'), sort: 999 });
  ok([200, 201].includes(withSort.status), '携带 sort 入参未报错（后端忽略）', `status=${withSort.status}`);
  ok(withSort.body?.sort === 0 || withSort.body?.sort === undefined,
    'sort 入参被忽略（落库保持 DB 默认 0，不再消费前端排序值）', `sort=${withSort.body?.sort}`);

  console.log('\n[5] 列表「来源/岗位编码」列映射正常');
  const list = await gov(admin.H, '/posts?orgType=CONSOLE&status=ACTIVE');
  ok(list.status === 200 && arr(list.body).length > 0, '岗位列表正常返回', `count=${arr(list.body).length}`);
  const ourRow = arr(list.body).find((p) => p.code === `CONSOLE::管理内置岗_${RUN}`);
  ok(!!ourRow && ourRow.builtin === true && typeof ourRow.builtin === 'boolean',
    '列表行 builtin 布尔值正确（来源列消费）', `builtin=${ourRow?.builtin}`);
} finally {
  const del = await prisma.orgPost.deleteMany({ where: { code: { contains: RUN } } });
  console.log(`\n清理：DB 直连删除 ${del.count} 个测试岗位（含内置）`);
  await prisma.$disconnect();
}

console.log(`\nRESULT ${pass}/${pass + fail} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
