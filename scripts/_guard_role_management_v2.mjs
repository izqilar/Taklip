/**
 * 守门：角色管理 v2.2（序号 / 去岗位 / 两档权限范围 / 表单联动 / 默认与状态 Switch）
 * 静态校验三视角共用组件与服务端模板链路，不依赖服务运行。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const GOV = read('apps/admin/src/pages/orgGovernance.tsx');
const SVC = read('apps/server/src/authorization/org-governance.service.ts');
const STAFF = read('apps/server/src/console/staff.service.ts');
const CORE = read('packages/core/src/staff-roles.ts');
const BLOCK = GOV.slice(GOV.indexOf('export function RoleTemplatesPage'));
/** 角色表单抽屉区域（排除同组件内的数据权限域弹窗，后者保留自定义树标题） */
const FORM = BLOCK.slice(BLOCK.indexOf('<Drawer title={editing'), BLOCK.indexOf('</Drawer>'));

let pass = 0, fail = 0;
const check = (cond, msg) => {
  if (cond) { pass += 1; console.log('  PASS', msg); }
  else { fail += 1; console.log('  FAIL', msg); }
};

console.log('--- 1 序号 + 岗位清理 ---');
check(/title: '序号', key: 'seq'/.test(BLOCK), '角色列表首列为「序号」');
check(/index \+ 1/.test(BLOCK), '序号按当前记录总数自动编号');
check(!/title: '岗位', dataIndex: 'staffRole'/.test(BLOCK), '角色列表无「岗位」列');
check(!/name="staffRole"/.test(BLOCK), '角色表单无「岗位」字段');
check(!/postNameOptions|loadPostNames/.test(BLOCK), '岗位候选加载代码已移除');
check(/delete payload\.staffRole/.test(BLOCK), '提交时剥离 staffRole 残留字段');
check(!/staffRole: string/.test(SVC.slice(SVC.indexOf('async createTemplate'), SVC.indexOf('async updateTemplate'))), '服务端 createTemplate DTO 无 staffRole');
check(!/staffRole: v\.staffRole/.test(SVC), '模板新建/更新不回写 staffRole');
check(/staffRole: ''/.test(SVC), 'DB 兼容列以空串落库');
check(/staffRole: member\.staffRole/.test(SVC), '批量授予沿用成员岗位而非模板岗位');
check(!/tpl\.staffRole/.test(STAFF), '默认模板预填不再读模板岗位');

console.log('--- 2 数据权限域弹窗 ---');
check(/title="数据权限域"/.test(BLOCK), '列表权限域点击进入数据权限域弹窗');
check(/全部数据权限/.test(GOV) && /自定义数据权限/.test(GOV), '权限范围保留全部/自定义两档');
check(!/本部门数据权限|本部门及以下权限|仅本人数据权限/.test(GOV), '其余权限范围选项已从角色页删除');
check(/<Input value=\{scopeRow\?\.name \?\? ''\} disabled aria-label="角色名称"/.test(BLOCK), '角色名称为灰色不可编辑输入框');
check(/<Input value=\{ORG_LABEL\[scopeOrg\] \?\? scopeOrg\} disabled aria-label="组织层"/.test(BLOCK), '组织层为灰色不可编辑输入框');
check(/scopeValue === 'custom'/.test(BLOCK) && /<MenuPermTree org=\{scopeOrg\}/.test(BLOCK), '自定义权限时展开菜单权限树');
check(/coreStaffPermPool\(scopeOrg\)/.test(BLOCK), '平铺视图沿用同一权限池');
check(/dataScope !== 'custom' && dataScope !== 'all' && !validDataScope/.test(SVC), 'custom/all 仅在模板层放行，不污染 core 数据范围真源');
check(/if \(scope === 'custom'\) return 'self'/.test(CORE), 'custom 授予成员时收窄为 self');

console.log('--- 3 默认/状态 Switch ---');
check(/<Switch size="small" checked=\{!!v\}/.test(BLOCK), '默认列改为 Switch');
check(/<Switch size="small" checked=\{v === 'ACTIVE'\}/.test(BLOCK), '状态列改为 Switch');
check(/where: \{ isDefault: true, id: \{ not: id \} \}/.test(SVC), '后端默认角色全局互斥');
check(/where: \{ isDefault: true \}/.test(SVC), '新建默认角色时清空既有默认');

