/**
 * 入团用户身份改造 v2.1.0 · 验收（E-01 ~ E-17，API 级）
 *
 * 覆盖：授权门禁（GRANTED 才准入）/ 落点（成员工作台 vs 等待授权页）/ 状态机
 * （PENDING / UNSET / REVOKED）/ 跨层隔离 / ADMIN-only 隔离 / 视察兼容 / 票据兼容 /
 * 岗位与权限白名单 / 六语文案。
 *
 * 数据策略：临时成员档案用独立 USER 账号创建，finally 删除；对存量成员只做
 * 「改后即还原」（funcPerms / accountStatus 快照还原），不删除任何历史记录。
 */
import { PrismaClient } from '../apps/server/prisma/prisma-client/index.js';
import { memberLandingPath } from '../packages/core/dist/index.js';
import fs from 'node:fs';

process.env.DATABASE_URL ||= 'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const prisma = new PrismaClient();
const API = 'http://127.0.0.1:3000/api';

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) {
    pass += 1;
    console.log('  ✅', name);
  } else {
    fail += 1;
    console.log('  ❌', name, detail ? `| ${detail}` : '');
  }
};

const req = (url, token, method = 'GET', body) =>
  fetch(API + url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));

const passwordCache = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 登录（带密码缓存 + 429 退避）。
 * 服务端登录限流 20 次/分/IP：本脚本需多次登录（授权前后状态变化），
 * 故缓存已验证密码、只试一次，并串行限速，避免被限流误判成鉴权失败。
 */
async function login(account, passwordCandidates = ['dev123456', 'Test123456']) {
  const cached = passwordCache.get(account);
  const candidates = cached ? [cached] : passwordCandidates;
  for (const password of candidates) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const r = await req('/auth/login', null, 'POST', { type: 'phone', account, password });
      if (r.s === 429) {
        console.log('    … 登录限流，等待 6s');
        await sleep(6000);
        continue;
      }
      if (r.s === 200 && r.j?.accessToken) {
        passwordCache.set(account, password);
        await sleep(250);
        return { ...r, password };
      }
      break;
    }
  }
  return { s: 401, j: {} };
}

const createdStaffIds = [];
const snapshots = [];

async function snapshotStaff(id) {
  const row = await prisma.orgStaff.findUnique({ where: { id } });
  if (row) snapshots.push({ id, funcPerms: row.funcPerms, accountStatus: row.accountStatus, dataScope: row.dataScope, staffRole: row.staffRole });
  return row;
}

async function restoreSnapshots() {
  for (const s of snapshots) {
    await prisma.orgStaff.update({
      where: { id: s.id },
      data: { funcPerms: s.funcPerms, accountStatus: s.accountStatus, dataScope: s.dataScope, staffRole: s.staffRole },
    }).catch(() => {});
  }
}

const cleanup = async () => {
  await restoreSnapshots();
  for (const id of createdStaffIds) {
    await prisma.orgStaff.delete({ where: { id } }).catch(() => {});
  }
};
process.on('SIGINT', async () => {
  await cleanup();
  await prisma.$disconnect();
  process.exit(130);
});

