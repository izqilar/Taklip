/**
 * 岗位管理 v1.5→v1.6 接口验证（真实 API + DB 直连清理，幂等）：
 *  1) 新建岗位 code 后端隐式生成 `${层代号}::${名称}`：ADMIN 建 CONSOLE::/AGENT::/SP:: 三层；越层 403；
 *  2) 来源按创建者身份：ADMIN 建→builtin=true；下层 owner 建→builtin=false；
 *  3) sort/reorder 已移除：排序入参被忽略、reorder 端点 404；
 *  4) 新建岗位 perms 恒空；列表正常返回（编码/来源列消费 code/builtin）。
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
const admin = await login('13800000002', 'dev123456');
const agent = await login('13900003004', 'Test123456');
ok('ADMIN/AGENT 登录', !!admin.token && !!agent.token, `admin=${!!admin.token} agent=${!!agent.token}`);
if (!admin.token || !agent.token) { await prisma.$disconnect(); process.exit(1); }

async function gov(H, p, m = 'get', b) {
  const r = await fetch(`${API}/org-governance${p}`, { method: m.toUpperCase(), headers: H, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
const arr = (x) => Array.isArray(x) ? x : (Array.isArray(x?.data) ? x.data : []);
const mk = (tag, name, orgType = tag === 'SP' ? 'PROVIDER' : tag) => ({ name: `${name}_${RUN}`, orgType, dataScope: 'self' });

try {
  console.log('\n[1] 编码隐式生成落库 + 越层门禁');
  const cAgg = await gov(admin.H, '/posts', 'post', mk('CONSOLE', '管理测试岗'));
  ok([200, 201].includes(cAgg.status), 'ADMIN 建 CONSOLE:: 岗位成功', `status=${cAgg.status}`);
  ok(cAgg.body?.code === `CONSOLE::管理测试岗_${RUN}`, 'CONSOLE code 隐式生成 CONSOLE::名称', cAgg.body?.code);

  const cAgt = await gov(admin.H, '/posts', 'post', mk('AGENT', '代理测试岗'));
  ok([200, 201].includes(cAgt.status), 'ADMIN 建 AGENT:: 岗位成功', `status=${cAgt.status}`);
  ok(cAgt.body?.code === `AGENT::代理测试岗_${RUN}`, 'AGENT code 隐式生成 AGENT::名称', cAgt.body?.code);

  const cSp2 = await gov(admin.H, '/posts', 'post', mk('SP', '服务商测试岗'));
  ok([200, 201].includes(cSp2.status), 'ADMIN 建 SP:: 岗位成功', `status=${cSp2.status}`);
  ok(cSp2.body?.code === `SP::服务商测试岗_${RUN}` && cSp2.body?.orgType === 'PROVIDER',
    'SP:: code 对应 orgType=PROVIDER', `${cSp2.body?.code} / ${cSp2.body?.orgType}`);

  const cross = await gov(agent.H, '/posts', 'post', mk('SP', '越层测试岗'));
  ok(cross.status === 403, 'AGENT 越层建 PROVIDER 岗位仍 403', `status=${cross.status}`);

  console.log('\n[2] perms 不落库 + 来源判定');
  const withPerms = await gov(admin.H, '/posts', 'post', { ...mk('CONSOLE', '权限测试岗'), perms: ['team:manage'] });
  ok([200, 201].includes(withPerms.status), '携带 perms 新建未报错（后端忽略）', `status=${withPerms.status}`);
  ok(Array.isArray(withPerms.body?.perms) && withPerms.body.perms.length === 0, '新建岗位 perms 落空数组', JSON.stringify(withPerms.body?.perms));
  ok(cAgg.body?.builtin === true, 'ADMIN 建岗位来源=内置（builtin=true）', `builtin=${cAgg.body?.builtin}`);

  console.log('\n[3] sort/reorder 已移除');
  const rr = await gov(admin.H, '/posts/reorder', 'post', { ids: [] });
  ok(rr.status === 404, 'reorder 端点已移除（404）', `status=${rr.status}`);
  const withSort = await gov(admin.H, '/posts', 'post', { ...mk('CONSOLE', '携sort岗'), sort: 999 });
  ok([200, 201].includes(withSort.status), '携带 sort 入参未报错（后端忽略）', `status=${withSort.status}`);
  ok(withSort.body?.sort === 0 || withSort.body?.sort === undefined, 'sort 入参被忽略（落库保持默认）', `sort=${withSort.body?.sort}`);

  console.log('\n[4] 列表「岗位编码/来源」列映射正常');
  const list = await gov(admin.H, '/posts?orgType=CONSOLE&status=ACTIVE');
  ok(list.status === 200 && arr(list.body).length > 0, '岗位列表正常返回', `count=${arr(list.body).length}`);
  const ourRow = arr(list.body).find((p) => p.code === `CONSOLE::管理测试岗_${RUN}`);
  ok(!!ourRow && typeof ourRow?.builtin === 'boolean', '列表行 builtin 布尔值正确（来源列消费）', `builtin=${ourRow?.builtin}`);
} finally {
  const del = await prisma.orgPost.deleteMany({ where: { code: { contains: RUN } } });
  console.log(`\n清理：DB 直连删除 ${del.count} 个测试岗位（含内置）`);
  await prisma.$disconnect();
}

console.log(`\nRESULT ${pass}/${pass + fail} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
