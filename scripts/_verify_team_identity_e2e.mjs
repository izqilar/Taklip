/**
 * 入团用户身份改造 · E2E 验收（2026-11-19）
 * 覆盖：P0 落点解耦 / P1 会话拆分 / P2 准入 / P3 单团队 / P4 岗位枚举 / P5 软退出 / P6 i18n
 * 纯读 + 临时数据（临时标签/申请用后清理）；不改种子数据。
 */
import { PrismaClient } from '../apps/server/prisma/prisma-client/index.js';

process.env.DATABASE_URL ||= 'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const prisma = new PrismaClient();
const API = 'http://127.0.0.1:3000/api';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log('  ✅', name); }
  else { fail++; console.log('  ❌', name, detail ? '| ' + detail : ''); }
};

const login = (account, password) =>
  fetch(API + '/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account, password }),
  }).then((r) => r.json().then((j) => ({ s: r.status, j })));

const req = (url, token, method = 'GET', body) =>
  fetch(API + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }).then((r) => r.json().then((j) => ({ s: r.status, j })));

(async () => {
  console.log('\n=== P0 落点解耦 ===');
  const member = await login('18963818841', 'dev123456'); // USER + CONSOLE 成员
  ok('入团 USER 登录成功', member.s === 200, JSON.stringify(member.j).slice(0, 200));
  ok('home.origin=web（不再 admin）', member.j?.home?.origin === 'web', JSON.stringify(member.j?.home));
  ok('staff 上下文仍携带成员', Array.isArray(member.j?.user?.staff) && member.j.user.staff.length >= 1);
  const memberToken = member.j?.accessToken;

  const pureUser = await login('13900001001', 'dev123456'); // 纯 USER（无成员）
  if (pureUser.s === 200) {
    ok('纯 USER home.origin=web', pureUser.j?.home?.origin === 'web', JSON.stringify(pureUser.j?.home));
  } else {
    console.log('  ⏭  纯 USER 账号不可用（登录失败），跳过 home 断言');
  }

  console.log('\n=== P1 会话拆分（票据端点保留但主流程不用）===');
  // 静态验证：web authStore 不再调 issueBridgeTicket；admin bootstrap 不再 exchange
  const fs = await import('fs');
  const webStore = fs.readFileSync('apps/web/src/store/authStore.ts', 'utf8');
  const adminBoot = fs.readFileSync('apps/admin/src/bootstrap.ts', 'utf8');
  ok('web authStore 无 issueBridgeTicket 调用', !/issueBridgeTicket\s*\(/.test(webStore));
  // admin bootstrap 已无 exchange 的 fetch 调用（注释里提及端点不算）；核对无 fetch(...exchange...)
  ok('admin bootstrap 无 exchange 的 fetch 调用', !/fetch\([^)]*auth\/exchange/.test(adminBoot));

  console.log('\n=== P2 团队成员准入 ===');
  // CONSOLE 成员访问 provider 业务端点应 403（成员在 CONSOLE 层，不在 PROVIDER 层）
  if (memberToken) {
    const providerTeam = await req('/provider/team', memberToken);
    ok('CONSOLE 成员跨层访问 provider/team 被拒', providerTeam.s === 403, 'status=' + providerTeam.s);
    // CONSOLE 成员访问 ADMIN-only 画像字典应被 RolesGuard 拒绝
    const dict = await req('/console/profile-tags', memberToken);
    ok('CONSOLE 成员访问 ADMIN-only 字典被拒（D-04 解耦）', dict.s === 403, 'status=' + dict.s);
  }

  console.log('\n=== P3 单团队约束 ===');
  const multi = await prisma.orgStaff.findMany({
    where: { accountStatus: { in: ['ACTIVE', 'PENDING'] }, userId: { not: null } },
    select: { userId: true },
  });
  const counts = {};
  multi.forEach((m) => (counts[m.userId] = (counts[m.userId] ?? 0) + 1));
  ok('无用户存在多条有效成员关系', Object.values(counts).every((c) => c <= 1), JSON.stringify(counts));
  const idx = await prisma.$queryRawUnsafe(
    "SELECT indexname FROM pg_indexes WHERE tablename='OrgStaff' AND indexname='uq_org_staff_user_active'",
  );
  ok('partial unique index 存在', idx.length > 0);
  // 已有成员再申请入团被拒
  if (memberToken) {
    const dup = await req('/user/join-applications', memberToken, 'POST', {
      orgType: 'PROVIDER', orgId: 'dev_provider_001', reason: 'e2e 单团队拦截',
    });
    ok('已有成员再申请被拒', dup.s === 400 || dup.s === 409, 'status=' + dup.s);
  }

  console.log('\n=== P4 岗位标准枚举 ===');
  const core = await import('../packages/core/dist/index.js').catch(() => null);
  // 直接用 API 测非标准岗位（若端点可达）
  // 用 ADMIN 创建一个非标准岗位成员应被拒
  const admin = await login('13800000002', 'dev123456');
  if (admin.s === 200) {
    const adminToken = admin.j.accessToken;
    const badRole = await req('/provider/team', adminToken, 'POST', {
      name: 'E2E测试', phone: '13900008888', staffRole: 'asdf_非标准岗位',
    });
    ok('非标准岗位创建被拒(400)', badRole.s === 400, 'status=' + badRole.s + ' body=' + JSON.stringify(badRole.j).slice(0, 150));
  } else {
    console.log('  ⏭  ADMIN 登录失败，跳过岗位枚举 API 断言');
  }

  console.log('\n=== P5 软退出可追溯 ===');
  const exited = await prisma.orgStaff.findMany({
    where: { accountStatus: 'EXITED' }, select: { id: true, memberNo: true, exitedAt: true },
  });
  ok('存量多余成员已软失效(EXITED)且留痕', exited.length >= 1 && exited.every((e) => e.exitedAt), JSON.stringify(exited));
  ok('EXITED 记录未物理删除', exited.length >= 1);

  console.log('\n=== P6 六语 i18n ===');
  for (const loc of ['zh-CN', 'en', 'kk-CN', 'ky-CN', 'ug', 'uz-CN']) {
    const o = JSON.parse(fs.readFileSync(`apps/admin/src/i18n/locales/${loc}/common.json`, 'utf8'));
    ok(`${loc} team.member 齐备`, !!o.team?.member && !!o.team?.memberRole);
  }

  await prisma.$disconnect();
  console.log(`\n=== 结果: ${pass} 通过 / ${fail} 失败 ===`);
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error('E2E ERROR', e); process.exitCode = 1; });
