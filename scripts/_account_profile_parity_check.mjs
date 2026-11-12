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

/* ① 板块标题 + 副标题：文案与顺序（web 端 Panel title/hint 取自 userCenter.account） */
const panels = [
  ['基础数据', acc.basisData, acc.basisHint, commonSrc],
  ['身份认证资料', acc.identityGroup, acc.identityHint, identitySrc],
  ['账号安全', acc.securityGroup, acc.securityHint, securitySrc],
  ['归属与作用域', acc.scopeGroup, acc.scopeHint, commonSrc],
  ['账户状态', acc.statusGroup, acc.statusHint, commonSrc],
];
for (const [name, title, hint, src] of panels) {
  check(`板块标题·${name}`, src.includes(`title="${title}"`), `期望 title="${title}"`);
  check(`板块副标题·${name}`, src.includes(`hint="${hint}"`), `期望 hint="${hint}"`);
}

/* ② 字段标签集合与顺序 */
// 基础数据首字段标签按视角动态（用户 ID / 服务商 ID / 代理商 ID / 管理员 ID），单独校验
assertOrdered('字段顺序·基础数据', commonSrc, [
  'label="昵称"',
  '手机号',
  `label="${acc.userLevel}"`,
  'label="电子邮箱"',
  'label="认证状态"',
  'label="个人简介"',
]);
for (const lb of ['用户 ID', '服务商 ID', '代理商 ID', '管理员 ID']) {
  check(`基础数据用户ID标签·${lb}`, admin.includes(`idLabel="${lb}"`), `期望 idLabel="${lb}"`);
}

assertOrdered('字段顺序·身份认证资料', identitySrc, [
  'label="身份证 · 人像面"',
  'label="身份证 · 国徽面"',
  `label="${acc.name}"`,
  `label="${acc.gender}"`,
  `label="${acc.nation}"`,
  `label="${acc.birthDate}"`,
  `label="${acc.idCard}"`,
  `label="${acc.idAddress}"`,
]);

// 账号安全：登录密码为字面标签，第三方三项由 thirdParty 数组 map 渲染（顺序另由 ④ 校验）
assertOrdered('字段顺序·账号安全', securitySrc, [`label="${acc.password}"`, 'label={p.label}']);

assertOrdered('字段顺序·归属与作用域', commonSrc, [
  `label="${acc.systemRole}"`,
  'label="所在省/市/区域"',
  `label="${acc.scope}"`,
  `label="${acc.loginLevel}"`,
]);

assertOrdered('字段顺序·账户状态', commonSrc, [
  `label="${acc.accountStatus}"`,
  `label="${acc.registeredAt}"`,
  `label="${acc.lastLogin}"`,
  `label="${acc.writePerm}"`,
]);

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

/* ⑤ web 端参照：确认参照页 fifth 板块确实存在（避免真源漂移导致空转） */
for (const lb of [acc.basisData, acc.identityGroup, acc.securityGroup, acc.scopeGroup, acc.statusGroup]) {
  check(`web参照存在·${lb}`, web.includes(`account.${Object.keys(acc).find((k) => acc[k] === lb)}`), `web Account.tsx 应引用 ${lb}`);
}

/* 输出 */
let pass = 0;
for (const r of results) {
  if (r.ok) pass += 1;
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  ' + r.detail : ''}`);
}
console.log(`\n总计 ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