console.log('--- 4 表单布局 + 联动 + 列表筛选 v2.2 ---');
check(/scopeSelectOptions = \(org: string\)/.test(GOV), '两档权限范围下拉单一真源（表单与弹窗共用）');
check((GOV.match(/scopeSelectOptions\(/g) ?? []).length >= 2, '表单与数据权限域弹窗均引用同一数据源');
check(/dataScope: 'custom', isDefault: false/.test(BLOCK), '新建态默认自定义数据权限');
check(/data-testid="role-flags-row"/.test(BLOCK) && BLOCK.indexOf('role-flags-row') < BLOCK.indexOf('role-perm-view'), '权限范围/默认/状态行位于树形列表上方');
check(!/权限范围（红线项将被拒绝）/.test(FORM), '表单内旧「权限范围（红线项将被拒绝）」标签已删除');
check(/data-testid="role-perm-view"/.test(BLOCK) && !/justifyContent: 'flex-end'[\s\S]{0,200}role-perm-view/.test(BLOCK), '视图切换左对齐');
check(/!isAllScope && \(/.test(BLOCK) && /const isAllScope = formDataScope === 'all'/.test(BLOCK), '全部数据权限时隐藏树与视图切换');
check(/v\.dataScope === 'all' \? coreStaffPermPool\(orgForPool\)/.test(BLOCK), '全部数据权限提交该层全量权限');
check(/scopeValue === 'all' \? coreStaffPermPool\(org as OrgType\)/.test(BLOCK), '分配弹窗全部数据权限同口径落全量权限');
check(/name="dataScope" noStyle/.test(BLOCK) && /scopeSelectOptions\(effectiveOrg\)/.test(BLOCK), '表单权限范围下拉按组织层禁用越层档');
check(/aria-label="设为默认角色"/.test(BLOCK) && !/设为组织默认角色/.test(BLOCK), '默认角色文案已更名');
check(/name="status" noStyle[\s\S]{0,400}<Switch size="small" aria-label="状态"/.test(BLOCK), '表单状态为 Switch');
check(/width=\{640\}/.test(BLOCK), '抽屉加宽以容纳同行三组件');
check(/optionType="button" buttonStyle="solid"/.test(BLOCK) && /<Radio.Button value="CONSOLE">管理总台<\/Radio.Button>/.test(BLOCK), '列表顶部组织层三单选');
check(/scope\.orgType === 'ALL' \? 'CONSOLE' : scope\.orgType/.test(BLOCK), '管理总台为默认组织层');
check(/if \(status !== 'ALL'\) qs\.set\('status', status\)/.test(BLOCK), '列表按状态检索走服务端过滤');
check(/仅看启用/.test(BLOCK) && /仅看停用/.test(BLOCK) && /共 \{rows\.length\} 项/.test(BLOCK), '状态下拉与记录总数展示齐全');

console.log('--- 5 编辑态组织层可改 v2.3 ---');
const orgItem = FORM.slice(FORM.indexOf('name="orgType" label="组织层"'));
check(/name="orgType" label="组织层"/.test(orgItem), '表单保留组织层下拉');
check(!/disabled/.test(orgItem.slice(0, orgItem.indexOf('</Form.Item>'))), '编辑态组织层不再禁用');
check(/editing\s*\n?\s*\? \{ \.\.\.v, funcPerms, orgId: editing\.orgId \?\? null \}/.test(BLOCK), '编辑保存显式携带原 orgId 供服务端复核');
const UPD = SVC.slice(SVC.indexOf('async updateTemplate'));
check(/orgType\?: string; orgId\?: string \| null/.test(UPD.slice(0, UPD.indexOf('}) {'))), '服务端 updateTemplate 接收组织层变更');
check(/if \(layerChanged\) \{[\s\S]{0,220}assertOrgManager\(actor, orgType, orgId\)/.test(UPD), '跨层写入对目标层再过写门禁');
check(/validateTemplate\(orgType as OrgType, perms, scope\)/.test(UPD), '权限树按变更后组织层重新过红线闸门');
check(/\{\s*orgType,\s*orgId: orgId \?\? null/.test(UPD), '组织层变更实际落库');
check(/before: \{ name: cur\.name, orgType: cur\.orgType/.test(UPD), '组织层变更写入审计留痕');

console.log('--- 6 三层全部数据权限 v2.5 ---');
check(/const dataScopeAllowed = \(_org: string, v: string\) => v === 'custom' \|\| v === 'all'/.test(GOV), '全部数据权限三层均可选');
check(!/v === 'all' && org === 'CONSOLE'/.test(GOV), '不再限定仅总台可选全部');
check(/export function templateScopeToMemberScope/.test(CORE), 'core 提供模板→成员数据范围单一映射');
check(/org === 'AGENT' \? 'agent' : 'provider'/.test(CORE), 'all 收窄为本层 agent/provider 范围');
check(/dataScope !== 'custom' && dataScope !== 'all' && !validDataScope/.test(SVC), '模板 save 放行三层 all');
check(/dataScope: templateScopeToMemberScope\(orgType, tpl\.dataScope\)/.test(SVC), '批量授予按本层收窄 all');
check(/dataScope = templateScopeToMemberScope\(orgType, tpl\.dataScope\)/.test(STAFF), '默认模板预填按本层收窄 all');

console.log(`\n==== RESULT pass=${pass} fail=${fail} ====`);
process.exitCode = fail ? 1 : 0;
