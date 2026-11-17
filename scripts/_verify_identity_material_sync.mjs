#!/usr/bin/env node
/**
 * 「主体资质材料」⊕「身份认证资料」单一数据源验收（web 端 / 运营端用户视角共用同一提交契约）。
 *
 * 需求：
 *  ① 表单字段直接引用「身份认证资料」的 User 表字段，自动回填；
 *  ② 用户在表单填写 / 修改的内容同步写回「身份认证资料」；
 *  ③ 两处数据存同一张表，不新建表、不出现两份可编辑副本。
 *
 * 场景：
 *  S1 结构：User 表含 9 个身份字段、迁移只加列未建表、schema 无新 model；
 *  S2 提交：POST /user/qualifications 带 identity → User 表更新（含原本为空的证件有效期）；
 *  S3 回填：/user/dashboard profile 与 /auth/me 读到同一份值（账号详情两个入口）；
 *  S4 派生：申请单材料列 == 由 User 表派生的提交时刻快照；
 *  S5 投影：资格申请详情 assemble 的材料字段 == User 表值；改 User 表后详情立即跟着变；
 *  S6 去重复用短路时仍同步身份资料（不产生第二张申请单）；
 *  S7 非法身份证号被拒、清空字段同步清空；
 *  finally 幂等还原 User 表 + 删除测试申请单及其流转 / 镜像 / 待办消息。
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(import.meta.url);
const { PrismaClient } = require(path.join(ROOT, 'apps/server/prisma/prisma-client/index.js'));
const jwt = require(path.join(ROOT, 'node_modules/.pnpm/jsonwebtoken@9.0.3/node_modules/jsonwebtoken'));

const env = fs.readFileSync(path.join(ROOT, 'apps/server/.env'), 'utf8');
const SECRET = /JWT_SECRET\s*=\s*(.+)/.exec(env)?.[1]?.trim().replace(/^["']|["']$/g, '') || 'h5design_jwt_secret_dev';
const BASE = 'http://localhost:3000/api';
const prisma = new PrismaClient({
  datasources: {
    db: { url: process.env.DATABASE_URL || 'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform' },
  },
});
const tok = (u) => jwt.sign({ sub: u.id, phone: u.phone ?? '', role: u.role }, SECRET, { expiresIn: '2h' });

async function call(method, url, token, body) {
  const r = await fetch(BASE + url, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-json */ }
  return { status: r.status, json, text: text.slice(0, 500) };
}

const results = [];
const check = (name, ok, detail = '') => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
};

/** --kind=agent → 全流程以「入驻 × 代理商」提交；缺省为「入驻 × 服务商」 */
const AGENT = process.argv.includes('--kind=agent');
const MODE_LABEL = AGENT ? 'AGENT' : 'PROVIDER';
console.log(`场景：入驻 × ${MODE_LABEL}（kind=${AGENT ? 'agent' : 'provider'}）`);

const USER_PHONE = '13900009988';
const IDENTITY_COLS = [
  'real_name', 'gender', 'nation', 'id_card', 'id_card_address',
  'id_card_expire', 'id_card_long_term', 'id_card_front', 'id_card_back',
];
const USER_RESTORE_FIELDS = [
  'realName', 'gender', 'nation', 'idCard', 'idCardAddress', 'idCardExpire', 'idCardLongTerm',
  'idCardFront', 'idCardBack', 'identityMaterialVerified', 'identityMaterialVerifiedAt',
  'identityMaterialCheckStatus', 'identityMaterialCheckMessage', 'realNameStatus', 'realNameVerifiedAt',
];

let origUser = null;
const createdAppIds = [];

async function cleanup() {
  if (origUser) {
    const data = {};
    for (const k of USER_RESTORE_FIELDS) data[k] = origUser[k] ?? null;
    try { await prisma.user.update({ where: { id: origUser.id }, data }); } catch (e) { console.log('  ! 还原 User 失败:', e?.message); }
  }
  for (const appId of createdAppIds) {
    const msgs = await prisma.message.findMany({ where: { bizType: 'QUALIFICATION_FIRST', bizId: appId }, select: { id: true } }).catch(() => []);
    if (msgs.length) {
      await prisma.messageRead.deleteMany({ where: { messageId: { in: msgs.map((m) => m.id) } } }).catch(() => undefined);
      await prisma.message.deleteMany({ where: { id: { in: msgs.map((m) => m.id) } } }).catch(() => undefined);
    }
    const tickets = await prisma.flowTicket.findMany({ where: { bizId: appId }, select: { id: true } }).catch(() => []);
    if (tickets.length) {
      await prisma.flowTransition.deleteMany({ where: { ticketId: { in: tickets.map((t) => t.id) } } }).catch(() => undefined);
      await prisma.flowTicket.deleteMany({ where: { id: { in: tickets.map((t) => t.id) } } }).catch(() => undefined);
    }
    await prisma.qualificationStageCheck.deleteMany({ where: { applicationId: appId } }).catch(() => undefined);
    await prisma.qualificationTransition.deleteMany({ where: { applicationId: appId } }).catch(() => undefined);
    await prisma.qualificationApplication.deleteMany({ where: { id: appId } }).catch((e) => console.log('  ! 删除申请单失败:', e?.message));
  }
  console.log(`\n清理：User 表已还原；${createdAppIds.length} 张测试申请单及其流转 / 镜像 / 待办已删除`);
}

