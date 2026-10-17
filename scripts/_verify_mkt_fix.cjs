/**
 * _verify_mkt_fix.cjs — 营销分组 4 缺陷修复的真机验证（2026-10-17）
 *
 * 背景：库内 3 条 OrgStaff（PROVIDER）档案 userId 均为 null（未绑定账号），
 * 不存在可登录的 SP 员工账号。为真实验证「员工放行 + orgId 口径」，
 * 本脚本创建一条最小夹具：把 test_user_alice（13900001001, role=USER）
 * 绑定为 dev_provider_001 的 ACTIVE 员工，验证完成后立即删除该夹具行，
 * 数据库恢复原状（jwt.strategy 每请求重算 staff，绑定即时生效）。
 *
 * 验证项：
 *  A. 缺陷1+2：员工账号 GET /api/marketing-groups → 200 且返回雇佣组织分组（不再 403、orgId=雇佣组织）
 *  B. 缺陷3：POST /:id/members 传假 memberId → count 不含它、skipped 有记录、DB 无该行
 *  C. 缺陷4：candidates 软删名单不出现、新名单排最前（createdAt desc）、CLIENT/BATCH_PROJECT 不报错
 *
 * 运行：node scripts/_verify_mkt_fix.cjs（需服务已在 :3000 运行）
 */
const path = require('node:path');
const { createRequire } = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const require2 = createRequire(path.join(ROOT, 'apps/server/prisma/prisma-client/index.js'));
const { PrismaClient } = require2('.');

const BASE = 'http://localhost:3000';
const ORG_ID = 'dev_provider_001';
const STAFF_USER_ID = 'test_user_alice';
const STAFF_USER_PHONE = '13900001001';
const STAFF_USER_PWD = 'Test123456';

