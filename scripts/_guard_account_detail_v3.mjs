#!/usr/bin/env node
/**
 * 账户详情 v3 静态守门（2026-11-26）
 * ① 六个只读板块去掉「编辑」按钮（账号信息 / 账号安全 / 会员与资产 / 服务与资质 / 辖区经营 / 职能与权限）
 * ② 身份认证面板不再内联 Panel 包装（失焦根因），改用稳定 panelAction
 * ③ 归属与作用域字段改名：系统角色→角色类型、登录层级→所属主管部门
 * ④ 完整区域路径 + 主管部门派生字段：后端下发 regionNamePath / superiorOrg，前端消费
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const admin = read('apps/admin/src/pages/account/ProfilePage.tsx');
const web = read('apps/web/src/user/Account.tsx');
const shared = read('packages/qualification-ui/src/IdentityMaterialPanel.tsx');
const authSvc = read('apps/server/src/auth/auth.service.ts');
const userConsole = read('apps/server/src/console/user-console.controller.ts');
const superior = read('apps/server/src/common/identity/superior-org.ts');
const zh = read('apps/web/src/i18n/locales/zh-CN/common.json');

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, detail); }
};
const section = (src, title) => {
  // 取 <Panel title="X" ...> 到下一个 <Panel 或 </> 片段，粗略检查该板块是否带 action
  const i = src.indexOf(`title="${title}"`);
  if (i < 0) return '';
  return src.slice(i, i + 400);
};

/* ── ① 只读板块编辑按钮移除 ── */
const heroSeg = admin.slice(admin.indexOf('const Hero = ('), admin.indexOf('/* ───────── 按角色渲染分区'));
check('admin Hero 无编辑按钮',
  !/onClick=\{onEdit\}/.test(heroSeg) &&
  !/<Button[^>]*>\s*代管编辑/.test(heroSeg) &&
  !heroSeg.includes('data-testid="hero-edit"'));
const secSeg = admin.slice(admin.indexOf('const SecurityPanel'), admin.indexOf('const AdminSections'));
check('admin 账号安全无板块 action', !secSeg.includes('action={action'));
for (const title of ['职能与权限', '辖区经营', '服务与资质', '会员与资产']) {
  const seg = section(admin, title);
  check(`admin「${title}」无 readOnlySectionAction`, !seg.includes('readOnlySectionAction'), seg.slice(0, 120));
}
// admin 三个保留编辑按钮的板块仍在
for (const t of ['基础数据', '归属与作用域']) {
  check(`admin「${t}」保留编辑按钮`, section(admin, t).includes('action={action('));
}
// web Hero 无编辑按钮
const webHero = web.slice(web.indexOf('const AccountPage'), web.indexOf('data-testid="panel-basis"'));
check('web Hero 无 account-edit 按钮', !webHero.includes('data-testid="account-edit"'));
check('web 账号安全/会员与资产/贡献等级无 readOnlySectionAction',
  (web.match(/readOnlySectionAction\(/g) || []).length === 0,
  String((web.match(/readOnlySectionAction\(/g) || []).length));

/* ── ② 身份认证失焦根因消除 ── */
check('admin 无内联 Panel 包装（失焦根因）', !admin.includes('Panel={(props) => <IdentityPanelShell'));
check('admin 用稳定 panelAction', admin.includes('panelAction={action}'));
check('共享面板支持 panelAction prop', shared.includes('panelAction?: ReactNode') && shared.includes('action={panelAction}'));

/* ── ③ 字段改名 ── */
check('admin 角色类型标签', admin.includes('<Field label="角色类型"') && !admin.includes('<Field label="系统角色"'));
check('admin 所属主管部门标签', admin.includes('<Field label="所属主管部门"') && !admin.includes('<Field label="登录层级"'));
check('web i18n 系统角色→角色类型', zh.includes('"systemRole": "角色类型"'));
check('web i18n 登录层级→所属主管部门', zh.includes('"loginLevel": "所属主管部门"'));
check('web 归属板块消费 superiorText', web.includes('value={superiorText}'));

/* ── ④ 派生字段：后端下发 + 前端消费 ── */
check('共享工具存在且按 role 分支', superior.includes("user.role === 'USER'") && superior.includes("user.role === 'SERVICE_PROVIDER'"));
check('辖区用户匹配 APPROVED 服务商', superior.includes("providerStatus: 'APPROVED'") && superior.includes("orderBy: { createdAt: 'desc' }"));
check('服务商走 resolveAgentId 最长前缀', superior.includes('resolveAgentId(regionPath)'));
check('auth.service 注入派生字段', authSvc.includes('resolveSuperiorInfo(') && authSvc.includes('...superior'));
check('user dashboard 注入派生字段', userConsole.includes('resolveSuperiorInfo(') && userConsole.includes('...superior'));
check('admin 消费 regionNamePath', admin.includes('profile.regionNamePath'));
check('web 消费 regionNamePath', web.includes('prof.regionNamePath'));
check('admin 消费 superiorOrg', admin.includes('profile.superiorOrg?.name'));
check('web 消费 superiorOrg', web.includes('prof.superiorOrg?.name'));

console.log(`\n=== ${pass} PASS / ${fail} FAIL ===`);
process.exitCode = fail ? 1 : 0;
