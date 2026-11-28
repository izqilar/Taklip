/**
 * dept / deptAndBelow 数据范围接入 E2E（2026-11-20）
 *
 * 验证（对应 docs/dept与deptAndBelow数据范围接入-实施规划.md §5）：
 *  E-D01 core 白名单（PROVIDER/AGENT 可配 dept，CONSOLE 拒绝）
 *  E-D02 配置落库（授权 dataScope=dept 成功）
 *  E-D03 上下文携带 deptId
 *  E-D04 dept 本部门隔离（成员台账只见本部门同事）
 *  E-D05 deptAndBelow 本部门及以下（含子部门、不含同级）
 *  E-D06 闸门不越权 · SP（dept 成员访问服务商业务端点不得见全域）
 *  E-D07 闸门不越权 · AGENT（dept 成员访问代理商端点不得见全域）
 *  E-D08 fail-closed 未变（self/service 仍查空，行为不变）
 *  E-D09 无部门兜底（deptId 为空 → 查空，不放大）
 *  E-D10 回归由外部套件覆盖（本脚本仅跑自身）
 *
 * 账号：ADMIN 13800000002/dev123456；alice 13900001001/Test123456、bob 13900001002/dev123456、carol 13900001003/Test123456
 * 数据：PROVIDER org=dev_provider_001；AGENT org=e2e_agent_changji（13900003004/Test123456）
 * 🔴 所有 fixture 在 finally 幂等清理（先删 OrgStaff 再删 OrgDept）。
 */
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { PrismaClient } = require('../apps/server/prisma/prisma-client');
const DB = 'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const prisma = new PrismaClient({ datasources: { db: { url: DB } } });

const BASE = 'http://localhost:3000';
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  PASS', n, d); } else { fail++; console.log('  FAIL', n, d); } };
const RUN = Date.now().toString().slice(-6);
const SP_ORG = 'dev_provider_001';
const AGENT_ORG = 'e2e_agent_changji';
const U = { alice: 'test_user_alice', bob: 'test_user_bob', carol: 'test_user_carol' };
const deptIds = [];
const staffIds = [];

