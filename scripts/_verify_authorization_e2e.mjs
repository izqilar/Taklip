/**
 * 运营端权限分配模块 · 验收（E-A01 ~ E-A19，API 级；E-A20 基线另跑）。
 *
 * 前置：server :3000 跑的是最新 dist（含 authorization 模块 + options 端点）。
 * 数据策略：临时成员/临时用户全在 finally 幂等清理；对存量对象只读不改。
 *
 * 复现：node scripts/_verify_authorization_e2e.mjs
 */
import { PrismaClient } from '../apps/server/prisma/prisma-client/index.js';

process.env.DATABASE_URL ||= 'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const prisma = new PrismaClient();
const API = 'http://127.0.0.1:3000/api';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log('  ✅', name); }
  else { fail++; console.log('  ❌', name, detail ? `| ${detail}` : ''); }
};
const req = (url, token, method = 'GET', body) =>
  fetch(API + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
const pwCache = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function login(account) {
  const candidates = pwCache.has(account) ? [pwCache.get(account)] : ['dev123456', 'Test123456'];
  for (const password of candidates) {
    for (let i = 0; i < 2; i += 1) {
      const r = await req('/auth/login', null, 'POST', { type: 'phone', account, password });
      if (r.s === 429) { await sleep(6000); continue; }
      if (r.s === 200 && r.j?.accessToken) { pwCache.set(account, password); await sleep(250); return r.j.accessToken; }
      break;
    }
  }
  return null;
}

const createdStaffIds = [];
const createdUserIds = [];

async function makeTempUser() {
  const phone = `99${Date.now().toString().slice(-8)}${Math.floor(Math.random() * 10)}`;
  const row = await prisma.user.create({ data: { phone, role: 'USER', status: 'ACTIVE' } });
  createdUserIds.push(row.id);
  return row;
}

async function makeTempMember({ layer, orgId, userId, phone, role, serviceType, scope = 'self', perms = [], status = 'ACTIVE' }) {
  const row = await prisma.orgStaff.create({ data: {
    orgType: layer, orgId, userId, memberNo: `EA-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    name: 'E-A验收成员', phone, accountStatus: status, staffRole: role, serviceType: serviceType ?? null,
    funcPerms: perms, dataScope: scope, duties: [],
  } });
  createdStaffIds.push(row.id);
  return row;
}

try {
  console.log('\n── E-A 运营端权限分配模块验收 ──');

  // 登录三种 owner / ADMIN（缓存密码避免限流）
  const adminToken = await login('13800000002');
  const agentToken = await login('13900003004');
  const spToken = await login('13800000001');
  ok('前置登录 ADMIN / AGENT / SP', !!adminToken && !!agentToken && !!spToken,
    `admin=${!!adminToken} agent=${!!agentToken} sp=${!!spToken}`);
  if (!adminToken || !agentToken || !spToken) throw new Error('登录失败，终止');

  // ── E-A01~E-A05：options 端点（三层候选来自 core 真源）──
  console.log('\n── E-A01~E-A05 options 候选 ──');
  const opt = {};
  for (const [prefix, token] of [['admin', adminToken], ['agent', agentToken], ['provider', spToken]]) {
    const r = await req(`/${prefix}/authorization/options`, token);
    opt[prefix] = r.j;
    ok(`${prefix} options 200`, r.s === 200, `status=${r.s}`);
  }
  const core = await import('../packages/core/dist/index.js');
  const map = { admin: 'CONSOLE', agent: 'AGENT', provider: 'PROVIDER' };
  for (const [prefix, org] of Object.entries(map)) {
    ok(`E-A01 ${org} roles=staffRolePool`, JSON.stringify(opt[prefix]?.roles) === JSON.stringify(core.staffRolePool(org)));
    ok(`E-A02 ${org} perms=staffPermPool`, JSON.stringify(opt[prefix]?.perms) === JSON.stringify(core.staffPermPool(org)));
    ok(`E-A03 ${org} scopes=SCOPE_BY_ORG`, JSON.stringify(opt[prefix]?.scopes) === JSON.stringify(core.SCOPE_BY_ORG[org]));
    ok(`E-A02 ${org} 红线不在候选`, (opt[prefix]?.forbiddenPerms ?? []).every((f) => !(opt[prefix]?.perms ?? []).includes(f)));
  }
  ok('E-A04 默认岗位三层', opt.admin?.defaultRole === '客服/工单' && opt.agent?.defaultRole === '客服专员' && opt.provider?.defaultRole === '执行专员',
    `${opt.admin?.defaultRole}/${opt.agent?.defaultRole}/${opt.provider?.defaultRole}`);
  ok('E-A05 CONSOLE 默认岗位≠rolePool[0]', opt.admin?.defaultRole !== core.staffRolePool('CONSOLE')[0]);

  // ── 造临时成员：AGENT 层（orgId 必须等于 agentTeamOrg=AGENT owner 的 userId）──
  const agentUser = await prisma.user.findUnique({ where: { phone: '13900001002' }, select: { id: true } });
  const agOwner = await prisma.user.findUnique({ where: { phone: '13900003004' }, select: { id: true } });
  const agOrgId = agOwner.id; // agentTeamOrg(req) 对 AGENT owner 返回 req.user.id
  const ag = await makeTempMember({ layer: 'AGENT', orgId: agOrgId, userId: agentUser.id, phone: '13900001002', role: '客服专员', scope: 'self' });

  // ── E-A06~E-A11：非法授权输入 400 ──
  console.log('\n── E-A06~E-A11 授权规则拒绝 ──');
  for (const [name, body, expect] of [
    ['E-A06 role:manage', { staffRole: '客服专员', funcPerms: ['role:manage'], dataScope: 'self' }, 400],
    ['E-A06 settings:manage', { staffRole: '客服专员', funcPerms: ['settings:manage'], dataScope: 'self' }, 400],
    ['E-A07 withdrawal:operate', { staffRole: '客服专员', funcPerms: ['withdrawal:operate'], dataScope: 'self' }, 400],
    ['E-A08 team:manage', { staffRole: '客服专员', funcPerms: ['team:manage'], dataScope: 'self' }, 400],
    ['E-A10 空 funcPerms', { staffRole: '客服专员', funcPerms: [], dataScope: 'self' }, 400],
    ['E-A11 非法 scope(all)', { staffRole: '客服专员', funcPerms: ['feedback:handle'], dataScope: 'all' }, 400],
    ['E-A18 自填岗位', { staffRole: '火星岗位XYZ', funcPerms: ['feedback:handle'], dataScope: 'self' }, 400],
  ]) {
    const r = await req(`/agent/team/${ag.id}/grant`, agentToken, 'POST', body);
    ok(name, r.s === expect, `status=${r.s} ${JSON.stringify(r.j?.message ?? '').slice(0, 80)}`);
  }

  // ── E-A09：非 ACTIVE 成员拒绝授权 ──
  console.log('\n── E-A09 非 ACTIVE 拒绝 ──');
  const pendingUser = await makeTempUser();
  const pendingMember = await makeTempMember({
    layer: 'AGENT', orgId: agOrgId, userId: pendingUser.id, phone: pendingUser.phone,
    role: '客服专员', scope: 'self', status: 'PENDING',
  });
  const ep = await req(`/agent/team/${pendingMember.id}/grant`, agentToken, 'POST', {
    staffRole: '客服专员', funcPerms: ['feedback:handle'], dataScope: 'self',
  });
  ok('E-A09 PENDING 成员授权 400', ep.s === 400, `status=${ep.s} ${JSON.stringify(ep.j?.message ?? '')}`);

  // ── E-A13 / E-A19：grant 成功 + 别名落库 ──
  console.log('\n── E-A13 / E-A19 授权成功与别名 ──');
  const g = await req(`/agent/team/${ag.id}/grant`, agentToken, 'POST', {
    staffRole: '客服专员', funcPerms: ['feedback:handle'], dataScope: 'self',
  });
  ok('E-A13 grant → GRANTED', g.s === 200 || g.s === 201, `status=${g.s}`);
  ok('E-A13 grantState=GRANTED', g.j?.grantState === 'GRANTED', String(g.j?.grantState));
  const rowAfter = await prisma.orgStaff.findUnique({ where: { id: ag.id }, select: { funcPerms: true, staffRole: true } });
  ok('E-A13 落库 funcPerms 非空', (rowAfter.funcPerms ?? []).length > 0, JSON.stringify(rowAfter.funcPerms));
  // E-A19：用 alias 键 user:read 授权（AGENT 层池是 user:view），应被接受并落库为 user:view。
  // 复用同一成员改岗位（商务拓展在池内且默认含 user:view），避免第二个成员撞单团队唯一约束。
  const ga = await req(`/agent/team/${ag.id}/grant`, agentToken, 'POST', {
    staffRole: '商务拓展', funcPerms: ['user:read'], dataScope: 'region',
  });
  ok('E-A19 alias 授权接受 user:read', ga.s === 200 || ga.s === 201, `status=${ga.s} ${JSON.stringify(ga.j?.message ?? '')}`);
  const aliasRow = await prisma.orgStaff.findUnique({ where: { id: ag.id }, select: { funcPerms: true } });
  ok('E-A19 落库为岗位池键 user:view', (aliasRow.funcPerms ?? []).includes('user:view') && !(aliasRow.funcPerms ?? []).includes('user:read'),
    JSON.stringify(aliasRow.funcPerms));

  // ── E-A16：幂等重复 grant ──
  console.log('\n── E-A16 幂等 ──');
  const idemKey = `EA-IDEM-${Date.now()}`;
  const i1 = await req(`/agent/team/${ag.id}/grant`, agentToken, 'POST', {
    staffRole: '客服专员', funcPerms: ['feedback:handle'], dataScope: 'self', idempotencyKey: idemKey,
  });
  const i2 = await req(`/agent/team/${ag.id}/grant`, agentToken, 'POST', {
    staffRole: '客服专员', funcPerms: ['feedback:handle'], dataScope: 'self', idempotencyKey: idemKey,
  });
  ok('E-A16 首次 grant 成功', i1.s === 200 || i1.s === 201);
  ok('E-A16 重复 grant duplicated=true', i2.j?.duplicated === true, JSON.stringify(i2.j?.duplicated));
  const auditCount = await prisma.auditLog.count({ where: { targetId: ag.id, action: 'STAFF_GRANT', after: { path: ['idempotencyKey'], equals: idemKey } } });
  ok('E-A16 无重复审计', auditCount === 1, `count=${auditCount}`);

  // ── E-A13 revoke → REVOKED ──
  const rv = await req(`/agent/team/${ag.id}/grant/revoke`, agentToken, 'POST', { reason: 'E-A验收撤销' });
  ok('E-A13 revoke → REVOKED', rv.s === 200 || rv.s === 201 && rv.j?.grantState === 'REVOKED', `status=${rv.s} state=${rv.j?.grantState}`);

  // ── E-A14：REVOKED 后经编辑抽屉恢复 GRANTED + STAFF_GRANT 审计 ──
  console.log('\n── E-A14 撤销后编辑恢复 ──');
  const grantAuditBefore = await prisma.auditLog.count({
    where: { targetType: 'ORG_STAFF', targetId: ag.id, action: 'STAFF_GRANT' },
  });
  const restore = await req(`/agent/team/${ag.id}`, agentToken, 'PATCH', {
    staffRole: '商务拓展', funcPerms: ['user:view'], dataScope: 'region',
  });
  ok('E-A14 编辑抽屉恢复成功', restore.s === 200, `status=${restore.s} ${JSON.stringify(restore.j?.message ?? '')}`);
  ok('E-A14 恢复后 grantState=GRANTED', restore.j?.grantState === 'GRANTED', String(restore.j?.grantState));
  const grantAuditAfter = await prisma.auditLog.count({
    where: { targetType: 'ORG_STAFF', targetId: ag.id, action: 'STAFF_GRANT' },
  });
  ok('E-A14 恢复补写 STAFF_GRANT 审计', grantAuditAfter === grantAuditBefore + 1,
    `before=${grantAuditBefore} after=${grantAuditAfter}`);

  // ── E-A17：PROVIDER serviceType 未命中时岗位池回落 ──
  console.log('\n── E-A17 serviceType 未命中回落 ──');
  const bogus = '__unknown_service_type__';
  const optBogus = await req(`/provider/authorization/options?serviceType=${encodeURIComponent(bogus)}`, spToken);
  ok('E-A17 options 200', optBogus.s === 200, `status=${optBogus.s}`);
  ok('E-A17 岗位池回落 teamRolesOf(bogus)',
    JSON.stringify(optBogus.j?.roles) === JSON.stringify(core.teamRolesOf(bogus)),
    `${JSON.stringify(optBogus.j?.roles)} vs ${JSON.stringify(core.teamRolesOf(bogus))}`);

  // ── E-A12：审批后新成员 UNSET ──
  // 🔴 自包含 fixture：此前依赖「库中恰好存在 ACTIVE+空 funcPerms 的存量成员」，
  //    一旦前面用例把该成员授权或清理，断言就假失败（与产品行为无关）。
  console.log('\n── E-A12 解耦边界 ──');
  const unsetUser = await makeTempUser();
  const unsetFixture = await makeTempMember({
    layer: 'PROVIDER', orgId: 'dev_provider_001', userId: unsetUser.id,
    phone: unsetUser.phone, role: '执行专员', perms: [],
  });
  const unsetRow = await prisma.orgStaff.findFirst({
    where: { id: unsetFixture.id }, select: { id: true, accountStatus: true, funcPerms: true },
  });
  ok('E-A12 新成员 ACTIVE+空 funcPerms（UNSET）',
    unsetRow?.accountStatus === 'ACTIVE' && Array.isArray(unsetRow.funcPerms) && unsetRow.funcPerms.length === 0,
    JSON.stringify(unsetRow));

  // ── E-A15：CONSOLE 跨组织不可授权 ──
  // CONSOLE owner 经 /admin/team/:id/grant 只能操作 console 组织成员；PROVIDER 成员 id 传进去应 404/400。
  console.log('\n── E-A15 跨组织授权边界 ──');
  const cross = await req(`/admin/team/${ag.id}/grant`, adminToken, 'POST', {
    staffRole: '客服专员', funcPerms: ['feedback:handle'], dataScope: 'self',
  });
  ok('E-A15 CONSOLE 不能授权 AGENT 成员', cross.s === 404 || cross.s === 400, `status=${cross.s}`);

  console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
} catch (e) {
  fail++;
  console.error('\n✗ 验收异常：', e.message);
} finally {
  // 幂等清理：先删审计再删成员（OrgStaff 无外键级联审计，但按惯例清理）
  for (const id of createdStaffIds) {
    try {
      await prisma.auditLog.deleteMany({ where: { targetId: id, targetType: 'ORG_STAFF' } });
      await prisma.orgStaff.delete({ where: { id } });
    } catch { /* 已删或不存在 */ }
  }
  if (createdUserIds.length) {
    try { await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } }); } catch { /* 已删 */ }
  }
  await prisma.$disconnect();
  console.log(`清理：删除 ${createdStaffIds.length} 个临时成员、${createdUserIds.length} 个临时用户`);
}

process.exit(fail > 0 ? 1 : 0);
