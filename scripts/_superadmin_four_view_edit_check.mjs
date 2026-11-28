#!/usr/bin/env node
/**
 * 超级管理员（dev_admin_001）四视角「全内容可编辑」静态核验。
 *
 * 需求：
 *  ① 超管数据作用域覆盖全部内容（四视角均能检索到该视角的任意对象）；
 *  ② 超管在四个视角下对「账户详情」的所有档案类内容项均可编辑（含脱敏字段手机号 / 身份证号 / 登录密码）；
 *  ③ 次级角色（AGENT）仍只读，且代管通道不得作用于 ADMIN 账号（防越权）。
 *
 * 受检：
 *  - apps/server/src/admin/admin.service.ts        （updateUserProfile / adminResetPassword / getUserById / 脱敏）
 *  - apps/server/src/admin/admin.controller.ts     （新路由 + @Roles('ADMIN')）
 *  - apps/server/src/admin/dto/admin.dto.ts        （白名单字段声明齐全）
 *  - apps/server/src/common/interceptors/data-scope.interceptor.ts（ADMIN → {} 全量）
 *  - apps/admin/src/pages/account/ProfilePage.tsx  （canEdit / 脱敏开关 / 各内容项编辑入口）
 *  - docs/运营端超级管理员-四视角内容项与编辑权限.md（内容项梳理文档）
 *
 * 用法：node scripts/_superadmin_four_view_edit_check.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const svc = read('apps/server/src/admin/admin.service.ts');
const ctrl = read('apps/server/src/admin/admin.controller.ts');
const dto = read('apps/server/src/admin/dto/admin.dto.ts');
const scope = read('apps/server/src/common/interceptors/data-scope.interceptor.ts');
const page = read('apps/admin/src/pages/account/ProfilePage.tsx');
const docPath = 'docs/运营端超级管理员-四视角内容项与编辑权限.md';

function slice(src, a, b) {
  const i = src.indexOf(a);
  if (i < 0) throw new Error('anchor not found: ' + a);
  const j = src.indexOf(b, i);
  if (j < 0) throw new Error('end anchor not found: ' + b);
  return src.slice(i, j);
}

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok, detail });
const has = (src, s) => src.includes(s);

/* ───────── ① 数据作用域：ADMIN 全量 ───────── */
const scopeFn = slice(scope, 'export function buildDataScope', '@Injectable()');
check('作用域·ADMIN 返回空 where（全平台）', /user\.role === 'ADMIN'[\s\S]{0,80}return \{\}/.test(scopeFn));
check(
  '作用域·AGENT 仍限本辖区',
  has(scopeFn, 'startsWith') || has(scopeFn, 'regionPath'),
);
// 对象检索：ADMIN 不带 regionPath 前缀 → 全量
check(
  '作用域·检索仅对 AGENT 施加区域前缀',
  /user\.role === 'AGENT' && user\.regionPath \? user\.regionPath : undefined/.test(
    read('apps/server/src/console/user-console.controller.ts'),
  ),
);
check('作用域·检索排除回收站账号', /const where: any = \{ isZombie: false \}/.test(read('apps/server/src/console/user-console.controller.ts')));

/* ───────── ② 服务端：编辑接口 + 硬约束 ───────── */
check('接口·PATCH users/:id/profile 已注册', has(ctrl, "@Patch('users/:id/profile')"));
check('接口·POST users/:id/reset-password 已注册', has(ctrl, "@Post('users/:id/reset-password')"));

const ctrlProfile = slice(ctrl, "@Patch('users/:id/profile')", '/** 重置他人登录密码');
check('接口·档案编辑仅 ADMIN（RolesGuard）', /@Roles\('ADMIN'\)[\s\S]{0,120}updateUserProfile/.test(ctrlProfile));
const ctrlReset = slice(ctrl, "@Post('users/:id/reset-password')", '/** 启用/禁用账号');
check('接口·密码重置仅 ADMIN（RolesGuard）', /@Roles\('ADMIN'\)[\s\S]{0,120}resetUserPassword/.test(ctrlReset));

