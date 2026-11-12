/**
 * 注册管线改造 —— 端到端验收脚本（6 大验收要点）
 *
 * 运行：node scripts/verify_registration_pipeline.mjs
 * 前置：:3000 服务已启动（node dist/main），DATABASE_URL 指向 h5design_platform。
 *
 * 覆盖：
 *  1. 三角色注册均为 PRE_ACTIVE + role 正确 + 统一引导路径
 *  2. 预备会员调用任何有偿功能均被统一策略层拦截，提示语一致
 *  3. 普通用户不填身份证 OCR 也能在转正必填项完整后转为 ACTIVE
 *  4. 高风险功能触发身份材料检查（未通过拦截 / 通过后放行）
 *  5. OCR 三路径：质量重试 / 无关或不一致阻断 / 合法材料通过（含回填）
 *  6. 暂存与转正两路径行为明确 + 并发乐观锁防状态覆盖
 *
 * E2E 防泄漏：try/finally + SIGINT/SIGTERM + 清理幂等；exit 移出 try/finally。
 */
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const { PrismaClient } = require('../apps/server/prisma/prisma-client/index.js');
const prisma = new PrismaClient();

const BASE = 'http://127.0.0.1:3000';
/** 2026-11-10：独立「完善个人资料」页下线，403 统一提示语改指账户详情编辑态 */
const PRE_ACTIVE_MESSAGE =
  '你当前处于预备会员状态，无权使用此服务，请前往「账户详情」点击「编辑」完善资料，成为正式会员并申请相关权限后再试。';
const ACCOUNT_PATH = '/user/account';
const IDENTITY_PATH = '/user/account#identity-material';

let pass = 0;
let fail = 0;
const createdUserIds = [];
const createdRegionIds = [];
let stopped = false;

function check(name, ok, detail = '') {
  if (ok) {
    pass += 1;
    console.log(`  ✅ ${name}${detail ? ' — ' + detail : ''}`);
  } else {
    fail += 1;
    console.log(`  ❌ ${name}${detail ? ' — ' + detail : ''}`);
  }
}

async function api(path, { method = 'GET', token, body } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  let json = null;
  const text = await res.text();
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text.slice(0, 200) };
  }
  return { status: res.status, json };
}

const suffix = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
function phone(n) {
  return `139${String(n).padStart(2, '0')}${suffix}`.slice(0, 11);
}

/**
 * 注册接口限流 5 次/分钟/IP（RateLimitGuard(5, 60_000, 'register')）。
 * 本脚本一次要注册 4 个账号，若刚跑过其它注册验收（如 UI 冒烟）会连续撞 429；
 * 429 时服务端并未建号，等待窗口滚过后用同一手机号重试即可，避免「假失败」。
 */
async function register(role, n, extra = {}) {
  const p = phone(n);
  let r;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    r = await api('/api/auth/register', {
      method: 'POST',
      body: { phone: p, password: 'dev123456', role, nickname: `验收${role}${n}${suffix}`, ...extra },
    });
    if (r.status !== 429) break;
    console.log(`  ⏳ 注册触发限流，等待窗口重置后重试（${attempt + 1}/6）`);
    await new Promise((resolve) => setTimeout(resolve, 15_000));
  }
  if (r.json?.user?.id) createdUserIds.push(r.json.user.id);
  return { ...r, phone: p };
}

async function ensureRegion() {
  const region = await prisma.region.findFirst({ select: { id: true } });
  if (region) return region.id;
  const code = `QA${suffix}`.slice(0, 12);
  const created = await prisma.region.create({
    data: { code, name: '验收临时行政区', level: 3, regionPath: code },
    select: { id: true },
  });
  createdRegionIds.push(created.id);
  return created.id;
}

