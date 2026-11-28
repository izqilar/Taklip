/**
 * 员工管理 + 岗位管理 v1.4 接口验证（真实 API，幂等清理）：
 *  1) 归属部门收窄：GET /depts 带 orgId=console 只返回该组织部门，且无重复「招商部」；
 *     不带 orgId（ADMIN）会跨组织返回两个招商部 —— 这正是本次修复的前端必须带 orgId 的原因。
 *  2) 分层新建岗位权限：
 *     - ADMIN 建任意层（CONSOLE/AGENT/PROVIDER）成功；
 *     - AGENT owner 仅可建 AGENT，越层（PROVIDER/CONSOLE）403；
 *     - SP owner 仅可建 PROVIDER，越层（AGENT/CONSOLE）403；
 *     - 新建岗位 perms 恒为空（默认功能权限已移除）。
 *  3) 编码候选数据源三层可读（CONSOLE/AGENT/PROVIDER 均有 ACTIVE 岗位）。
 */
import { createRequire } from 'node:module';
const localRequire = createRequire(import.meta.url);
process.env.DATABASE_URL = process.env.DATABASE_URL ||
  'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const { PrismaClient } = localRequire('../apps/server/prisma/prisma-client/index.js');
const prisma = new PrismaClient();

const API = 'http://localhost:3000/api';
const RUN = Date.now().toString().slice(-8);
const createdPostIds = [];
let pass = 0, fail = 0;
const ok = (c, l, x = '') => { if (c) { pass++; console.log(`  ✅ ${l}${x ? ' — ' + x : ''}`); } else { fail++; console.log(`  ❌ ${l}${x ? ' — ' + x : ''}`); } };

async function login(account, password) {
  const r = await fetch(`${API}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account, password }),
  });
  const j = await r.json();
  const token = j.accessToken || j?.data?.accessToken;
  return { token, user: j.user, H: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } };
}
const admin = await login('13800000002', 'dev123456');
const sp = await login('13800000001', 'dev123456');
const agent = await login('13900003004', 'Test123456');
ok('ADMIN/SP/AGENT 三方登录', !!admin.token && !!sp.token && !!agent.token,
  `admin=${!!admin.token} sp=${!!sp.token} agent=${!!agent.token}`);
if (!admin.token || !sp.token || !agent.token) process.exit(1);

async function gov(H, p, m = 'get', b) {
  const r = await fetch(`${API}/org-governance${p}`, { method: m.toUpperCase(), headers: H, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
const arr = (x) => Array.isArray(x) ? x : (Array.isArray(x?.data) ? x.data : []);

try {
  console.log('\n[1] 归属部门收窄');
  const scoped = await gov(admin.H, '/depts?orgType=CONSOLE&orgId=console');
  const scopedArr = arr(scoped.body);
  const zhaoshang = scopedArr.filter((d) => d.name === '招商部');
  ok(scoped.status === 200, '带 orgId=console 查询成功', `status=${scoped.status}`);
  ok(zhaoshang.length === 1, 'orgId=console 下「招商部」唯一（无重复）', `count=${zhaoshang.length}`);
  ok(zhaoshang[0]?.orgId === 'console', '「招商部」归属 console 组织', `orgId=${zhaoshang[0]?.orgId}`);
  const unscoped = await gov(admin.H, '/depts?orgType=CONSOLE');
  const unscopedArr = arr(unscoped.body);
  const zhaoshangAll = unscopedArr.filter((d) => d.name === '招商部');
  ok(zhaoshangAll.length >= 2, '不带 orgId 时 ADMIN 会跨组织返回多个「招商部」（前端修复必要性佐证）', `count=${zhaoshangAll.length}`);

  console.log('\n[2] 分层新建岗位权限');
  let seq = 0;
  // v1.6：后端忽略前端 code、按 `${层代号}::${名称}` 隐式生成；name 必须唯一（加 seq），否则同层同名→409
  const mk = (orgType) => ({ name: `v4测试岗位_${orgType}_${RUN}_${++seq}`, orgType, perms: [], dataScope: 'self' });
  // ADMIN 任意层
  for (const layer of ['CONSOLE', 'AGENT', 'PROVIDER']) {
    const r = await gov(admin.H, '/posts', 'post', mk(layer));
    if ([200, 201].includes(r.status)) createdPostIds.push(r.body.id);
    ok([200, 201].includes(r.status), `ADMIN 新建 ${layer} 岗位成功`, `status=${r.status}`);
    if ([200, 201].includes(r.status)) {
      ok(Array.isArray(r.body.perms) && r.body.perms.length === 0, `ADMIN 新建 ${layer} 岗位 perms 为空`, JSON.stringify(r.body.perms));
    }
  }
  // AGENT owner 仅本层
  const agentOwn = await gov(agent.H, '/posts', 'post', mk('AGENT'));
  if ([200, 201].includes(agentOwn.status)) createdPostIds.push(agentOwn.body.id);
  ok([200, 201].includes(agentOwn.status), 'AGENT owner 新建 AGENT 岗位成功', `status=${agentOwn.status}`);
  const agentCrossSvc = await gov(agent.H, '/posts', 'post', mk('PROVIDER'));
  ok(agentCrossSvc.status === 403, 'AGENT owner 越层建 PROVIDER 岗位被拒 403', `status=${agentCrossSvc.status}`);
  const agentCrossConsole = await gov(agent.H, '/posts', 'post', mk('CONSOLE'));
  ok(agentCrossConsole.status === 403, 'AGENT owner 越层建 CONSOLE 岗位被拒 403', `status=${agentCrossConsole.status}`);
  // SP owner 仅本层
  const spOwn = await gov(sp.H, '/posts', 'post', mk('PROVIDER'));
  if ([200, 201].includes(spOwn.status)) createdPostIds.push(spOwn.body.id);
  ok([200, 201].includes(spOwn.status), 'SP owner 新建 PROVIDER 岗位成功', `status=${spOwn.status}`);
  const spCrossAgent = await gov(sp.H, '/posts', 'post', mk('AGENT'));
  ok(spCrossAgent.status === 403, 'SP owner 越层建 AGENT 岗位被拒 403', `status=${spCrossAgent.status}`);
  const spCrossConsole = await gov(sp.H, '/posts', 'post', mk('CONSOLE'));
  ok(spCrossConsole.status === 403, 'SP owner 越层建 CONSOLE 岗位被拒 403', `status=${spCrossConsole.status}`);

  console.log('\n[3] 编码候选三层数据源');
  for (const layer of ['CONSOLE', 'AGENT', 'PROVIDER']) {
    const r = await gov(admin.H, `/posts?orgType=${layer}&status=ACTIVE`);
    ok(r.status === 200 && arr(r.body).length > 0, `${layer} 层 ACTIVE 岗位可读（编码候选来源）`, `status=${r.status} n=${arr(r.body).length}`);
  }
} finally {
  // 幂等清理：ADMIN 建的岗位 builtin=true 不可经 API 删除，改 DB 直连按 name 前缀清理
  const del = await prisma.orgPost.deleteMany({ where: { AND: [{ name: { contains: 'v4测试岗位_' } }, { name: { contains: RUN } }] } });
  console.log(`\n清理：DB 直连删除 ${del.count} 个测试岗位（含内置）`);
  await prisma.$disconnect();
}

console.log(`\nRESULT ${pass}/${pass + fail} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