const svcUpdate = slice(svc, 'async updateUserProfile', 'async adminResetPassword');
check('服务·非 ADMIN 调用 403', /operator\.role !== 'ADMIN'[\s\S]{0,120}ForbiddenException/.test(svcUpdate));
check('服务·目标为 ADMIN 时拒绝代管', /target\.role === 'ADMIN'[\s\S]{0,140}ForbiddenException/.test(svcUpdate));
check('服务·reason 必填（空则 400）', /reason[\s\S]{0,120}BadRequestException\('请填写编辑理由/.test(svcUpdate));
check('服务·手机号格式校验', /\/\^1\[3-9\]\\d\{9\}\$\/\.test\(phone\)/.test(svcUpdate));
check('服务·邮箱格式校验', has(svcUpdate, '邮箱格式不正确'));
check('服务·昵称唯一性 409', /该昵称已被占用/.test(svcUpdate));
check('服务·身份证验真', has(svcUpdate, 'isValidIdCard(dto.idCard)'));
check('服务·证件变更撤销材料校验结论', /materialChanged[\s\S]{0,200}identityMaterialVerified = false/.test(svcUpdate));
check('服务·区域由服务端派生 regionPath', /regionPath: region\.regionPath \?\? region\.code/.test(svcUpdate));
check('服务·审计 ACCOUNT_PROFILE_EDIT', has(svcUpdate, 'ACCOUNT_PROFILE_EDIT'));
check('服务·审计只记变化字段', has(svcUpdate, 'changedFields'));
check('服务·审计快照敏感值脱敏', has(svcUpdate, 'maskPhoneForAudit') && has(svcUpdate, 'maskIdCard'));
check('服务·无变更时不产生空审计', has(svcUpdate, 'if (changes.length === 0)'));

const svcReset = slice(svc, 'async adminResetPassword', '/** 启用/禁用账号');
check('服务·重置密码仅 ADMIN', /operator\.role !== 'ADMIN'[\s\S]{0,120}ForbiddenException/.test(svcReset));
check('服务·禁止重置管理员密码', /target\.role === 'ADMIN'[\s\S]{0,140}ForbiddenException/.test(svcReset));
check('服务·密码 bcrypt 落库（明文不落库）', has(svcReset, 'bcrypt.hash(dto.newPassword'));
check('服务·审计 ACCOUNT_PASSWORD_RESET 不含密码', has(svcReset, 'ACCOUNT_PASSWORD_RESET') && has(svcReset, "password: '***'"));

/* 视察详情：ADMIN 返回证件号明文（可编辑前提） */
const getById = slice(svc, 'async getUserById', 'async updateUserProfile');
check('读取·ADMIN 视角返回证件号明文', /viewerRole === 'ADMIN' \|\| !user\.idCard \? user\.idCard : maskIdCard/.test(getById));

/* ───────── ③ DTO 白名单齐全（否则 ValidationPipe 静默忽略） ───────── */
const dtoCls = slice(dto, 'export class AdminUpdateUserProfileDto', 'export class AdminResetPasswordDto');
const required = [
  'nickname', 'realName', 'email', 'phone', 'bio', 'locale', 'gender', 'nation',
  'idCardBirthDate', 'idCardAddress', 'contactAddress', 'idCard', 'idCardFront',
  'idCardBack', 'avatar', 'vipLevel', 'regionId', 'reason',
];
const missing = required.filter((k) => !new RegExp(`\\b${k}\\?:`).test(dtoCls) && !new RegExp(`\\b${k}!:`).test(dtoCls));
check('DTO·档案编辑字段白名单齐全（18 项）', missing.length === 0, missing.length ? '缺失: ' + missing.join(',') : '');

/* ───────── ④ 前端：超管判定与四视角编辑入口 ───────── */
check('前端·超管判定 role=ADMIN', has(page, "const isSuperAdmin = role === 'ADMIN'"));
check('前端·canEdit = 自身视角 或 超管', has(page, 'const canEdit = isOwnView || isSuperAdmin'));
check('前端·只读与否由 canEdit 决定（不再硬编码 inspecting）', has(page, 'readOnly={!canEdit}'));
// 2026-11-26：账号信息(Hero)板块编辑按钮已移除，编辑入口统一由「基础数据」板块 SectionAction 承担
check('前端·编辑入口收敛到基础数据 SectionAction', has(page, 'action={action(\'basis\')}') && has(page, 'const SectionAction'));
check('前端·查看态仍保留代管标识', has(page, '总台 · 代管编辑'));
check('前端·无编辑权不渲染编辑按钮（SectionAction fail-closed）', /if \(!canEdit\) return null;/.test(page));
check('前端·头像在超管视察态也可裁切', has(page, 'onAvatarClick={canEdit ? openAvatarPicker : undefined}'));

/* 保存分流：自身 /auth/me，代管 admin 接口 */
check('前端·保存分流到代管接口', has(page, '/admin/users/${encodeURIComponent(profile.id)}/profile'));
check('前端·代管保存必填理由（弹窗）', has(page, '填写编辑理由（审计留痕）') && has(page, 'data-testid="edit-reason"'));
check('前端·代管保存不写登录者 localStorage', /if \(own\) \{[\s\S]{0,900}localStorage\.setItem/.test(page));

/* 脱敏字段：2026-11-26 起 Hero 不再提供「显示完整信息」开关（PII 收敛），
 * 明文口径改为「当前板块编辑态 或 revealPii 状态」由 fullPhone 统一推导。 */
check('前端·Hero 已移除脱敏开关（PII 收敛）', !has(page, 'toggle-reveal-pii') && has(page, 'fullPhone'));
check('前端·手机号支持明文显示（板块编辑态或 revealPii）',
  /fullPhone \? profile\.phone \|\| '—' : maskPhone\(profile\.phone\)/.test(page));
check('前端·身份证号支持明文显示', has(page, '{revealPii ? profile.idCard : maskId(profile.idCard)}'));
check('前端·手机号修改入口（编辑态）', has(page, 'data-testid="edit-phone"'));
check('前端·手机号代管走 profile 接口', /admin\/users\/\$\{encodeURIComponent\(targetId \?\? ''\)\}\/profile/.test(page));
check('前端·登录密码代管走重置接口', has(page, '/reset-password') && has(page, 'data-testid="change-password"'));
check('前端·代管重置密码弹窗', has(page, 'const ResetPasswordModal'));

/* 其余内容项编辑入口 */
check('前端·账户状态可切换（停用/恢复）', has(page, 'data-testid="toggle-account-status"') && has(page, '/status'));
check('前端·用户等级可调档', has(page, 'data-testid="edit-vip-level"'));
// 2026-11-26：vipLevel 移出通用 EDITABLE，改由 Hero 单独走 ADMIN 端点 + 审计理由，
// 避免通用保存回写覆盖用户等级；自身 PATCH /auth/me 天然不接受 vipLevel。
check('前端·会员等级移出通用表单、走单独 ADMIN 端点',
  !/'vipLevel'/.test(slice(page, 'const EDITABLE = [', '] as const')) &&
  has(page, 'saveVipLevel') && has(page, 'vipLevel: level'));
check('前端·归属区域可编辑（RegionCascader）', has(page, '<RegionCascader') && has(page, "'regionId'"));
check('前端·写操作权限如实反映代管能力', has(page, '可写（总台代管）'));

/* 四视角壳层均复用 CommonSections（编辑入口一致） */
const shellNames = ['AdminSections', 'AgentSections', 'ProviderSections', 'UserSections'];
shellNames.forEach((n) => {
  const src = slice(page, `const ${n} = `, n === 'UserSections' ? '/* ───────── 身份认证资料' : `const ${{ AdminSections: 'AgentSections', AgentSections: 'ProviderSections', ProviderSections: 'UserSections' }[n]} = `);
  check(`视角·${n} 复用 CommonSections 且传 writePerm`, has(src, '<CommonSections') && has(src, 'writePerm={writePermTag(p,'));
});

/* ───────── ⑤ 内容项梳理文档 ───────── */
check('文档·四视角内容项梳理已落盘', fs.existsSync(path.join(ROOT, docPath)));
const doc = fs.existsSync(path.join(ROOT, docPath)) ? read(docPath) : '';
['基础数据', '身份认证资料', '账号安全', '归属与作用域', '账户状态'].forEach((s) =>
  check(`文档·含板块「${s}」`, has(doc, s)),
);
check('文档·明确脱敏字段处理', has(doc, '显示完整信息') && has(doc, '脱敏'));
check('文档·列明只读项及理由', has(doc, '有意保留的只读项'));

/* ───────── 输出 ───────── */
const pass = results.filter((r) => r.ok).length;
results.forEach((r) => {
  const mark = r.ok ? '✅' : '❌';
  console.log(`${mark} ${r.name}${r.ok || !r.detail ? '' : '  ← ' + r.detail}`);
});
console.log(`\n${pass}/${results.length} 通过`);
process.exit(pass === results.length ? 0 : 1);
