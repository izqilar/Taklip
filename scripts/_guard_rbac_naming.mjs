/**
 * 守门：运营端 RBAC 三视角命名 + 字段映射（docs/运营端RBAC模块职责重构方案.md）。
 *
 * 固化：
 *  - 菜单 META label：三视角统一「员工管理 / 角色管理 / 岗位管理」；
 *  - 页面标题/按钮：岗位管理、角色管理、新建角色；员工管理走 menu.*.roles；
 *  - 员工表单：deptId/templateId 落库 + 邮箱/性别占位不落库 + 备注→personality(LongTextArea)；
 *  - 岗位表单：refCode 标准参考不落库 + 自动生成 code；
 *  - 后端：DTO 支持 deptId/templateId + service 组织归属校验；
 *  - 6 语 menu.*.roles 三视角一致；不改 API 路径/权限树/数据范围。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const RES = read('apps/admin/src/config/resources.tsx');
const ROLES = read('apps/admin/src/pages/roles.tsx');
const GOV = read('apps/admin/src/pages/orgGovernance.tsx');
const GOV_SVC = read('apps/server/src/authorization/org-governance.service.ts');
const DTO = read('apps/server/src/console/dto/staff.dto.ts');
const SVC = read('apps/server/src/console/staff.service.ts');
// 岗位区块（OrgPostsPage 函数体）：避免部门页 orderNum 的「排序」列/注释干扰岗位页面断言
const POST_BLOCK = GOV.slice(GOV.indexOf('export function OrgPostsPage'), GOV.indexOf('export function RoleTemplatesPage'));

let pass = 0, fail = 0;
const check = (cond, msg) => { if (cond) pass += 1; else { fail += 1; console.log('  ❌', msg); } };

console.log('--- 菜单命名（三视角）---');
check(!RES.includes("META('角色与权限'") && !RES.includes("META('员工角色'"), '旧名「角色与权限/员工角色」已清除');
check(!RES.includes("META('角色模板'") && !RES.includes("META('岗位字典'"), '旧名「角色模板/岗位字典」已清除');
check((RES.match(/META\('员工管理'/g) ?? []).length === 3, '三视角「员工管理」×3');
check((RES.match(/META\('角色管理'/g) ?? []).length === 3, '三视角「角色管理」×3');
check((RES.match(/META\('岗位管理'/g) ?? []).length === 3, '三视角「岗位管理」×3');
// API 路径不变
for (const name of ['admin/roles', 'agent/roles', 'sp/roles', 'admin/role-templates', 'agent/role-templates', 'sp/role-templates', 'admin/org-posts', 'agent/org-posts', 'sp/org-posts']) {
  check(RES.includes(`name: '${name}'`), `资源 name 不变：${name}`);
}

console.log('--- 页面标题 / 按钮 ---');
check(GOV.includes('title="岗位管理"'), '岗位管理页标题');
check(GOV.includes('title="角色管理"'), '角色管理页标题');
check(GOV.includes('>新建角色<'), '新建角色按钮');
check(ROLES.includes("t(`menu.${layer === 'provider' ? 'sp' : layer}.roles`"), '员工管理标题走 menu.*.roles');

console.log('--- 员工表单字段映射 ---');
check(ROLES.includes('name="deptId"'), '归属部门字段 deptId');
check(ROLES.includes('name="templateIds"'), '承担角色字段 templateIds（v3 多选）');
check(ROLES.includes('name="email"'), '电子邮箱占位字段');
check(ROLES.includes('name="gender"'), '员工性别占位字段');
check(/name="personality"[\s\S]{0,120}LongTextArea/.test(ROLES), '备注→personality（LongTextArea AI 润色）');
check(/personality:\s*v\.personality/.test(ROLES), '备注仍落 personality');
// 邮箱/性别不进 payload
const payloadBlock = ROLES.slice(ROLES.indexOf('const payload = {'), ROLES.indexOf('try {', ROLES.indexOf('const payload = {')));
check(!/email\s*:/.test(payloadBlock) && !/gender\s*:/.test(payloadBlock), '邮箱/性别不进提交 payload（不落库）');
// v1.4：部门加载改用 staffViewOrgId(org)（与后端 team orgId 同源收窄，修双「招商部」）
check(ROLES.includes("const orgId = staffViewOrgId(org)"), '部门/模板加载取 orgId（v1.4 staffViewOrgId 同源收窄）');

console.log('--- 岗位表单字段映射（v1.6：编码隐式生成 / 排序移除）---');
check(!/name="code"/.test(POST_BLOCK) && !/<Form\.Item[^>]*岗位编码/.test(POST_BLOCK), 'v1.6 岗位编码组件已从表单移除');
check(!/name="sort"/.test(POST_BLOCK) && !/title: '排序'/.test(POST_BLOCK), 'v1.6 排序组件与列已移除');
check(GOV_SVC.includes("dto.orgType === 'PROVIDER' ? 'SP' : dto.orgType"), 'v1.6 后端 code 层代号 PROVIDER→SP');
// v1.6：submit 剥离 refCode/perms/serviceType/code/sort（编码由后端隐式生成）
check(/code: _code, sort: _sort/.test(GOV) && /\.\.\.postPayload/.test(GOV), 'v1.6 submit 剥离 code/sort（不传前端编码）');
check(GOV_SVC.includes('const code = `${tag}::${name}`'), 'v1.6 后端按 层代号::名称 隐式生成 code');
check(GOV.includes('>修改<'), '岗位列表「修改」入口');

console.log('--- 后端 deptId/templateId 打通 ---');
check(/deptId\?: string/.test(DTO) && /templateId\?: string/.test(DTO), 'DTO 支持 deptId/templateId');
check(SVC.includes('resolveStaffRefs'), 'service 组织归属校验方法存在');
check(SVC.includes('orgDept.findFirst'), '部门归属校验');
check(/OR: \[\{ orgId \}, \{ orgId: null \}\]/.test(SVC), '模板兼容平台预置(null)');
check(SVC.includes('deptId: refs.deptId') && SVC.includes('templateId: refs.templateId'), 'create 落库 deptId/templateId');

console.log('--- 6 语 menu.*.roles 一致 ---');
for (const p of ['zh-CN', 'en', 'kk-CN', 'ky-CN', 'ug', 'uz-CN']) {
  const d = JSON.parse(read(`apps/admin/src/i18n/locales/${p}/common.json`));
  const roles = [d.menu?.admin?.roles, d.menu?.agent?.roles, d.menu?.sp?.roles];
  check(roles.every(Boolean) && new Set(roles).size === 1, `${p}: 三视角 menu.*.roles 一致 (${roles[0]})`);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exitCode = 1;