const results = [];
function report(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${name} | ${detail}`);
}

async function api(method, urlPath, { token, body } = {}) {
  const res = await fetch(BASE + urlPath, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* 非 JSON */ }
  return { status: res.status, json };
}

(async () => {
  const prisma = new PrismaClient();
  const cleanup = { orgStaffId: null, listIds: [] };

  try {
    /* ── 0. 夹具：把测试 USER 绑为 dev_provider_001 的 ACTIVE 员工 ── */
    const existing = await prisma.orgStaff.findFirst({
      where: { orgType: 'PROVIDER', orgId: ORG_ID, userId: STAFF_USER_ID },
    });
    if (existing) {
      cleanup.orgStaffId = existing.id;
      console.log(`[setup] 复用已有绑定 OrgStaff#${existing.id}`);
    } else {
      const row = await prisma.orgStaff.create({
        data: {
          orgType: 'PROVIDER',
          orgId: ORG_ID,
          userId: STAFF_USER_ID,
          memberNo: 'MT-VRF9001',
          name: '验证夹具-员工',
          phone: STAFF_USER_PHONE,
          accountStatus: 'ACTIVE',
          staffRole: '验证夹具',
          dataScope: 'org',
        },
        select: { id: true },
      });
      cleanup.orgStaffId = row.id;
      console.log(`[setup] 已创建员工绑定夹具 OrgStaff#${row.id}（userId=${STAFF_USER_ID} → orgId=${ORG_ID}）`);
    }

    /* ── 1. 登录拿 token ── */
    const login = await api('POST', '/api/auth/login', {
      body: { type: 'phone', account: STAFF_USER_PHONE, password: STAFF_USER_PWD },
    });
    if (login.status !== 200 || !login.json?.accessToken) {
      report('登录', false, `status=${login.status} body=${JSON.stringify(login.json).slice(0, 200)}`);
      return;
    }
    const token = login.json.accessToken;
    report('登录（员工账号）', true, `role=${login.json.user?.role} staff=${JSON.stringify(login.json.user?.staff?.map((s) => ({ orgType: s.orgType, orgId: s.orgId })))}`);

    /* ── A. 缺陷1+2：员工列表不再 403，且看到雇佣组织的分组 ── */
    const list = await api('GET', '/api/marketing-groups', { token });
    const names = Array.isArray(list.json) ? list.json.map((g) => g.name) : [];
    const expectNames = ['吐鲁番·葡萄节邀请函', '甜蜜时刻'];
    const aPass = list.status === 200 && expectNames.every((n) => names.includes(n));
    report(
      '缺陷1+2：员工 GET /api/marketing-groups',
      aPass,
      `status=${list.status}（修复前 RolesGuard 403） groups=${JSON.stringify(names)}（orgId=雇佣组织 dev_provider_001，修复前为空）`,
    );

    /* ── B. 缺陷3：假 memberId 不再写入 ── */
    const groupId = Array.isArray(list.json) && list.json[0]?.id;
    const fakeId = `fake_member_${Date.now()}`;
    if (groupId) {
      const add = await api('POST', `/api/marketing-groups/${groupId}/members`, {
        token,
        body: { members: [{ memberType: 'GUEST_LIST', memberId: fakeId }] },
      });
      const dbRow = await prisma.marketingGroupMember.findFirst({ where: { memberId: fakeId } });
      const bPass =
        (add.status === 200 || add.status === 201) && // Nest @Post 默认 201
        add.json?.count === 0 &&
        Array.isArray(add.json?.skipped) &&
        add.json.skipped.some((s) => s.memberId === fakeId) &&
        dbRow === null;
      report(
        '缺陷3：假 memberId 不再写入成员表',
        bPass,
        `resp=${JSON.stringify(add.json)} dbRow=${dbRow ? '存在(未修)' : '不存在(已修)'}`,
      );
    } else {
      report('缺陷3：假 memberId 不再写入成员表', false, '未取到分组 id，跳过');
    }

    /* ── C. 缺陷4：候选池软删过滤 + 稳定排序 ── */
    const now = new Date();
    const fresh = await prisma.guestList.create({
      data: { ownerId: ORG_ID, ownerType: 'ORG', orgId: ORG_ID, name: `验证夹具-未删名单-${now.getTime()}`, columnDefs: {} },
      select: { id: true },
    });
    cleanup.listIds.push(fresh.id);
    const deleted = await prisma.guestList.create({
      data: { ownerId: ORG_ID, ownerType: 'ORG', orgId: ORG_ID, name: `验证夹具-软删名单-${now.getTime()}`, columnDefs: {}, deletedAt: now },
      select: { id: true },
    });
    cleanup.listIds.push(deleted.id);

    const cand = await api('GET', '/api/marketing-groups/candidates?memberType=GUEST_LIST', { token });
    const ids = Array.isArray(cand.json) ? cand.json.map((c) => c.id) : [];
    const cPass =
      cand.status === 200 &&
      !ids.includes(deleted.id) &&
      ids.includes(fresh.id) &&
      ids[0] === fresh.id; // createdAt desc：最新建的排最前
    report(
      '缺陷4：候选池软删过滤 + createdAt desc 排序',
      cPass,
      `status=${cand.status} 含软删=${ids.includes(deleted.id)} 含新建=${ids.includes(fresh.id)} 新建在最前=${ids[0] === fresh.id}（take:200 不变）`,
    );

    const candClient = await api('GET', '/api/marketing-groups/candidates?memberType=CLIENT', { token });
    const candBatch = await api('GET', '/api/marketing-groups/candidates?memberType=BATCH_PROJECT', { token });
    report(
      '缺陷4：CLIENT/BATCH_PROJECT 候选池补排序后不报错',
      candClient.status === 200 && candBatch.status === 200,
      `CLIENT status=${candClient.status} 条数=${Array.isArray(candClient.json) ? candClient.json.length : '?'}；BATCH_PROJECT status=${candBatch.status} 条数=${Array.isArray(candBatch.json) ? candBatch.json.length : '?'}`,
    );
  } catch (e) {
    report('脚本异常', false, String(e?.stack || e).slice(0, 500));
  } finally {
    /* ── 清理夹具，恢复原状 ── */
    try {
      if (cleanup.listIds.length) {
        await prisma.guestList.deleteMany({ where: { id: { in: cleanup.listIds } } });
        console.log(`[cleanup] 已删除夹具名单 ${cleanup.listIds.length} 条`);
      }
      if (cleanup.orgStaffId) {
        await prisma.orgStaff.delete({ where: { id: cleanup.orgStaffId } });
        console.log(`[cleanup] 已删除员工绑定夹具 OrgStaff#${cleanup.orgStaffId}`);
      }
    } catch (e) {
      console.log(`[cleanup] 清理失败: ${e.message}`);
    }
    await prisma.$disconnect();

    const failed = results.filter((r) => !r.pass);
    console.log(`\n===== 汇总: ${results.length - failed.length}/${results.length} 通过 =====`);
    process.exit(failed.length ? 1 : 0);
  }
})();
