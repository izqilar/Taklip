/**
 * 员工管理详情页 UI 调整守门（静态源码断言，防回退）
 * 覆盖：
 *  1) 板块顺序：员工列表在上、权限图谱在下；「员工团队」更名「员工列表」
 *  2) 归属部门：回填显示名（value=部门名）+ 真实 id 存隐藏字段；新建/编辑一致
 *  3) 操作列仅 查看/编辑/删除；授权滑块替代 grant/revoke 独立入口
 *  4) 数据权限更名权限作用域；表单标题按查看/编辑态；职责复选框移除；备注与功能权限互换
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const FILE = path.join(ROOT, 'apps/admin/src/pages/roles.tsx');
const I18N = path.join(ROOT, 'apps/admin/src/i18n/locales');
const src = fs.readFileSync(FILE, 'utf8');

let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { pass++; console.log('  PASS', n); } else { fail++; console.log('  FAIL', n); } };

console.log('\n[1] 板块顺序与命名');
const empIdx = src.indexOf("t('pages.team.employeeList'");
const graphIdx = src.indexOf("Panel\n        title={t('pages.permGraph.title'");
ok('员工列表 Panel 使用 employeeList 键', empIdx > 0);
ok('员工列表位于权限图谱之上', empIdx > 0 && graphIdx > 0 && empIdx < graphIdx);
ok('不再使用「员工团队」标题键', !/pages\.team\.employeeTeam/.test(src));

console.log('\n[2] 归属部门回填显示名称');
ok('deptOptions value 用显示名（非 id）', /return \{ value: display, label: display, deptId: d\.id \}/.test(src));
ok('AutoComplete 受控于 deptText（显示名）', /value=\{deptText\}[\s\S]{0,200}options=\{deptOptions\}/.test(src));
ok('onSelect 写入真实 id 到 deptId 字段', /form\.setFieldValue\('deptId', option\?\.deptId/.test(src));
ok('手输未命中清空 deptId', /if \(!hit\) form\.setFieldValue\('deptId', undefined\)/.test(src));
ok('异步加载后按 id 回显显示名', /deptOptions\.find\(\(o\) => o\.deptId === curDeptId\)/.test(src));
ok('deptId 隐藏字段提交', /name="deptId" noStyle><input type="hidden"/.test(src));

console.log('\n[3] 操作列精简 + 统一表单抽屉');
const opStart = src.indexOf("title: t('pages.col.action', '操作')");
const opBlock = opStart >= 0 ? src.slice(opStart, opStart + 1800) : '';
ok('操作列宽收窄', /width: 150/.test(opBlock));
ok('操作列含 查看', /pages\.action\.view/.test(opBlock));
ok('操作列含 编辑', /pages\.action\.edit/.test(opBlock));
ok('操作列含 删除', /pages\.action\.delete/.test(opBlock));
ok('操作列无「分配授权」入口', !/member\.grant\.assign(?!Success|Need)/.test(opBlock) || !/setGrantRec/.test(opBlock));
ok('操作列无「撤销授权」入口', !/member\.grant\.revoke(?!Success|Reason|Required)/.test(opBlock) || !/setRevokeRec/.test(opBlock));
ok('查看打开 view 态表单', /mode="view"/.test(src) && /setViewRec/.test(src));
ok('无独立 grant 抽屉', !/mode="grant"/.test(src));
ok('无 revoke Modal', !/member\.grant\.confirmRevoke/.test(src) && !/doRevokeGrant/.test(src));
ok('授权滑块写入 grant/revoke 端点', /grant\/revoke/.test(src) && /\/grant`, method: 'post'/.test(src));

console.log('\n[4] v3：承担角色多选 / 标题 / 职责移除 / 功能权限移除');
ok('承担角色多选替代权限作用域', /name="templateIds"[\s\S]{0,140}mode="multiple"/.test(src) && !/pages\.team\.permissionScope/.test(src));
ok('查看态标题', /t\('pages\.team\.viewPermTitle', '查看员工权限设置'\)/.test(src));
ok('编辑态标题', /t\('pages\.team\.editPermTitle', '编辑员工'\)/.test(src));
ok('滑块默认开启（authorized 初始 true）', /useState<boolean>\(true\)/.test(src));
ok('滑块关闭显示撤销原因', /!authorized && \(/.test(src) && /reasonPlaceholder/.test(src));
ok('职责复选框已移除', !/<Checkbox\.Group/.test(src) && !/dutyOpts/.test(src));
const drawerSrc = src.slice(src.indexOf('function StaffFormDrawer'), src.indexOf('/* ══════════════════ 主页面'));
const funcIdx = drawerSrc.indexOf("t('pages.team.funcPerms', '功能权限')");
const remarkIdx = drawerSrc.lastIndexOf("t('pages.team.remark', '备注')");
ok('功能权限区块已移除（统一到角色管理）', funcIdx < 0 && remarkIdx > 0);

console.log('\n[5] i18n 6 语键齐全');
for (const lang of ['zh-CN', 'en', 'kk-CN', 'ky-CN', 'ug', 'uz-CN']) {
  const d = JSON.parse(fs.readFileSync(path.join(I18N, lang, 'common.json'), 'utf8'));
  const team = d.pages?.team ?? {};
  const g = d.member?.grant ?? {};
  ok(`${lang} 键齐全`,
    !!team.employeeList && !!team.permissionScope && !!team.viewPermTitle && !!team.editPermTitle && !!g.switchOn && !!g.switchOff);
}

console.log(`\n==== RESULT pass=${pass} fail=${fail} ====`);
if (fail > 0) process.exitCode = 1;