try {
  console.log('\n── 0. 基线：ADMIN / 平台运营角色落点（E-17）──');
  const admin = await login('13800000002');
  ok('ADMIN 登录成功', admin.s === 200, `status=${admin.s}`);
  const adminToken = admin.j?.accessToken;
  ok('ADMIN home=/admin/dashboard', admin.j?.home?.path === '/admin/dashboard', JSON.stringify(admin.j?.home));
  const adminAccess = await req('/auth/access', adminToken);
  ok('ADMIN 摘要无 activeContext（非成员）', adminAccess.s === 200 && !adminAccess.j?.activeContext, JSON.stringify(adminAccess.j?.activeContext));

  const sp = await login('13800000001');
  ok('SP 登录 home=/sp/studio', sp.s === 200 && sp.j?.home?.path === '/sp/studio', JSON.stringify(sp.j?.home));
  const agent = await login('13900003004');
  const agentToken = agent.j?.accessToken;
  ok('AGENT 登录 home=/agent/dashboard', agent.s === 200 && agent.j?.home?.path === '/agent/dashboard', JSON.stringify(agent.j?.home));

  console.log('\n── 1. 入团用户（USER + CONSOLE 成员，GRANTED）──');
  const memberPhone = '18963818841';
  const memberUser = await prisma.user.findUnique({ where: { phone: memberPhone }, select: { id: true, role: true } });
  const memberStaff = await prisma.orgStaff.findFirst({
    where: { userId: memberUser.id, accountStatus: 'ACTIVE' },
    select: { id: true, orgType: true, orgId: true, staffRole: true, funcPerms: true, dataScope: true, accountStatus: true },
  });
  ok('存量 CONSOLE 成员存在', !!memberStaff && memberStaff.orgType === 'CONSOLE');
  if (memberStaff) await snapshotStaff(memberStaff.id);

  let m = await login(memberPhone);
  ok('入团 USER 登录成功', m.s === 200, `status=${m.s}`);
  const memberToken = m.j?.accessToken;
  ok('入团 USER home.origin=web（G-06 / E-05）', m.j?.home?.origin === 'web', JSON.stringify(m.j?.home));
  ok(
    '登录响应携带唯一成员关系',
    m.j?.user?.membership?.orgType === 'CONSOLE' && m.j?.user?.membership?.accountStatus === 'ACTIVE',
    JSON.stringify(m.j?.user?.membership),
  );
  const mAcc = await req('/auth/access', memberToken);
  ok('摘要 activeContext.orgType=CONSOLE（M-08）', mAcc.j?.activeContext?.orgType === 'CONSOLE', JSON.stringify(mAcc.j?.activeContext));
  ok('摘要 grantState=GRANTED（jobs 齐备）', mAcc.j?.grantState === 'GRANTED', String(mAcc.j?.grantState));
  const landing = memberLandingPath(
    { orgType: m.j?.user?.membership?.orgType, accountStatus: m.j?.user?.membership?.accountStatus, grantState: m.j?.user?.grantState },
    m.j?.user?.grantState,
  );
  ok('落点=成员工作台 /admin/member（E-02）', landing === '/admin/member', String(landing));
  ok('摘要不含拥有者经营指标端点权限（R-06）', !(mAcc.j?.permissions ?? []).includes('contract:manage'));

  console.log('\n── 2. 跨层 / ADMIN-only 隔离（E-08）──');
  const crossLayer = await req('/provider/team', memberToken);
  ok('CONSOLE 成员访问 /provider/team → 403', crossLayer.s === 403, `status=${crossLayer.s}`);
  const adminOnly = await req('/console/profile-tags', memberToken);
  ok('CONSOLE 成员访问 ADMIN-only 端点 → 403', adminOnly.s === 403, `status=${adminOnly.s}`);

  console.log('\n── 3. UNSET（接受后未授权）→ 等待授权页，零团队数据（E-01 / E-14）──');
  if (memberStaff) {
    await prisma.orgStaff.update({ where: { id: memberStaff.id }, data: { funcPerms: [] } });
    const m2 = await login(memberPhone);
    ok('UNSET 成员仍可认证（D-02）', m2.s === 200, `status=${m2.s}`);
    ok('grantState=UNSET', m2.j?.user?.grantState === 'UNSET', String(m2.j?.user?.grantState));
    const l2 = memberLandingPath(
      { orgType: m2.j?.user?.membership?.orgType, accountStatus: m2.j?.user?.membership?.accountStatus, grantState: 'UNSET' },
      'UNSET',
    );
    ok('落点=等待授权页 /member/waiting', l2 === '/member/waiting', String(l2));
    const blocked = await req('/admin/team', m2.j?.accessToken);
    ok('UNSET 成员访问业务端点 → 403（R-04）', blocked.s === 403, `status=${blocked.s}`);
    // 角色层放行也须被授权门禁否决（同一 token 不能进任何层）
    const blockedAgent = await req('/agent/users', m2.j?.accessToken);
    ok('UNSET 成员跨层访问 → 403', blockedAgent.s === 403, `status=${blockedAgent.s}`);
    await restoreSnapshots();
  }

  console.log('\n── 4. 临时 AGENT 成员：授权 → GRANTED → 撤销即时失效（E-03 / E-07）──');
  const agentUser = await prisma.user.findUnique({ where: { phone: '13900001002' }, select: { id: true } });
  const agentOrg = await prisma.orgStaff.findFirst({
    where: { orgType: 'AGENT' },
    select: { orgId: true },
  });
  const agentOrgId = agentOrg?.orgId ?? 'e2e_agent_changji';
  const tempAgent = await prisma.orgStaff.create({
    data: {
      orgType: 'AGENT',
      orgId: agentOrgId,
      userId: agentUser.id,
      memberNo: `MT-V2A-${Date.now().toString().slice(-6)}`,
      name: 'V2 验收成员',
      phone: '13900001002',
      accountStatus: 'ACTIVE',
      staffRole: '商务拓展',
      duties: [],
      funcPerms: [],
      dataScope: 'region',
    },
  });
  createdStaffIds.push(tempAgent.id);
  const aUNSET = await login('13900001002');
  ok('新接收成员（ACTIVE + 空 funcPerms）→ grantState=UNSET（M-07）', aUNSET.j?.user?.grantState === 'UNSET', String(aUNSET.j?.user?.grantState));
  ok(
    'UNSET 成员落等待授权页',
    memberLandingPath(
      { orgType: aUNSET.j?.user?.membership?.orgType, accountStatus: 'ACTIVE', grantState: 'UNSET' },
      'UNSET',
    ) === '/member/waiting',
  );

  const g1 = await req(`/agent/team/${tempAgent.id}/grant`, agentToken, 'POST', {
    staffRole: '商务拓展',
    funcPerms: ['user:view'],
    dataScope: 'region',
  });
  ok('ADMIN 授权成功（M-04）', g1.s === 201 || g1.s === 200, `status=${g1.s} ${JSON.stringify(g1.j).slice(0, 120)}`);
  ok('授权后 grantState=GRANTED', g1.j?.grantState === 'GRANTED', JSON.stringify(g1.j?.grantState));

  const aGranted = await login('13900001002');
  ok('授权后登录 grantState=GRANTED', aGranted.j?.user?.grantState === 'GRANTED', String(aGranted.j?.user?.grantState));
  ok(
    '落点=/agent/member（成员工作台，E-03）',
    memberLandingPath(
      { orgType: aGranted.j?.user?.membership?.orgType, accountStatus: 'ACTIVE', grantState: 'GRANTED' },
      'GRANTED',
    ) === '/agent/member',
  );
  const agentOk = await req('/agent/users', aGranted.j?.accessToken);
  ok('GRANTED 成员访问本层业务端点成功', agentOk.s !== 403 && agentOk.s !== 401, `status=${agentOk.s}`);
  const crossToProvider = await req('/provider/team', aGranted.j?.accessToken);
  ok('AGENT 成员跨层 → 403（R-05）', crossToProvider.s === 403, `status=${crossToProvider.s}`);

  const rev = await req(`/agent/team/${tempAgent.id}/grant/revoke`, agentToken, 'POST', { reason: '验收：撤销授权' });
  ok('ADMIN 撤销授权成功', rev.s === 201 || rev.s === 200, `status=${rev.s}`);
  ok('撤销后返回 grantState=REVOKED', rev.j?.grantState === 'REVOKED', JSON.stringify(rev.j?.grantState));
  const afterRevoke = await req('/agent/users', aGranted.j?.accessToken);
  ok('撤销后沿用原 token 访问 → 403（即时失效，E-07）', afterRevoke.s === 403, `status=${afterRevoke.s}`);
  const aRevoked = await login('13900001002');
  ok('撤销后登录 grantState=REVOKED', aRevoked.j?.user?.grantState === 'REVOKED', String(aRevoked.j?.user?.grantState));
  ok(
    'REVOKED 落等待授权页',
    memberLandingPath(
      { orgType: aRevoked.j?.user?.membership?.orgType, accountStatus: 'ACTIVE', grantState: 'REVOKED' },
      'REVOKED',
    ) === '/member/waiting',
  );

  console.log('\n── 4b. 临时 PROVIDER 成员：授权 → 本层业务端点放行（E-04）──');
  const provUser = await prisma.user.findUnique({ where: { phone: '13900001003' }, select: { id: true } });
  const tempProv = await prisma.orgStaff.create({
    data: {
      orgType: 'PROVIDER',
      orgId: 'dev_provider_001',
      userId: provUser.id,
      memberNo: `MT-V2P-${Date.now().toString().slice(-6)}`,
      name: 'V2 服务商成员',
      phone: '13900001003',
      accountStatus: 'ACTIVE',
      serviceType: '特约设计',
      staffRole: '执行专员',
      duties: [],
      funcPerms: [],
      dataScope: 'self',
    },
  });
  createdStaffIds.push(tempProv.id);
  const pGrant = await req(`/provider/team/${tempProv.id}/grant`, sp.j?.accessToken, 'POST', {
    staffRole: '执行专员',
    funcPerms: ['order:view'],
    dataScope: 'self',
  });
  ok('SP 拥有者授权成功', pGrant.s === 201 || pGrant.s === 200, `status=${pGrant.s}`);
  const pLogin = await login('13900001003');
  ok('PROVIDER 成员登录 grantState=GRANTED', pLogin.j?.user?.grantState === 'GRANTED', String(pLogin.j?.user?.grantState));
  ok(
    '落点=/sp/member（成员工作台，E-04）',
    memberLandingPath(
      { orgType: pLogin.j?.user?.membership?.orgType, accountStatus: 'ACTIVE', grantState: 'GRANTED' },
      'GRANTED',
    ) === '/sp/member',
  );
  const pOrders = await req('/provider/orders?page=1', pLogin.j?.accessToken);
  ok('PROVIDER 成员访问 @Roles 业务端点（本层放行，M-06）', pOrders.s === 200, `status=${pOrders.s}`);
  const pAgent = await req('/agent/users', pLogin.j?.accessToken);
  ok('PROVIDER 成员跨层 → 403', pAgent.s === 403, `status=${pAgent.s}`);

  console.log('\n── 5. PENDING（待接收）→ 可认证、不得进工作台（E-06 / M-10）──');
  await prisma.orgStaff.update({ where: { id: tempAgent.id }, data: { accountStatus: 'PENDING', funcPerms: ['user:view'] } });
  const aPending = await login('13900001002');
  ok('PENDING 成员可认证', aPending.s === 200, `status=${aPending.s}`);
  ok('membership.accountStatus=PENDING', aPending.j?.user?.membership?.accountStatus === 'PENDING', JSON.stringify(aPending.j?.user?.membership));
  ok(
    'PENDING 落等待授权页',
    memberLandingPath(
      { orgType: aPending.j?.user?.membership?.orgType, accountStatus: 'PENDING', grantState: 'GRANTED' },
      'GRANTED',
    ) === '/member/waiting',
  );
  const pendingAccess = await req('/agent/users', aPending.j?.accessToken);
  ok('PENDING 访问业务端点 → 403（R-04）', pendingAccess.s === 403, `status=${pendingAccess.s}`);
  await prisma.orgStaff.update({ where: { id: tempAgent.id }, data: { accountStatus: 'ACTIVE' } });

  console.log('\n── 6. 授权白名单（E-12 / R-09）──');
  const badPerm = await req(`/agent/team/${tempAgent.id}/grant`, agentToken, 'POST', {
    staffRole: '商务拓展',
    funcPerms: ['role:manage'],
    dataScope: 'region',
  });
  ok('越权权限 role:manage → 400', badPerm.s === 400, `status=${badPerm.s}`);
  const badRole = await req(`/agent/team/${tempAgent.id}/grant`, agentToken, 'POST', {
    staffRole: '不存在的岗位',
    funcPerms: ['user:view'],
    dataScope: 'region',
  });
  ok('非池内岗位 → 400', badRole.s === 400, `status=${badRole.s}`);
  const badScope = await req(`/agent/team/${tempAgent.id}/grant`, agentToken, 'POST', {
    staffRole: '商务拓展',
    funcPerms: ['user:view'],
    dataScope: 'all',
  });
  ok('非法数据范围（AGENT 层 all）→ 400', badScope.s === 400, `status=${badScope.s}`);
  const emptyPerms = await req(`/agent/team/${tempAgent.id}/grant`, agentToken, 'POST', {
    staffRole: '商务拓展',
    funcPerms: [],
    dataScope: 'region',
  });
  ok('空功能权限（会退化为 UNSET）→ 400', emptyPerms.s === 400, `status=${emptyPerms.s}`);

  console.log('\n── 7. 视察窗口兼容（E-09 / R-13）──');
  const spUser = await prisma.user.findUnique({ where: { phone: '13800000001' }, select: { id: true } });
  const inspect = await req(`/provider/team?subject=${spUser.id}`, adminToken);
  ok('ADMIN + ?subject= 视察 /provider/team → 200', inspect.s === 200, `status=${inspect.s}`);

  console.log('\n── 8. 票据端点兼容（E-15 / D-05）──');
  const ticket = await req('/auth/ticket', adminToken, 'POST', {});
  ok('POST /auth/ticket 仍可签发', ticket.s === 201 || ticket.s === 200, `status=${ticket.s}`);
  const exchanged = await req('/auth/exchange', null, 'POST', { ticket: ticket.j?.ticket });
  ok('POST /auth/exchange 仍可兑换', (exchanged.s === 200 || exchanged.s === 201) && !!exchanged.j?.accessToken, `status=${exchanged.s}`);

  console.log('\n── 9. 六语文案（E-16 / M-20）──');
  for (const lang of ['zh-CN', 'en', 'kk-CN', 'ky-CN', 'ug', 'uz-CN']) {
    const file = new URL(`../apps/admin/src/i18n/locales/${lang}/common.json`, import.meta.url);
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    ok(
      `${lang} member 文案齐备`,
      !!j.member?.identity?.member && !!j.member?.waiting?.titleUnset && !!j.member?.workspace?.consoleTitle,
    );
  }

  console.log('\n── 10. 单团队约束（E-11）──');
  const dup = await prisma.orgStaff.findMany({
    where: { userId: agentUser.id, accountStatus: { in: ['ACTIVE', 'PENDING'] } },
    select: { id: true },
  });
  ok('同一账号有效成员关系唯一', dup.length === 1, `count=${dup.length}`);

  // ════════════ 遗留三项改造（M-21 ~ M-23 / E-18 ~ E-27）════════════
  console.log('\n── 11. M-23 授权态可视化与审计收敛（E-26 / E-27）──');
  // E-26：成员列表接口返回 grantState（临时 CONSOLE 超级管理员为 GRANTED）
  const staffList = await req('/admin/team?pageSize=200', adminToken);
  const listItems = staffList.j?.data?.items ?? staffList.j?.items ?? [];
  ok('成员列表返回 grantState 字段（E-26）', Array.isArray(listItems) && listItems.length > 0 && listItems.every((x) => 'grantState' in x), `items=${listItems.length}`);
  const anyRow = listItems[0];
  ok('列表授权态取值合法', !!anyRow && ['UNSET', 'GRANTED', 'REVOKED'].includes(anyRow.grantState), JSON.stringify(anyRow?.grantState));

  // E-27：编辑抽屉改权限字段后 AuditLog 写 STAFF_GRANT
  const auditUrl = `/admin/audit-logs?targetType=ORG_STAFF&targetId=${tempAgent.id}&action=STAFF_GRANT`;
  const readAuditCount = async () => {
    const r = await req(auditUrl, adminToken);
    const arr = Array.isArray(r.j) ? r.j : (r.j?.data?.items ?? r.j?.items ?? []);
    return arr.length;
  };
  const beforeCount = await readAuditCount();
  const agentTeamRow = await prisma.orgStaff.findUnique({ where: { id: tempAgent.id }, select: { staffRole: true, dataScope: true, funcPerms: true } });
  const patchRes = await req(`/agent/team/${tempAgent.id}`, agentToken, 'PATCH', {
    staffRole: agentTeamRow.staffRole,
    dataScope: agentTeamRow.dataScope,
    funcPerms: agentTeamRow.funcPerms,
  });
  const afterCount = await readAuditCount();
  ok('编辑授权字段补写 STAFF_GRANT 审计（E-27）', afterCount > beforeCount, `before=${beforeCount} after=${afterCount} patch=${patchRes.s}`);

  console.log('\n── 12. M-21 档 A 堵越权（E-18 / E-19 / E-20）──');
  // E-18：PROVIDER self 成员（13900001003）读模板列表 → 空集（subjectId 哨兵）
  const pTemplates = await req('/provider/services', pLogin.j?.accessToken);
  ok('PROVIDER self 成员读模板列表空集（E-18）', pTemplates.s === 403 || (pTemplates.s === 200 && (pTemplates.j?.data?.items ?? pTemplates.j?.items ?? []).length === 0), `status=${pTemplates.s}`);
  // E-19：self 成员写操作 → 403（档 A 集中门禁，且不产生脏数据）
  const pWrite = await req('/provider/team', pLogin.j?.accessToken, 'POST', {
    name: 'E19 脏数据探测', phone: '13900001003', staffRole: '执行专员', dataScope: 'self', funcPerms: ['order:view'],
  });
  ok('PROVIDER self 成员写操作 403（E-19）', pWrite.s === 403, `status=${pWrite.s}`);
  const ghost = await prisma.orgStaff.findFirst({ where: { name: 'E19 脏数据探测' }, select: { id: true } });
  ok('写操作未产生脏数据（E-19）', !ghost, JSON.stringify(ghost));

  console.log('\n── 13. M-22 批 1 CONSOLE 读端点白名单（E-23 / E-24 / E-25）──');
  // E-23：CONSOLE 成员 dataScope=all + perm → /admin/qualifications 200
  // 存量成员 18963818841 是「客服/工单」岗（all 但无 qualification:manage），临时补该 perm。
  // 该成员已在 §1 snapshotStaff，finally 会还原 funcPerms/dataScope。
  if (memberStaff) {
    const perms = Array.from(new Set([...(await prisma.orgStaff.findUnique({ where: { id: memberStaff.id }, select: { funcPerms: true } }))?.funcPerms ?? [], 'qualification:manage']));
    await prisma.orgStaff.update({ where: { id: memberStaff.id }, data: { funcPerms: perms, dataScope: 'all' } });
  }
  const permLogin = await login(memberPhone);
  const whiteOk = await req('/admin/qualifications', permLogin.j?.accessToken);
  ok('CONSOLE 成员(all+perm)访问白名单读端点 200（E-23）', whiteOk.s === 200, `status=${whiteOk.s}`);

  // E-25：ADMIN 与视察访问行为不变
  const adminWhite = await req('/admin/qualifications', adminToken);
  ok('ADMIN 访问白名单读端点仍 200（E-25）', adminWhite.s === 200, `status=${adminWhite.s}`);

  // E-24：把该成员 dataScope 临时改 self → 同一端点 403（requireScope 生效）
  if (memberStaff) {
    await prisma.orgStaff.update({ where: { id: memberStaff.id }, data: { dataScope: 'self' } });
    const selfLogin = await login(memberPhone);
    const whiteDenied = await req('/admin/qualifications', selfLogin.j?.accessToken);
    ok('CONSOLE 成员(self)访问白名单读端点 403（E-24）', whiteDenied.s === 403, `status=${whiteDenied.s}`);
  }
} catch (e) {
  fail += 1;
  console.error('  ❌ 验收中断：', e?.message ?? e);
} finally {
  await cleanup();
  await prisma.$disconnect();
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail === 0 ? 0 : 1;
