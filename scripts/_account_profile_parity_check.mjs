#!/usr/bin/env node
/**
 * 运营端四角色「账户详情」× web 端「用户视角 · 账户详情」一致性核验。
 *
 * 真源：apps/web/src/i18n/locales/zh-CN/common.json 的 userCenter.account 文案块
 *      （web 端 Account.tsx 查看态五个板块的标签与副标题均取自该块）。
 * 受检：apps/admin/src/pages/account/ProfilePage.tsx
 *      —— CommonSections（四角色共用）+ IdentityPanel + SecurityPanel。
 *
 * 校验维度（严格对齐要求：内容结构 / 字段顺序 / 字段项 / 文案 / 模块排列）：
 *  ① 五个公共板块的「标题 + 副标题」文案逐字一致，且出现顺序一致；
 *  ② 每个板块内字段标签的集合与**先后顺序**与 web 一致（不遗漏、不新增）；
 *  ③ 归属与作用域四条取值口径：USER 视角须与 web 完全一致（客户 / 自身 / 用户视角）；
 *  ④ 账号安全第三方账号排列：微信 → 支付宝 → QQ（与 web thirdParty 数组一致）。
 *
 * 用法：node scripts/_account_profile_parity_check.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const WEB_LOCALE = path.join(ROOT, 'apps/web/src/i18n/locales/zh-CN/common.json');
const ADMIN_PAGE = path.join(ROOT, 'apps/admin/src/pages/account/ProfilePage.tsx');
const WEB_PAGE = path.join(ROOT, 'apps/web/src/user/Account.tsx');

const acc = JSON.parse(fs.readFileSync(WEB_LOCALE, 'utf8')).userCenter.account;
const admin = fs.readFileSync(ADMIN_PAGE, 'utf8');
const web = fs.readFileSync(WEB_PAGE, 'utf8');
// 2026-11-14：「身份认证资料」抽取为共享标准模块，字段顺序 / 标签 / 提示的唯一真源已下沉到共享包。
const RULES = fs.readFileSync(path.join(ROOT, 'packages/qualification/src/identity-cert-rules.ts'), 'utf8');
const SHARED_PANEL = fs.readFileSync(path.join(ROOT, 'packages/qualification-ui/src/IdentityMaterialPanel.tsx'), 'utf8');

/** 按起止锚点截取源码片段 */
function slice(src, startAnchor, endAnchor) {
  const i = src.indexOf(startAnchor);
  if (i < 0) throw new Error('start anchor not found: ' + startAnchor);
  const j = src.indexOf(endAnchor, i);
  if (j < 0) throw new Error('end anchor not found: ' + endAnchor);
  return src.slice(i, j);
}

const commonSrc = slice(admin, 'const CommonSections = (', 'const AdminSections =');
const identitySrc = slice(admin, 'const IdentityPanel = (', '/* ───────── 账号安全');
const securitySrc = slice(admin, 'const SecurityPanel = (', '/* ───────── 原子组件');

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok, detail });

/** 出现顺序是否单调递增（同时要求全部存在） */
function assertOrdered(name, src, labels) {
  let cursor = -1;
  const missing = [];
  for (const lb of labels) {
    const at = src.indexOf(lb, cursor + 1);
    if (at < 0) {
      // 再全局找一次，用来说明是「顺序错」还是「缺失」
      const anywhere = src.indexOf(lb);
      missing.push(anywhere < 0 ? `${lb}（缺失）` : `${lb}（顺序错位）`);
      continue;
    }
    cursor = at;
  }
  check(name, missing.length === 0, missing.length ? '✗ ' + missing.join(' / ') : '✓ ' + labels.join(' → '));
}

/* ① 板块标题 + 副标题：文案与顺序（web 端 Panel title/hint 取自 userCenter.account）
 *  2026-11-26 起「账户状态」板块已合并进「基础数据」，不再作为独立板块存在。 */