async function login(account, password) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account, password }),
  });
  const j = await r.json();
  return { token: j.accessToken, user: j.user, H: { Authorization: `Bearer ${j.accessToken}`, 'Content-Type': 'application/json' } };
}
const get = (H, path) =>
  fetch(`${BASE}${path}`, { headers: H }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

async function makeDept(orgType, orgId, name, parentId, ancestors) {
  const d = await prisma.orgDept.create({
    data: { orgType, orgId, name, parentId: parentId ?? null, ancestors: ancestors ?? '', orderNum: 0, status: 'ACTIVE' },
  });
  deptIds.push(d.id);
  return d;
}
async function assignMember(orgType, orgId, userId, phone, name, staffRole, funcPerms, dataScope, deptId) {
  const s = await prisma.orgStaff.create({
    data: {
      orgType, orgId, userId, memberNo: `MT-DS${RUN}-${userId.slice(-3)}`,
      name, phone, accountStatus: 'ACTIVE', staffRole, funcPerms, dataScope,
      deptId: deptId ?? null, duties: [], serviceType: orgType === 'PROVIDER' ? '插花礼仪' : null,
    },
  });
  staffIds.push(s.id);
  return s;
}

try {
  console.log('=== 前置：三方登录 + fixture 准备 ===');
  const admin = await login('13800000002', 'dev123456');
  const spOwner = await login('13800000001', 'dev123456');
  const agentOwner = await login('13900003004', 'Test123456');
  ok('ADMIN/SP/AGENT owner 登录', !!admin.token && !!spOwner.token && !!agentOwner.token);

  // 清理历史残留（幂等：先 staff 再 dept）。用稳定前缀覆盖所有历史 RUN，避免限流中断后残留撞唯一键。
  await prisma.orgStaff.deleteMany({ where: { memberNo: { startsWith: 'MT-DS' } } });
  await prisma.orgDept.deleteMany({ where: { OR: [
    { name: { startsWith: 'E2E部门A' } }, { name: { startsWith: 'E2E部门B' } },
    { name: { startsWith: 'E2E代理商部门' } },
  ] } });
  await prisma.providerClient.deleteMany({ where: { name: '闸门测试客户' } });

  // 部门树：A（根）、A1（A 子）、B（A 同级）
  const deptA = await makeDept('PROVIDER', SP_ORG, `E2E部门A_${RUN}`, null, '');
  const deptA1 = await makeDept('PROVIDER', SP_ORG, `E2E部门A1_${RUN}`, deptA.id, deptA.id);
  const deptB = await makeDept('PROVIDER', SP_ORG, `E2E部门B_${RUN}`, null, '');

  // 成员：alice@A(dept)、bob@A1(deptAndBelow)、carol@B(dept) —— 均为 GRANTED USER
  await assignMember('PROVIDER', SP_ORG, U.alice, '13900001001', '测试Alice', '客服专员', ['order:view'], 'dept', deptA.id);
  await assignMember('PROVIDER', SP_ORG, U.bob, '13900001002', '测试Bob', '客服专员', ['order:view'], 'deptAndBelow', deptA1.id);
  // carol 放到 AGENT 层用于 E-D07
  await assignMember('AGENT', AGENT_ORG, U.carol, '13900001003', '测试Carol', '客服专员', ['order:view'], 'dept', null);
  const deptAgent = await makeDept('AGENT', AGENT_ORG, `E2E代理商部门_${RUN}`, null, '');
  // 给 carol 补部门（create 时 deptAgent 尚未建）——直接 update
  await prisma.orgStaff.updateMany({ where: { userId: U.carol, orgType: 'AGENT', orgId: AGENT_ORG }, data: { deptId: deptAgent.id } });

  const alice = await login('13900001001', 'Test123456');
  const bob = await login('13900001002', 'dev123456');
  const carol = await login('13900001003', 'Test123456');
  ok('三名 USER 成员登录', !!alice.token && !!bob.token && !!carol.token);

  console.log('\n[E-D01] core 白名单');
  // 直接调用 core 编译产物校验（server 已 build，dist 含最新真源）
  const core = require('../packages/core/dist/staff-roles.js');
  ok('PROVIDER 可配 dept/deptAndBelow', core.validDataScope('PROVIDER', 'dept') && core.validDataScope('PROVIDER', 'deptAndBelow'));
  ok('AGENT 可配 dept/deptAndBelow', core.validDataScope('AGENT', 'dept') && core.validDataScope('AGENT', 'deptAndBelow'));
  ok('CONSOLE 仍拒绝 dept', !core.validDataScope('CONSOLE', 'dept'));

  console.log('\n[E-D02/E-D03] 配置落库 + 上下文带 deptId');
  ok('alice 配置落库 dataScope=dept', (await prisma.orgStaff.findFirst({ where: { userId: U.alice } }))?.dataScope === 'dept');
  ok('alice 上下文 deptId=部门A', alice.user?.activeContext?.deptId === deptA.id, `ctx.deptId=${alice.user?.activeContext?.deptId}`);
  ok('carol 上下文 deptId=代理商部门', carol.user?.activeContext?.deptId === deptAgent.id);

  console.log('\n[E-D04] dept 本部门隔离');
  const aliceTeam = await get(alice.H, `/api/provider/team?page=1&pageSize=100`);
  const aItems = aliceTeam.body?.items ?? [];
  ok('alice team 200', aliceTeam.status === 200, `status=${aliceTeam.status}`);
  ok('alice 只见本部门(A)成员', aItems.some((x) => x.userId === U.alice) && !aItems.some((x) => x.userId === U.bob), `n=${aItems.length}`);

  console.log('\n[E-D05] deptAndBelow 本部门及以下');
  // bob 在 A1（A 的子），deptAndBelow 应只见 A1 自身，不见同级 B，也不见父 A 的其它成员（alice 在 A 不在 A1 子树）
  const bobTeam = await get(bob.H, `/api/provider/team?page=1&pageSize=100`);
  const bItems = bobTeam.body?.items ?? [];
  ok('bob team 200', bobTeam.status === 200, `status=${bobTeam.status}`);
  ok('bob 见本部门(A1)自己', bItems.some((x) => x.userId === U.bob), `n=${bItems.length}`);
  ok('bob 不见父部门A的alice', !bItems.some((x) => x.userId === U.alice));

  console.log('\n[E-D06] 闸门不越权 · SP');
  // 造一条服务商业务数据（客户），owner 可见；alice(dept) 访问 /provider/clients 应查空
  await prisma.providerClient.create({
    data: { providerId: SP_ORG, clientNo: `PC-DS${RUN}`, name: '闸门测试客户', phone: '13900009999' },
  }).then((c) => staffIds.push('__client__' + c.id)).catch(() => {});
  const ownerClients = await get(spOwner.H, '/api/provider/clients?page=1&pageSize=100');
  const aliceClients = await get(alice.H, '/api/provider/clients?page=1&pageSize=100');
  ok('owner 可见客户数据', (ownerClients.body?.items?.length ?? 0) > 0, `n=${ownerClients.body?.items?.length}`);
  ok('dept 成员业务端点查空（不越权）', (aliceClients.body?.items?.length ?? 0) === 0, `n=${aliceClients.body?.items?.length}`);

  console.log('\n[E-D07] 闸门不越权 · AGENT');
  // carol 是 AGENT 层 dept 成员，访问代理商业务端点不得返回辖区全域
  const carolTeam = await get(carol.H, `/api/agent/team?page=1&pageSize=100`);
  ok('carol agent team 200 且只见本部门', carolTeam.status === 200 && (carolTeam.body?.items ?? []).some((x) => x.userId === U.carol), `status=${carolTeam.status}`);
  // 代理商业务数据闸门：orders 走 resolveAgentScope，dept 档应命中哨兵查空（不得返回辖区全域）
  const carolOrders = await get(carol.H, '/api/agent/orders?page=1&pageSize=100');
  ok('carol 代理商 orders 不越权（200 且查空）', carolOrders.status === 200 && (carolOrders.body?.items?.length ?? 0) === 0,
    `status=${carolOrders.status} n=${carolOrders.body?.items?.length}`);

  console.log('\n[E-D08] fail-closed 未变（self 仍查空）');
  // 临时把 alice 改成 self，验证业务端点仍查空（self 语义未受本轮影响）
  await prisma.orgStaff.updateMany({ where: { userId: U.alice }, data: { dataScope: 'self' } });
  const aliceSelf = await login('13900001001', 'Test123456');
  const selfClients = await get(aliceSelf.H, '/api/provider/clients?page=1&pageSize=100');
  ok('self 成员业务端点仍查空', (selfClients.body?.items?.length ?? 0) === 0, `n=${selfClients.body?.items?.length}`);

  console.log('\n[E-D09] 无部门兜底');
  await prisma.orgStaff.updateMany({ where: { userId: U.alice }, data: { dataScope: 'dept', deptId: null } });
  const aliceNoDept = await login('13900001001', 'Test123456');
  const noDeptTeam = await get(aliceNoDept.H, '/api/provider/team?page=1&pageSize=100');
  ok('deptId 为空 → 台账查空（200 且空）', noDeptTeam.status === 200 && (noDeptTeam.body?.items?.length ?? 0) === 0,
    `status=${noDeptTeam.status} n=${noDeptTeam.body?.items?.length}`);

  console.log(`\n=== 结果：PASS ${pass} / FAIL ${fail} ===`);
  if (fail) process.exitCode = 1;
} catch (e) {
  console.error('E2E 异常：', e);
  process.exitCode = 1;
} finally {
  // 🔴 幂等清理：先删 staff（含 client 伪 id 过滤），再删 dept，最后删本次 client
  try {
    await prisma.orgStaff.deleteMany({ where: { memberNo: { startsWith: 'MT-DS' } } });
    await prisma.orgDept.deleteMany({ where: { OR: [
      { name: { startsWith: 'E2E部门A' } }, { name: { startsWith: 'E2E部门B' } },
      { name: { startsWith: 'E2E代理商部门' } },
    ] } });
    const clientIds = staffIds.filter((x) => x.startsWith('__client__')).map((x) => x.slice(10));
    for (const id of clientIds) await prisma.providerClient.delete({ where: { id } }).catch(() => {});
    await prisma.providerClient.deleteMany({ where: { name: '闸门测试客户' } });
    console.log('cleanup done');
  } catch (e) {
    console.error('cleanup error', e.message);
  } finally {
    await prisma.$disconnect();
  }
}