async function cleanup() {
  if (!createdUserIds.length && !createdRegionIds.length) return;
  try {
    if (createdUserIds.length) {
      await prisma.project.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.identityMaterialCheck.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    if (createdRegionIds.length) {
      await prisma.region.deleteMany({ where: { id: { in: createdRegionIds } } });
    }
    console.log(`\n🧹 清理完成：${createdUserIds.length} 个测试账号 / ${createdRegionIds.length} 个临时行政区`);
  } catch (e) {
    console.log(`\n⚠️ 清理异常（可重跑，幂等）：${e.message}`);
  }
}

function onStop() {
  if (stopped) return;
  stopped = true;
  cleanup().finally(() => process.exit(130));
}
process.on('SIGINT', onStop);
process.on('SIGTERM', onStop);

async function main() {
  console.log('=== 注册管线改造 · 端到端验收 ===\n');
  const regionId = await ensureRegion();

  // ——— 验收 1：三角色注册后均为预备会员 ———
  console.log('【1】三角色注册 → PRE_ACTIVE + 统一引导');
  const accounts = {};
  let n = 1;
  for (const role of ['USER', 'SERVICE_PROVIDER', 'AGENT']) {
    const r = await register(role, n++);
    accounts[role] = r;
    check(
      `${role} 注册成功且为预备会员`,
      r.status === 200 && r.json?.memberState === 0 && r.json?.user?.memberState === 0,
      `status=${r.status} memberState=${r.json?.memberState}`,
    );
    check(`${role} 角色与引导路径正确`,
      r.json?.user?.role === role && r.json?.guide === ACCOUNT_PATH,
      `role=${r.json?.user?.role} guide=${r.json?.guide}`);
  }
  const preToken = accounts.USER.json?.accessToken;

  // ——— 验收 2：预备会员有偿功能统一拦截 ———
  console.log('\n【2】预备会员调用有偿功能 → 统一策略层拦截');
  const paidCalls = [
    ['保存设计稿', 'POST', '/api/projects', { title: '验收' }],
    ['渲染请柬作品', 'POST', '/api/export/prepare', { projectId: 'x' }],
    ['批量渲染', 'POST', '/api/invitations/batch-generate', {}],
    ['使用设计模板', 'POST', '/api/templates/any-template-id/use', {}],
    ['对外发布', 'POST', '/api/publish/any-project-id', {}],
    ['资金提现', 'POST', '/api/wallet/withdraw', { amount: 1 }],
    ['服务商接单', 'POST', '/api/provider/team/join-applications/any/accept', {}],
    // 本轮补漏：同一业务能力的并列入口 / 被通用规则遮蔽的高风险动作
    ['服务商提现（并列入口）', 'POST', '/api/provider/withdrawals', { amount: 1 }],
    ['服务商作品发布（并列入口）', 'POST', '/api/provider/works/any-project-id/publish', {}],
    ['服务商服务发布（并列入口）', 'POST', '/api/provider/services/any-service-id/publish', {}],
    ['批量解锁记录（高风险）', 'POST', '/api/invitations/projects/any-project-id/unlock-record', {}],
  ];
  for (const [label, method, path, body] of paidCalls) {
    const r = await api(path, { method, token: preToken, body });
    check(`${label} 被统一拦截`,
      r.status === 403 && r.json?.code === 'PRE_ACTIVE_RESTRICTED' && r.json?.message === PRE_ACTIVE_MESSAGE,
      `status=${r.status} code=${r.json?.code}`);
    check(`${label} 引导路径一致`, r.json?.guide === ACCOUNT_PATH, `guide=${r.json?.guide}`);
  }
  // 普通浏览 / 资料完善不得被拦
  const stateRes = await api('/api/user/member-state', { token: preToken });
  check('预备会员可读取会员状态（资料自救通道不被拦）', stateRes.status === 200, `status=${stateRes.status}`);

  // ——— 验收 3：暂存 / 转正两路径 ———
  console.log('\n【3】完善资料：暂存保持预备会员 → 必填齐全后转正（USER 无 OCR）');
  const incomplete = await api('/api/user/profile/complete', {
    method: 'POST', token: preToken, body: { nickname: '验收暂存', bio: '已暂存内容' },
  });
  check('必填不齐 → 暂存成功且保持 PRE_ACTIVE',
    incomplete.status === 200 && incomplete.json?.activated === false &&
    incomplete.json?.saved === true && incomplete.json?.memberState === 0,
    `status=${incomplete.status} activated=${incomplete.json?.activated}`);
  check('返回明确缺失项（含账号安全/归属，不含身份证 OCR）',
    Array.isArray(incomplete.json?.missing) &&
    incomplete.json.missing.some((m) => m.field === 'email') &&
    incomplete.json.missing.some((m) => m.field === 'regionId') &&
    !incomplete.json.missing.some((m) => /idCard|identity/i.test(m.field)),
    `missing=${(incomplete.json?.missing || []).map((m) => m.field).join(',')}`);
  const saved = await prisma.user.findUnique({
    where: { id: accounts.USER.json.user.id }, select: { bio: true, memberState: true },
  });
  check('暂存内容确实落库', saved?.bio === '已暂存内容' && saved?.memberState === 0,
    `bio=${saved?.bio}`);

  const complete = await api('/api/user/profile/complete', {
    method: 'POST', token: preToken,
    body: { email: `qa${suffix}@example.com`, regionId },
  });
  check('USER 不填身份证 OCR 也能转正 ACTIVE',
    complete.status === 200 && complete.json?.activated === true && complete.json?.memberState === 1,
    `status=${complete.status} activated=${complete.json?.activated} errors=${JSON.stringify(complete.json?.errors)}`);
  const dbUser = await prisma.user.findUnique({
    where: { id: accounts.USER.json.user.id },
    select: { memberState: true, stateVersion: true, identityMaterialVerified: true, memberLevel: true, regionPath: true },
  });
  check('状态时间/版本/展示枚举同步一致',
    dbUser?.memberState === 1 && dbUser?.stateVersion === 1 && dbUser?.memberLevel === 'FORMAL' && !!dbUser?.regionPath,
    `stateVersion=${dbUser?.stateVersion} memberLevel=${dbUser?.memberLevel}`);
  check('转正未连带通过身份材料', dbUser?.identityMaterialVerified === false);

  const paidAfter = await api('/api/projects', {
    method: 'POST', token: preToken, body: { title: '转正后正常建稿' },
  });
  check('转正后普通有偿功能放行（不再 403 PRE_ACTIVE_RESTRICTED）',
    paidAfter.status !== 403 || paidAfter.json?.code !== 'PRE_ACTIVE_RESTRICTED',
    `status=${paidAfter.status} code=${paidAfter.json?.code}`);

  // ——— 验收 4：高风险功能触发材料检查 ———
  console.log('\n【4】高风险功能 → 身份认证材料功能触发式收集');
  const highRiskBefore = await api('/api/publish/any-project-id', {
    method: 'POST', token: preToken, body: {},
  });
  check('未通过材料校验 → 高风险功能被拦截',
    highRiskBefore.status === 403 && highRiskBefore.json?.code === 'IDENTITY_MATERIAL_REQUIRED',
    `status=${highRiskBefore.status} code=${highRiskBefore.json?.code}`);
  check('提示引导到账户详情的身份认证资料区',
    highRiskBefore.json?.guide === IDENTITY_PATH,
    `guide=${highRiskBefore.json?.guide}`);
  check('提示语不宣称实名认证/活体/人脸比对',
    !/实名认证|活体|人脸比对/.test(highRiskBefore.json?.message || ''),
    highRiskBefore.json?.message?.slice(0, 40));

  // ——— 验收 5：OCR 三路径 ———
  console.log('\n【5】OCR 证件材料合法性校验：质量重试 / 阻断 / 通过回填');
  const materialToken = accounts.SERVICE_PROVIDER.json?.accessToken;
  const materialUserId = accounts.SERVICE_PROVIDER.json?.user?.id;
  const base = { frontKey: '/uploads/qa-front.webp', backKey: '/uploads/qa-back.webp' };

  const retry = await api('/api/user/identity-material/verify', {
    method: 'POST', token: materialToken,
    body: { ...base, sample: 'low-confidence', realName: '验收用户', idCard: '110101199001011234' },
  });
  check('图像质量低置信度 → QUALITY_RETRY 且不阻断（可重试）',
    retry.status === 200 && retry.json?.status === 'QUALITY_RETRY' && retry.json?.verified === false,
    `status=${retry.status} result=${retry.json?.status}`);

  const irrelevant = await api('/api/user/identity-material/verify', {
    method: 'POST', token: materialToken, body: { ...base, sample: 'irrelevant' },
  });
  check('明确无关图片 → BLOCKED 并提示有效身份证明资质',
    irrelevant.status === 200 && irrelevant.json?.status === 'BLOCKED' && irrelevant.json?.verified === false &&
    /身份证明|有效/.test(irrelevant.json?.message || ''),
    `result=${irrelevant.json?.status}`);

  const mismatch = await api('/api/user/identity-material/verify', {
    method: 'POST', token: materialToken,
    body: { ...base, sample: 'mismatch', realName: '张三', idCard: '110101199001011234' },
  });
  check('正反面/填写信息不一致 → BLOCKED', mismatch.json?.status === 'BLOCKED', `result=${mismatch.json?.status}`);

  // 只上传图片、未填写实名信息：关键字段不可识别时允许重拍重试（不被误判为无效证件）
  const noDeclared = await api('/api/user/identity-material/verify', {
    method: 'POST', token: materialToken, body: { ...base, sample: 'normal' },
  });
  check('仅上传图片且未识别到关键字段 → 可重试而非误阻断',
    noDeclared.json?.status === 'QUALITY_RETRY' && noDeclared.json?.verified === false,
    `result=${noDeclared.json?.status}`);

  const verified = await api('/api/user/identity-material/verify', {
    method: 'POST', token: materialToken,
    body: {
      ...base, sample: 'normal',
      realName: '验收实名', idCard: '110101199001011234',
      recognized: { name: '验收实名', idNumber: '110101199001011234' },
    },
  });
  check('合法材料 → VERIFIED 且标记 identity_material_verified',
    verified.status === 200 && verified.json?.status === 'VERIFIED' && verified.json?.verified === true,
    `result=${verified.json?.status}`);
  check('返回结果明确「仅材料合法性校验」语义',
    verified.json?.scope === 'ID_CARD_MATERIAL_LEGITIMACY_ONLY' && verified.json?.simulated === true);
  const afterOcr = await prisma.user.findUnique({
    where: { id: materialUserId },
    select: { identityMaterialVerified: true, realName: true, idCard: true, memberState: true },
  });
  check('识别结果回填姓名/身份证号且不改变会员状态',
    afterOcr?.identityMaterialVerified === true && afterOcr?.realName === '验收实名' &&
    afterOcr?.idCard === '110101199001011234' && afterOcr?.memberState === 0,
    `realName=${afterOcr?.realName} memberState=${afterOcr?.memberState}`);

  // 该账号补齐必填转正后，高风险功能应不再被策略层拦
  const spComplete = await api('/api/user/profile/complete', {
    method: 'POST', token: materialToken,
    body: {
      realName: '验收实名', email: `sp${suffix}@example.com`, regionId,
      contactAddress: '验收经营地址',
    },
  });
  check('服务商按角色必填补齐后转正',
    spComplete.json?.activated === true && spComplete.json?.memberState === 1,
    `missing=${(spComplete.json?.missing || []).map((m) => m.field).join(',')}`);
  const highRiskAfter = await api('/api/publish/any-project-id', {
    method: 'POST', token: materialToken, body: {},
  });
  check('材料通过 + 转正后高风险功能不再被策略层拦截',
    highRiskAfter.status !== 403 || !['IDENTITY_MATERIAL_REQUIRED', 'PRE_ACTIVE_RESTRICTED'].includes(highRiskAfter.json?.code),
    `status=${highRiskAfter.status} code=${highRiskAfter.json?.code}`);

  // ——— 本轮补充 R4：证件材料变更后，旧的校验结论必须失效 ———
  console.log('\n【5b】证件材料变更 → 撤销 VERIFIED → 重新校验后恢复');
  const materialState = (id) => prisma.user.findUnique({
    where: { id },
    select: { identityMaterialVerified: true, identityMaterialCheckStatus: true },
  });
  const keepOnly = await api('/api/user/profile/complete', {
    method: 'POST', token: materialToken, body: { bio: '不改证件材料' },
  });
  const afterKeep = await materialState(materialUserId);
  check('只改非证件字段不撤销材料校验',
    keepOnly.status === 200 && afterKeep?.identityMaterialVerified === true,
    `verified=${afterKeep?.identityMaterialVerified}`);

  const changedFront = '/uploads/qa-front-CHANGED.webp';
  const changeRes = await api('/api/user/profile/complete', {
    method: 'POST', token: materialToken, body: { idCardFront: changedFront },
  });
  const afterChange = await materialState(materialUserId);
  check('完善资料页换人像面 ⇒ 撤销 VERIFIED 且状态回 NONE',
    changeRes.status === 200 && afterChange?.identityMaterialVerified === false &&
    afterChange?.identityMaterialCheckStatus === 'NONE',
    `verified=${afterChange?.identityMaterialVerified} status=${afterChange?.identityMaterialCheckStatus}`);
  const blockedAgain = await api('/api/publish/any-project-id', {
    method: 'POST', token: materialToken, body: {},
  });
  check('撤销后高风险功能重新被拦',
    blockedAgain.status === 403 && blockedAgain.json?.code === 'IDENTITY_MATERIAL_REQUIRED',
    `status=${blockedAgain.status} code=${blockedAgain.json?.code}`);

  const reVerified = await api('/api/user/identity-material/verify', {
    method: 'POST', token: materialToken,
    body: {
      frontKey: changedFront, backKey: base.backKey, sample: 'normal',
      realName: '验收实名', idCard: '110101199001011234',
      recognized: { name: '验收实名', idNumber: '110101199001011234' },
    },
  });
  check('重新提交并校验通过 ⇒ 恢复 VERIFIED',
    reVerified.json?.status === 'VERIFIED' && reVerified.json?.verified === true,
    `result=${reVerified.json?.status}`);
  const unblocked = await api('/api/publish/any-project-id', {
    method: 'POST', token: materialToken, body: {},
  });
  check('重新校验后高风险功能恢复放行',
    unblocked.status !== 403 || unblocked.json?.code !== 'IDENTITY_MATERIAL_REQUIRED',
    `status=${unblocked.status} code=${unblocked.json?.code}`);

  // 另一条证件写入入口（账户详情 PATCH /api/auth/me）同样必须撤销
  const patchRes = await api('/api/auth/me', {
    method: 'PATCH', token: materialToken,
    body: { idCardBack: '/uploads/qa-back-CHANGED.webp' },
  });
  const afterPatch = await materialState(materialUserId);
  check('账户详情页换国徽面同样撤销 VERIFIED',
    patchRes.status === 200 && afterPatch?.identityMaterialVerified === false,
    `status=${patchRes.status} verified=${afterPatch?.identityMaterialVerified}`);

  // ——— 本轮新增 R4：身份证六字段识别 / 手填比对 / 全链路持久化 ———
  console.log('\n【5c】六字段识别、手填比对与账户详情映射');
  const sixToken = accounts.AGENT.json?.accessToken;
  const sixUserId = accounts.AGENT.json?.user?.id;
  const recognizedSix = {
    name: '验收六字段', gender: '男', nation: '汉', birthDate: '1990-01-01',
    idNumber: '110101199001011234', address: '北京市东城区验收路 1 号',
  };
  const sixVerified = await api('/api/user/identity-material/verify', {
    method: 'POST', token: sixToken,
    body: {
      ...base, sample: 'normal',
      realName: recognizedSix.name, idCard: recognizedSix.idNumber,
      recognized: recognizedSix,
    },
  });
  check('六字段材料 → VERIFIED 且返回完整 recognized',
    sixVerified.status === 200 && sixVerified.json?.status === 'VERIFIED' &&
    ['name', 'gender', 'nation', 'birthDate', 'idNumber', 'address']
      .every((k) => !!sixVerified.json?.recognized?.[k]),
    `result=${sixVerified.json?.status}`);
  const sixSelect = {
    realName: true, gender: true, nation: true, idCardBirthDate: true,
    idCard: true, idCardAddress: true, identityMaterialVerified: true,
  };
  const sixDb = await prisma.user.findUnique({ where: { id: sixUserId }, select: sixSelect });
  check('识别结果回填六字段（性别归一化 M、日期 YYYY-MM-DD）',
    sixDb?.realName === '验收六字段' && sixDb?.gender === 'M' && sixDb?.nation === '汉' &&
    sixDb?.idCardBirthDate === '1990-01-01' && sixDb?.idCard === '110101199001011234' &&
    sixDb?.idCardAddress === '北京市东城区验收路 1 号' && sixDb?.identityMaterialVerified === true,
    JSON.stringify(sixDb));

  const mismatchSix = await api('/api/user/identity-material/verify', {
    method: 'POST', token: sixToken,
    body: {
      ...base, sample: 'normal', realName: recognizedSix.name, idCard: recognizedSix.idNumber,
      nation: '维吾尔族', recognized: recognizedSix,
    },
  });
  check('手填民族与证件识别值不一致 → BLOCKED',
    mismatchSix.status === 200 && mismatchSix.json?.status === 'BLOCKED' &&
    mismatchSix.json?.verified === false,
    `result=${mismatchSix.json?.status}`);

  // dashboard 属 console 模块，AGENT 视角有辖区校验（无 regionPath 会 403 且无 profile），
  // 故映射用已转正的 USER 账号验证：先写三字段，再读回。
  await api('/api/auth/me', {
    method: 'PATCH', token: preToken,
    body: { nation: '汉', idCardBirthDate: '1990-01-01', idCardAddress: '北京市东城区验收路 1 号' },
  });
  const dashboardSix = await api('/api/user/dashboard', { token: preToken });
  check('dashboard.profile 映射三个新字段',
    dashboardSix.status === 200 && dashboardSix.json?.profile?.nation === '汉' &&
    dashboardSix.json?.profile?.idCardBirthDate === '1990-01-01' &&
    dashboardSix.json?.profile?.idCardAddress === '北京市东城区验收路 1 号',
    `status=${dashboardSix.status} nation=${dashboardSix.json?.profile?.nation}`);

  const patchSix = await api('/api/auth/me', {
    method: 'PATCH', token: sixToken,
    body: { nation: '回', idCardBirthDate: '1991-02-02', idCardAddress: '北京市海淀区验收路 2 号' },
  });
  const patchSixDb = await prisma.user.findUnique({ where: { id: sixUserId }, select: sixSelect });
  check('PATCH /api/auth/me 不吞三个新字段且 DB 终态一致',
    patchSix.status === 200 && patchSixDb?.nation === '回' &&
    patchSixDb?.idCardBirthDate === '1991-02-02' &&
    patchSixDb?.idCardAddress === '北京市海淀区验收路 2 号',
    `status=${patchSix.status} nation=${patchSixDb?.nation}`);

  const cpSix = await api('/api/user/profile/complete', {
    method: 'POST', token: sixToken,
    body: { nation: '满', idCardBirthDate: '1992-03-03', idCardAddress: '上海市验收路 3 号' },
  });
  const cpSixDb = await prisma.user.findUnique({ where: { id: sixUserId }, select: sixSelect });
  check('编辑态保存（complete）同样写入三个新字段',
    cpSix.status === 200 && cpSixDb?.nation === '满' &&
    cpSixDb?.idCardBirthDate === '1992-03-03' && cpSixDb?.idCardAddress === '上海市验收路 3 号',
    `status=${cpSix.status} nation=${cpSixDb?.nation}`);

  // ——— 验收 6：并发乐观锁 ———
  console.log('\n【6】状态流转乐观锁：并发请求不得错误覆盖');
  const race = await register('USER', 90);
  const raceToken = race.json?.accessToken;
  const raceBody = { email: `race${suffix}@example.com`, regionId };
  const [r1, r2] = await Promise.all([
    api('/api/user/profile/complete', { method: 'POST', token: raceToken, body: raceBody }),
    api('/api/user/profile/complete', { method: 'POST', token: raceToken, body: raceBody }),
  ]);
  const activatedCount = [r1, r2].filter((r) => r.json?.activated === true).length;
  const noServerError = [r1, r2].every((r) => r.status < 500);
  check('并发两次保存：最多一次转正成功、无 500',
    activatedCount <= 1 && noServerError,
    `r1=${r1.status}/${r1.json?.activated} r2=${r2.status}/${r2.json?.activated}`);
  const raceDb = await prisma.user.findUnique({
    where: { id: race.json?.user?.id }, select: { memberState: true, stateVersion: true },
  });
  check('最终状态一致（ACTIVE 且版本未错乱）',
    raceDb?.memberState === 1 && raceDb?.stateVersion === 1,
    `memberState=${raceDb?.memberState} stateVersion=${raceDb?.stateVersion}`);
}

let exitCode = 0;
try {
  await main();
} catch (e) {
  fail += 1;
  console.error('\n💥 验收脚本异常：', e);
} finally {
  await cleanup();
  await prisma.$disconnect();
  console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`);
  exitCode = fail > 0 ? 1 : 0;
}
process.exit(exitCode);