const panels = [
  ['基础数据', acc.basisData, acc.basisHint, commonSrc],
  ['账号安全', acc.securityGroup, acc.securityHint, securitySrc],
  ['归属与作用域', acc.scopeGroup, acc.scopeHint, commonSrc],
];
// 🔴 账户状态已合并：两端均不得再有独立「账户状态」板块标题
check('账户状态板块已合并·admin', !commonSrc.includes('title="账户状态"'));
check('账户状态板块已合并·web', !/<Panel[^>]*title=\{t\('common:userCenter\.account\.statusGroup'\)/.test(web));
for (const [name, title, hint, src] of panels) {
  check(`板块标题·${name}`, src.includes(`title="${title}"`), `期望 title="${title}"`);
  check(`板块副标题·${name}`, src.includes(`hint="${hint}"`), `期望 hint="${hint}"`);
}
// 「身份认证资料」标题/副标题由共享面板统一提供，两端只调用同一个组件
check('板块标题·身份认证资料（共享出口）',
  SHARED_PANEL.includes(`panelTitle = '${acc.identityGroup}'`) && web.includes('common:userCenter.account.identityGroup'),
  `共享模块应声明 panelTitle = '${acc.identityGroup}'`);
check('板块副标题·身份认证资料（共享出口）',
  SHARED_PANEL.includes(`panelHint = '${acc.identityHint}'`) && web.includes('common:userCenter.account.identityHint'),
  `共享模块应声明 panelHint = '${acc.identityHint}'`);
check('两端账户详情均调用同一个共享面板',
  admin.includes('<IdentityMaterialPanel') && web.includes('<IdentityMaterialPanel'));

/* ② 字段标签集合与顺序
 *  2026-11-26 新布局（8 格 4 行，两端一致）：
 *    用户 ID | 昵称 · 手机号 | 注册时间 · 电子邮箱 | 最后登录 · 个人简介 | 写操作权限
 *  🔴 用户等级 / 认证状态已集成到上方账号板块（Hero），不再出现在基础数据。 */
// 基础数据首字段标签按视角动态（用户 ID / 服务商 ID / 代理商 ID / 管理员 ID），单独校验
assertOrdered('字段顺序·基础数据', commonSrc, [
  'label="昵称"',
  '手机号',
  'label="注册时间"',
  'label="电子邮箱"',
  `label="${acc.lastLogin}"`,
  'label="个人简介"',
  `label="${acc.writePerm}"`,
]);
check('用户等级已移出基础数据·admin', !commonSrc.includes(`label="${acc.userLevel}"`));
check('认证状态已移出基础数据·admin', !commonSrc.includes('label="认证状态"'));
for (const lb of ['用户 ID', '服务商 ID', '代理商 ID', '管理员 ID']) {
  check(`基础数据用户ID标签·${lb}`, admin.includes(`idLabel="${lb}"`), `期望 idLabel="${lb}"`);
}

/**
 * 2026-11-14：字段顺序唯一真源 = packages/qualification 的 IDENTITY_CERT_FIELD_ORDER。
 * 「身份证号 ↔ 出生日期」已互换；两端只提供视觉适配，不再手写 label= 排列。
 */
const orderBlock = RULES.slice(RULES.indexOf('export const IDENTITY_CERT_FIELD_ORDER'), RULES.indexOf('export const IDENTITY_CERT_FIELD_LABELS'));
const fieldOrder = [...orderBlock.matchAll(/'([^']+)'/g)].map((m) => m[1]);
check('字段顺序·身份认证资料（共享真源，身份证号在出生日期之前）',
  JSON.stringify(fieldOrder) === JSON.stringify([
    'idCardFront', 'idCardBack', 'realName', 'gender', 'nation',
    'idCard', 'idCardBirthDate', 'idCardAddress', 'idCardExpire', 'idCardLongTerm',
  ]), fieldOrder.join(' → '));
check('字段顺序·共享面板按数组顺序渲染', SHARED_PANEL.includes('IDENTITY_CERT_FIELD_ORDER.map('));
check('字段顺序·两端不再各自手写身份认证资料 label 排列',
  !identitySrc.includes('label="出生日期"') && !web.includes('label="出生日期"'));
assertOrdered('字段标签·身份认证资料（共享真源）', RULES.slice(RULES.indexOf('IDENTITY_CERT_FIELD_LABELS')), [
  'idCardFront', 'idCardBack', 'realName', 'gender', 'nation',
  'idCard', 'idCardBirthDate', 'idCardAddress', 'idCardExpire', 'idCardLongTerm',
].map((k) => `${k}: `));

// 账号安全：登录密码为字面标签，第三方三项由 thirdParty 数组 map 渲染（顺序另由 ④ 校验）
assertOrdered('字段顺序·账号安全', securitySrc, [`label="${acc.password}"`, 'label={p.label}']);

assertOrdered('字段顺序·归属与作用域', commonSrc, [
  `label="${acc.systemRole}"`,
  'label="所在省/市/区域"',
  `label="${acc.scope}"`,
  `label="${acc.loginLevel}"`,
]);

// 原「账户状态」四字段已并入基础数据：注册时间 / 最后登录 / 写操作权限仍在，
// 账户状态不再作为独立 label，而是作为状态标签并入「写操作权限」格。
assertOrdered('原账户状态字段已并入基础数据', commonSrc, [
  `label="${acc.registeredAt}"`,
  `label="${acc.lastLogin}"`,
  `label="${acc.writePerm}"`,
]);
check('账户状态标签并入写操作权限格·admin', commonSrc.includes('data-testid="toggle-account-status"'));
check('账户状态标签并入写操作权限格·web', web.includes('data-testid="basis-account-status"'));

/* ③ 归属与作用域取值：USER 视角与 web 完全一致 */
const userSect = slice(admin, 'const UserSections = (', '/* ───────── 身份认证资料');
for (const [key, val] of [
  ['systemRole', acc.customerUser],
  ['scopeText', acc.selfScope],
  ['loginLevel', acc.userView],
]) {
  check(
    `USER视角取值·${key}=${val}`,
    userSect.includes(`${key}="${val}"`),
    `期望 ${key}="${val}"（web：${acc[key] ?? ''}）`,
  );
}
// 四视角均不得再带角色代码后缀（web 端为简洁文案，「客户」而非「客户（USER）」）
check('四视角系统角色无角色代码后缀', !/systemRole="[^"]*（[A-Z_]+\）?"/.test(admin), '不得出现 systemRole="客户（USER）" 这类写法');
check('四视角数据作用域无角色代码后缀', !/scopeText="[^"]*（[A-Z_]+\）?"/.test(admin), '不得出现 scopeText="自身（SELF）" 这类写法');

/* ④ 第三方账号排列顺序 */
const tp = slice(securitySrc, 'const thirdParty = [', '];');
const order = [...tp.matchAll(/label: '([^']+)'/g)].map((m) => m[1]);
const expectedTp = `${acc.wechat} → ${acc.alipay} → ${acc.qq}`;
check('第三方账号顺序', order.join(' → ') === expectedTp, `期望 ${expectedTp}，实际 ${order.join(' → ')}`);

/* ⑤ 四视角壳层均复用 CommonSections（相同板块唯一实现，避免任一视角自行拼装导致漂移） */
const shellCount = (admin.match(/<CommonSections[\s\S]{0,24}\{\.\.\.p\}/g) || []).length;
check('四视角均复用 CommonSections', shellCount === 4, `实际 ${shellCount} 处`);

/* ⑥ 头像裁切链路已接入（选择图片 → 裁切弹窗 → 上传） */
check('admin 头像裁切弹窗已接线', admin.includes('<AvatarCropperModal') && admin.includes('data-testid="avatar-file-input"'));
check('web 头像裁切弹窗已接线', web.includes('<AvatarCropperDialog') && web.includes('onAvatarPick'));

/* ⑤ web 端参照：确认参照页四个板块确实存在（避免真源漂移导致空转）
 *  账户状态已并入基础数据，不再是独立板块。 */
for (const lb of [acc.basisData, acc.identityGroup, acc.securityGroup, acc.scopeGroup]) {
  check(`web参照存在·${lb}`, web.includes(`account.${Object.keys(acc).find((k) => acc[k] === lb)}`), `web Account.tsx 应引用 ${lb}`);
}
/* ⑦ 2026-11-26 新布局：两端均把用户等级 / 认证状态集成到账号板块（Hero），
 *    且各板块右上角有独立编辑入口（section-action-*）。 */
check('Hero 集成用户等级·web', web.includes('data-testid="hero-vip-level"'));
check('Hero 集成认证状态·web', web.includes('data-testid="hero-member-state"'));
check('Hero 仅保留 ID·web', web.includes('data-testid="hero-id"'));
check('Hero 集成用户等级·admin', admin.includes('data-testid="hero-vip-level"'));
check('Hero 集成认证状态·admin', admin.includes('data-testid="hero-member-state"'));
check('Hero 仅保留 ID·admin', admin.includes('data-testid="hero-id"'));
check('板块独立编辑入口·admin', admin.includes('data-testid={`section-action-${section}`}'));
check('板块独立编辑入口·web', web.includes('data-testid={`section-action-${section}`}'));

/* 输出 */
let pass = 0;
for (const r of results) {
  if (r.ok) pass += 1;
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  ' + r.detail : ''}`);
}
console.log(`\n总计 ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