try {
  const user = await prisma.user.findFirst({ where: { phone: USER_PHONE }, select: { id: true, phone: true, role: true, ...Object.fromEntries(USER_RESTORE_FIELDS.map((k) => [k, true])) } });
  if (!user) throw new Error(`测试用户 ${USER_PHONE} 不存在`);
  origUser = { ...user };
  const token = tok(user);

  /* ── S1 结构：单一数据源 ── */
  const cols = await prisma.$queryRawUnsafe(
    "SELECT column_name FROM information_schema.columns WHERE table_name='User' AND column_name = ANY($1::text[])",
    IDENTITY_COLS,
  );
  check('S1 User 表含 9 个身份资料字段', cols.length === 9, `found=${cols.length}/9`);
  const migration = fs.readFileSync(
    path.join(ROOT, 'apps/server/prisma/migrations/20261112000000_identity_cert_validity/migration.sql'), 'utf8',
  );
  check('S1 迁移只加列、未建表', /ALTER TABLE "User"/.test(migration) && !/CREATE TABLE/i.test(migration));
  const schemaText = fs.readFileSync(path.join(ROOT, 'apps/server/prisma/schema.prisma'), 'utf8');
  check('S1 schema 无新建身份资料 model', !/model\s+(IdentityMaterial|SubjectMaterial|QualificationMaterial)\b/.test(schemaText));
  check('S1 schema 的 User 模型含新字段', /idCardExpire\s+String\?/.test(schemaText) && /idCardLongTerm\s+Boolean/.test(schemaText));

  /* 避免证件号唯一性预检误伤：若他人已用同号则换一个合法测试号 */
  const certConflict = await prisma.qualificationApplication.count({ where: { certNo: user.idCard, userId: { not: user.id } } });
  const testCertNo = certConflict ? '11010519491231002X' : user.idCard;

  const basePayload = AGENT
    ? {
        // 代理商：无服务类型；辖区必须三级（省 / 市 / 区县）；11/1101/110101 不与存量代理商重叠
        kind: 'agent',
        reason: 'E2E 主体资质材料单一数据源校验（代理商）',
        regionPath: '11/1101/110101',
        regionLabel: '北京市 / 北京市 / 东城区',
        attachments: ['/uploads/e2e-identity-material.txt'],
      }
    : {
        kind: 'provider',
        reason: 'E2E 主体资质材料单一数据源校验',
        serviceScopes: ['DESIGN'],
        regionPath: '11/1101/110101',
        regionLabel: '北京市 / 北京市 / 东城区',
        attachments: ['/uploads/e2e-identity-material.txt'],
      };

  /* ── S0 双端表单「入驻 × 代理商」链路静态校验（板块共用 + 同款提交契约）── */
  const webForm = fs.readFileSync(path.join(ROOT, 'apps/web/src/user/ApplyForm.tsx'), 'utf8');
  const adminForm = fs.readFileSync(path.join(ROOT, 'apps/admin/src/pages/user/UserApplyForm.tsx'), 'utf8');
  check('S0 web 材料板块覆盖 加入×服务商/代理商 与 入驻（单份 JSX）', /\{showMaterialPanel && \(/.test(webForm) && /const showMaterialPanel = !isJoin \|\| layer === 'PROVIDER' \|\| layer === 'AGENT'/.test(webForm) && /data-testid="panel-identity-material"/.test(webForm));
  check('S0 运营端材料板块覆盖 加入×服务商/代理商 与 入驻（单份 JSX）', /\{showMaterialPanel && \(/.test(adminForm) && /const showMaterialPanel = !isJoin \|\| layer === 'PROVIDER' \|\| layer === 'AGENT'/.test(adminForm) && /data-testid="panel-identity-material"/.test(adminForm));
  check('S0 双端提交都只带 identity 对象', (webForm.match(/identity: toIdentityMaterialInput\(identity\)/g) ?? []).length === 1 && (adminForm.match(/identity: toIdentityMaterialInput\(identity\)/g) ?? []).length === 1);
  check('S0 双端按申请层次派生 kind=agent', /layer === 'AGENT' \? 'agent' : 'provider'/.test(webForm) && /layer === 'AGENT' \? 'agent' : 'provider'/.test(adminForm));
  // 2026-11-13 第九轮：运营端材料校验块守卫由 isJoin 改为 tunnelJoin（编辑重提按原单隧道）。
  check('S0 双端身份资料校验不区分层次',
    /const tunnelJoin = editingId \? editKind === 'JOIN' : isJoin/.test(adminForm)
    && /if \(!tunnelJoin\) \{/.test(adminForm)
    && /if \(!identity\.realName\.trim\(\)\)/.test(webForm));
  check(`S0 当前场景 kind=${AGENT ? 'agent' : 'provider'}`, basePayload.kind === (AGENT ? 'agent' : 'provider'));
  if (AGENT) {
    check('S0 代理商提交无需服务类型', !('serviceScopes' in basePayload));
    check('S0 代理商辖区为三级（省/市/区县）', String(basePayload.regionPath).split('/').filter(Boolean).length === 3);
  }
  const identityA = {
    realName: '马涛',
    gender: 'M',
    nation: '回族',
    idCard: testCertNo,
    idCardAddress: '昌吉市亚中路 E2E-1',
    idCardExpire: '2030-12-31',
    idCardLongTerm: false,
    idCardFront: user.idCardFront,
    idCardBack: user.idCardBack,
  };

  /* ── S2 提交：只传 identity，服务端写 User 表 ── */
  const r1 = await call('POST', '/user/qualifications', token, { ...basePayload, identity: identityA });
  check('S2 提交 HTTP 201/200', r1.status === 201 || r1.status === 200, `status=${r1.status} body=${r1.text.slice(0, 160)}`);
  const appId = r1.json?.id ?? null;
  if (appId) createdAppIds.push(appId);
  check('S2 返回申请单 id', !!appId, `id=${appId}`);
  check('S2 请求体不含旧材料副本字段', !('applicantName' in basePayload) && !('certNo' in basePayload));
  if (AGENT && appId) {
    const kindRow = await prisma.qualificationApplication.findUnique({
      where: { id: appId },
      select: { kind: true, regionPath: true },
    });
    check('S2 生成 agent 单（层次未被降级为 provider）', kindRow?.kind === 'agent', `kind=${kindRow?.kind}`);
    check('S2 代理商辖区完整落库', kindRow?.regionPath === basePayload.regionPath, `rp=${kindRow?.regionPath}`);
  }

  const after = await prisma.user.findUnique({ where: { id: user.id }, select: Object.fromEntries(USER_RESTORE_FIELDS.map((k) => [k, true])) });
  check('S2 User.realName 同步', after.realName === identityA.realName, `got=${after.realName}`);
  check('S2 User.gender / nation 同步', after.gender === 'M' && after.nation === '回族', `gender=${after.gender} nation=${after.nation}`);
  check('S2 User.idCard 同步', after.idCard === testCertNo, `got=${after.idCard}`);
  check('S2 User.idCardAddress 同步', after.idCardAddress === identityA.idCardAddress, `got=${after.idCardAddress}`);
  check('S2 User.idCardExpire 从空补齐', after.idCardExpire === '2030-12-31', `was=${origUser.idCardExpire} now=${after.idCardExpire}`);
  check('S2 证件两面影像同步', after.idCardFront === identityA.idCardFront && after.idCardBack === identityA.idCardBack);

  /* ── S3 账号详情两个入口读到同一份值 ── */
  const dash = await call('GET', '/user/dashboard', token);
  const prof = dash.json?.profile;
  check('S3 dashboard profile 返回身份资料', !!prof, `status=${dash.status}`);
  check('S3 dashboard idCardExpire 同值', prof?.idCardExpire === '2030-12-31', `got=${prof?.idCardExpire}`);
  check('S3 dashboard 六字段同值', prof?.idCard === testCertNo && prof?.nation === '回族' && prof?.idCardAddress === identityA.idCardAddress);
  const me = await call('GET', '/auth/me', token);
  check('S3 /auth/me 也带新字段', me.status === 200 && me.json?.idCardExpire === '2030-12-31', `status=${me.status} got=${me.json?.idCardExpire}`);

  /* ── S4 申请单材料列 = 由 User 表派生的审计快照 ── */
  if (appId) {
    const appRow = await prisma.qualificationApplication.findUnique({ where: { id: appId } });
    check('S4 快照 applicantName == User.realName', appRow?.applicantName === after.realName, `got=${appRow?.applicantName}`);
    check('S4 快照 certNo == User.idCard', appRow?.certNo === after.idCard, `got=${appRow?.certNo}`);
    check('S4 快照 certExpire == User.idCardExpire', appRow?.certExpire === after.idCardExpire, `got=${appRow?.certExpire}`);
    check('S4 快照 phone/certType 由服务端派生', appRow?.phone === user.phone && appRow?.certType === 'ID_CARD', `phone=${appRow?.phone} certType=${appRow?.certType}`);

    /* ── S5 assemble 详情投影恒以 User 表为真相源 ── */
    const d1 = await call('GET', `/user/qualifications/${appId}`, token);
    check('S5 详情材料字段来自 User 表', d1.json?.certNo === after.idCard && d1.json?.certExpire === '2030-12-31', `certNo=${d1.json?.certNo} expire=${d1.json?.certExpire}`);
    check('S5 详情回带 gender/nation/住址/影像', d1.json?.gender === 'M' && d1.json?.nation === '回族' && d1.json?.idCardAddress === identityA.idCardAddress && !!d1.json?.idCardFront);

    // 模拟「账号详情」修改身份资料：详情展示必须立即跟着变（单一数据源）
    await prisma.user.update({ where: { id: user.id }, data: { realName: '马涛（账号详情已改）', idCardExpire: '2035-01-01' } });
    const d2 = await call('GET', `/user/qualifications/${appId}`, token);
    check('S5 改账号资料后详情立即同值', d2.json?.applicantName === '马涛（账号详情已改）' && d2.json?.certExpire === '2035-01-01', `name=${d2.json?.applicantName} expire=${d2.json?.certExpire}`);
  }

  /* ── S6 在途单去重复用短路时，身份资料仍须同步 ── */
  const countBefore = await prisma.qualificationApplication.count({ where: { userId: user.id } });
  const identityB = { ...identityA, realName: '马涛E2E', idCardExpire: '2040-06-30', idCardLongTerm: true, idCardAddress: '昌吉市亚中路 E2E-2' };
  const r2 = await call('POST', '/user/qualifications', token, { ...basePayload, identity: identityB });
  check('S6 重复提交 HTTP 200/201', r2.status === 200 || r2.status === 201, `status=${r2.status}`);
  check('S6 响应标记 duplicated', r2.json?.duplicated === true, `duplicated=${r2.json?.duplicated}`);
  const countAfter = await prisma.qualificationApplication.count({ where: { userId: user.id } });
  check('S6 未新建第二张申请单', countAfter === countBefore, `before=${countBefore} after=${countAfter}`);
  const u2 = await prisma.user.findUnique({ where: { id: user.id } });
  check('S6 去重短路仍同步身份资料', u2.realName === '马涛E2E' && u2.idCardExpire === '' && u2.idCardLongTerm === true && u2.idCardAddress === identityB.idCardAddress,
    `name=${u2.realName} expire=${u2.idCardExpire} longTerm=${u2.idCardLongTerm}`);

  /* ── S7 非法证件号被拒 + 清空字段同步清空 ── */
  const bad = await call('POST', '/user/qualifications', token, { ...basePayload, identity: { ...identityA, idCard: '123456789012345678' } });
  check('S7 非法身份证号返回 400', bad.status === 400, `status=${bad.status} body=${bad.text.slice(0, 120)}`);
  const cleared = await call('POST', '/user/qualifications', token, { ...basePayload, identity: { ...identityA, nation: '', idCardAddress: '' } });
  check('S7 清空字段提交成功', cleared.status === 200 || cleared.status === 201, `status=${cleared.status}`);
  const u3 = await prisma.user.findUnique({ where: { id: user.id } });
  check('S7 清空字段同步写回 User 表', u3.nation === null && u3.idCardAddress === null, `nation=${u3.nation} addr=${u3.idCardAddress}`);

} catch (e) {
  console.error('EXCEPTION', e?.stack || e?.message);
  results.push(false);
} finally {
  await cleanup();
  await prisma.$disconnect();
}

const passed = results.filter(Boolean).length;
console.log(`\n=== ${passed}/${results.length} PASS ===`);
process.exit(passed === results.length ? 0 : 1);
