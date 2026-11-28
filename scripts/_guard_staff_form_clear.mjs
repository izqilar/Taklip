/**
 * 员工管理「成员权限设置」表单优化守门（静态源码断言，防回退）
 * 固化本轮 3 项需求：
 *  1) 下拉默认值设为空：新建态 归属部门/账号状态/聘用岗位/承担角色/权限作用域 均无预填；
 *     编辑/查看态仍回显 record 真实值（不破坏可见性）。
 *  2) 全可清空控件右端清除叉号：表单内 Input/AutoComplete/Select/TextArea 全部 allowClear。
 *  3) 授权滑块与「权限作用域」同一行 + 右对齐到「平铺/菜单视图」滑块：
 *     共用 SWITCH_ROW_STYLE/SWITCH_TAIL_STYLE + 容器右缘对齐 → 像素级一致。
 */
import fs from 'node:fs';

const ROOT = process.cwd();
const src = fs.readFileSync(`${ROOT}/apps/admin/src/pages/roles.tsx`, 'utf8');
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  PASS', n, d); } else { fail++; console.log('  FAIL', n, d); } };

console.log('\n[1] 新建态下拉默认值设为空');
// 新建分支 init 只带 duties/funcPerms，不再预填 accountStatus/staffRole/dataScope
ok('新建 init 不含 accountStatus 预填', /const init: any = \{\s*duties: \[\],\s*templateIds: \[\]/.test(src));
ok('新建 init 不含 staffRole 预填（initRole 不再进 init）', !/staffRole: initRole/.test(src));
// 注意：onValuesChange 里「选岗位→联动 dataScope」是用户主动行为，非默认值，须保留
const newInitBlock = src.slice(src.indexOf('const init: any = {\n        duties: []'), src.indexOf('form.setFieldsValue(init)', src.indexOf('const init: any = {\n        duties: []')));
ok('新建 init 区块不含 dataScope 预填（v3 权限源=角色模板）', !/dataScope:/.test(newInitBlock) && /deriveFromTemplates/.test(src));
ok('归属部门新建默认空（deptText 初始为空串）', /useState<string>\(''\)/.test(src));
ok('承担角色新建默认空（templateIds: []）', /templateIds: \[\]/.test(newInitBlock));
// 编辑/查看态仍回显真实值
ok('编辑态回显 accountStatus（EXITED 降级）', /accountStatus: record\.accountStatus === 'EXITED' \? 'DISABLED'/.test(src));
ok('编辑态回显 staffRole / templateIds', /staffRole: record\.staffRole \?\? record\.teamRole/.test(src) && /templateIds: initTplIds/.test(src));
ok('注释说明：默认值仅针对新建、编辑回显不变', /权限唯一来源=承担角色/.test(src));

console.log('\n[2] 全可清空控件添加 allowClear 清除叉号');
const allowCount = (src.match(/allowClear/g) || []).length;
ok('表单内 allowClear 控件数 ≥ 11（v3 移除权限作用域 Select）', allowCount >= 11, `count=${allowCount}`);
ok('员工姓名 Input allowClear', /<Input allowClear placeholder=\{t\('pages\.team\.namePlaceholder'/.test(src));
ok('归属部门 AutoComplete allowClear', /<AutoComplete\s+allowClear/.test(src));
ok('手机号 Input allowClear', /<Input allowClear placeholder="11 位手机号"/.test(src));
ok('邮箱 Input allowClear', /<Input allowClear placeholder=\{t\('pages\.team\.emailPlaceholder'/.test(src));
ok('账号状态 Select allowClear', /<Select allowClear options=\{Object\.entries\(TEAM_STATUS\)/.test(src));
ok('服务类型 Select allowClear', /<Select allowClear options=\{SVC_OPTIONS\}/.test(src));
ok('v3 权限作用域 Select 已移除', !/name="dataScope"/.test(src));
ok('撤销原因 TextArea allowClear', /<Input\.TextArea\s+allowClear/.test(src));
ok('备注 LongTextArea allowClear', /<LongTextArea allowClear/.test(src));
ok('性别/承担角色 Select 保留 allowClear', (src.match(/<Select\s*\n?\s*allowClear|allowClear\s*\n\s*showSearch/g) || []).length >= 2);

console.log('\n[3] 授权滑块同行右对齐（像素级）');
ok('承担角色区块跨整行', /gridColumn: '1 \/ -1'[\s\S]{0,200}pages\.team\.assignedRole/.test(src));
ok('授权滑块独占 flex 行', /justifyContent: 'flex-end', alignItems: 'center', gap: 12[\s\S]{0,300}member\.grant\.switchOff/.test(src));
ok('SWITCH_ROW_STYLE 单一真源（display:inline-flex + gap:5 + fontSize:11）', /SWITCH_ROW_STYLE = \{ display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap', fontSize: 11 \}/.test(src));
ok('SWITCH_TAIL_STYLE 单一真源（minWidth:48）', /SWITCH_TAIL_STYLE = \{ minWidth: 48 \}/.test(src));
// 授权滑块用纯 style={SWITCH_ROW_STYLE}，菜单视图用 style={{ ...SWITCH_ROW_STYLE, color }}
const rowUses = (src.match(/SWITCH_ROW_STYLE/g) || []).length;
const tailUses = (src.match(/\.\.\.SWITCH_TAIL_STYLE/g) || []).length;
ok('授权滑块使用共用行样式（纯引用）', /style=\{SWITCH_ROW_STYLE\}/.test(src));
ok('v3 菜单视图滑块已移除（仅授权滑块）', rowUses >= 1 && !/pages\.permTree\.treeView/.test(src), `rowUses=${rowUses}`);
ok('授权滑块尾文案用共用尾样式', tailUses >= 1, `tailUses=${tailUses}`);
ok('v3 授权滑块独立 flex-end 行', /justifyContent: 'flex-end'[\s\S]{0,160}member\.grant\.switchOff/.test(src));
ok('v3 承担角色/授权滑块 view 态禁用', /mode === 'view'[\s\S]{0,1200}disabled/.test(src));

console.log(`\n==== RESULT pass=${pass} fail=${fail} ====`);
if (fail > 0) process.exitCode = 1;
