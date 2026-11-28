# -*- coding: utf-8 -*-
"""把 v1/v2 历史守门断言同步到 v3（员工管理表单收敛 + 承担角色多选）。
仅更新「因 v3 需求而失效」的断言；其余断言原样保留。
"""
import io, os

def patch(path, pairs):
    p = os.path.join('scripts', path)
    s = io.open(p, encoding='utf-8').read()
    for old, new in pairs:
        if old not in s:
            raise SystemExit(f'MISS {path}: {old[:80]}')
        s = s.replace(old, new, 1)
    io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
    print('OK', path)

patch('_guard_employee_mgmt_v2.mjs', [
    ("ok(/editPermTitle', '编辑员工权限设置'/.test(roles), '编辑态标题=编辑员工权限设置');",
     "ok(/editPermTitle', '编辑员工'/.test(roles), '编辑态标题=编辑员工');"),
])

patch('_guard_employee_mgmt_ui.mjs', [
    ("console.log('\\n[4] 权限作用域 / 标题 / 职责移除 / 区块互换');\nok('表单数据权限更名权限作用域', /t\\('pages\\.team\\.permissionScope', '权限作用域'\\)/.test(src));",
     "console.log('\\n[4] v3：承担角色多选 / 标题 / 职责移除 / 功能权限移除');\nok('承担角色多选替代权限作用域', /name=\"templateIds\"[\\s\\S]{0,140}mode=\"multiple\"/.test(src) && !/pages\\.team\\.permissionScope/.test(src));"),
    ("ok('编辑态标题', /t\\('pages\\.team\\.editPermTitle', '编辑员工权限设置'\\)/.test(src));",
     "ok('编辑态标题', /t\\('pages\\.team\\.editPermTitle', '编辑员工'\\)/.test(src));"),
    ("ok('功能权限在备注之上（互换完成）', funcIdx > 0 && remarkIdx > funcIdx);",
     "ok('功能权限区块已移除（统一到角色管理）', funcIdx < 0 && remarkIdx > 0);"),
])

patch('_guard_employee_mgmt_fix.mjs', [
    ("console.log('\\n[3] 前端：删除同步 + 授权滑块联动权限树');",
     "console.log('\\n[3] 前端：删除同步 + v3 承担角色多选（权限树已移除）');"),
    ("const treeDisables = (roles.match(/disabled=\\{mode === 'view' \\|\\| !authorized\\}/g) || []).length;\nok('平铺视图与菜单视图权限树均受滑块控制', treeDisables >= 2, `count=${treeDisables}`);\nok('权限树 disabled 注释写明联动语义', /取消授权（authorized=false）→ 整棵树灰化且不可选/.test(roles));",
     "ok('v3 权限树/平铺视图已移除', !/MenuPermTree|PermCheckGroupWrap|flatMode/.test(roles));\nok('承担角色多选保留', /name=\"templateIds\"[\\s\\S]{0,140}mode=\"multiple\"/.test(roles));"),
    ("console.log('\\n[4] 前端：权限作用域与授权滑块同行右对齐（v2：共用样式常量）');\nok('权限作用域区块跨整行 gridColumn 1/-1', /gridColumn: '1 \\/ -1'[\\s\\S]{0,200}pages\\.team\\.permissionScope/.test(roles));\nok('Select 与授权滑块同一 flex 行（space-between）', /justifyContent: 'space-between', alignItems: 'center', gap: 12[\\s\\S]{0,500}member\\.grant\\.switchOff/.test(roles));\nok('权限作用域 Select 带 allowClear', /name=\"dataScope\"[\\s\\S]{0,120}<Select allowClear/.test(roles));\nok('授权/视图两滑块共用 SWITCH_ROW_STYLE', (roles.match(/style=\\{SWITCH_ROW_STYLE\\}|style=\\{\\{ \\.\\.\\.SWITCH_ROW_STYLE/g) || []).length >= 2);\nok('两滑块尾文案共用 SWITCH_TAIL_STYLE（minWidth:48 单一真源）', /SWITCH_TAIL_STYLE = \\{ minWidth: 48 \\}/.test(roles) && (roles.match(/\\.\\.\\.SWITCH_TAIL_STYLE/g) || []).length >= 2);",
     "console.log('\\n[4] 前端：v3 授权滑块独立右对齐（权限作用域已移除）');\nok('权限作用域下拉已移除', !/name=\"dataScope\"/.test(roles) && !/pages\\.team\\.permissionScope/.test(roles));\nok('授权滑块独立一行且右对齐', /justifyContent: 'flex-end'[\\s\\S]{0,180}member\\.grant\\.switchOff/.test(roles));\nok('授权滑块使用共用行样式', (roles.match(/style=\\{SWITCH_ROW_STYLE\\}|style=\\{\\{ \\.\\.\\.SWITCH_ROW_STYLE/g) || []).length >= 1);\nok('尾文案共用 SWITCH_TAIL_STYLE（minWidth:48 单一真源）', /SWITCH_TAIL_STYLE = \\{ minWidth: 48 \\}/.test(roles) && (roles.match(/\\.\\.\\.SWITCH_TAIL_STYLE/g) || []).length >= 1);"),
])

patch('_guard_staff_form_clear.mjs', [
    ("ok('新建 init 不含 accountStatus 预填', /const init: any = \\{\\s*duties: \\[\\],\\s*funcPerms: Array\\.from/.test(src));",
     "ok('新建 init 不含 accountStatus 预填', /const init: any = \\{\\s*duties: \\[\\],\\s*templateIds: \\[\\]/.test(src));"),
    ("ok('新建 init 区块不含 dataScope 预填（选岗位联动逻辑保留）', !/dataScope:/.test(newInitBlock) && /dataScope: meta\\?\\.dataScope \\?\\? 'self'/.test(src));",
     "ok('新建 init 区块不含 dataScope 预填（v3 权限源=角色模板）', !/dataScope:/.test(newInitBlock) && /deriveFromTemplates/.test(src));"),
    ("ok('承担角色新建默认空（templateId 无预填）', !/templateId: record/.test(src) === false || /templateId: record\\.templateId \\?\\? undefined/.test(src));",
     "ok('承担角色新建默认空（templateIds: []）', /templateIds: \\[\\]/.test(newInitBlock));"),
    ("ok('编辑态回显 dataScope/staffRole', /dataScope: record\\.dataScope \\|\\| 'self'/.test(src) && /staffRole: record\\.staffRole \\?\\? record\\.teamRole/.test(src));",
     "ok('编辑态回显 staffRole / templateIds', /staffRole: record\\.staffRole \\?\\? record\\.teamRole/.test(src) && /templateIds: initTplIds/.test(src));"),
    ("ok('注释说明：默认值仅针对新建、编辑回显不变', /编辑\\/查看态仍回显 record 真实值/.test(src));",
     "ok('注释说明：默认值仅针对新建、编辑回显不变', /权限唯一来源=承担角色/.test(src));"),
    ("ok('表单内 allowClear 控件数 ≥ 12（Input×3/手机/邮箱/AutoComplete/6×Select/2×TextArea）', allowCount >= 12, `count=${allowCount}`);",
     "ok('表单内 allowClear 控件数 ≥ 11（v3 移除权限作用域 Select）', allowCount >= 11, `count=${allowCount}`);"),
    ("ok('权限作用域 Select allowClear', /name=\"dataScope\"[\\s\\S]{0,120}<Select allowClear/.test(src));",
     "ok('v3 权限作用域 Select 已移除', !/name=\"dataScope\"/.test(src));"),
    ("ok('权限作用域区块跨整行', /gridColumn: '1 \\/ -1'[\\s\\S]{0,200}pages\\.team\\.permissionScope/.test(src));",
     "ok('承担角色区块跨整行', /gridColumn: '1 \\/ -1'[\\s\\S]{0,200}pages\\.team\\.assignedRole/.test(src));"),
    ("ok('Select 与授权滑块同一 flex 行', /justifyContent: 'space-between', alignItems: 'center', gap: 12[\\s\\S]{0,500}member\\.grant\\.switchOff/.test(src));",
     "ok('授权滑块独占 flex 行', /justifyContent: 'flex-end', alignItems: 'center', gap: 12[\\s\\S]{0,300}member\\.grant\\.switchOff/.test(src));"),
    ("ok('菜单视图滑块使用共用行样式（展开+color）', /style=\\{\\{ \\.\\.\\.SWITCH_ROW_STYLE, color: T\\.ink3 \\}\\}/.test(src) && rowUses >= 4, `rowUses=${rowUses}`);",
     "ok('v3 菜单视图滑块已移除（仅授权滑块）', rowUses >= 1 && !/pages\\.permTree\\.treeView/.test(src), `rowUses=${rowUses}`);"),
    ("ok('两个尾文案均用共用尾样式', tailUses >= 2, `tailUses=${tailUses}`);",
     "ok('授权滑块尾文案用共用尾样式', tailUses >= 1, `tailUses=${tailUses}`);"),
    ("ok('授权滑块不再独立 justifyContent:flex-end 行', !/justifyContent: 'flex-end'[\\s\\S]{0,160}member\\.grant\\.switchOff/.test(src));",
     "ok('v3 授权滑块独立 flex-end 行', /justifyContent: 'flex-end'[\\s\\S]{0,160}member\\.grant\\.switchOff/.test(src));"),
    ("ok('滑块禁用/联动权限树逻辑未破坏', (src.match(/disabled=\\{mode === 'view' \\|\\| !authorized\\}/g) || []).length >= 2);",
     "ok('v3 承担角色/授权滑块 view 态禁用', /mode === 'view'[\\s\\S]{0,1200}disabled/.test(src));"),
])

patch('_guard_rbac_naming.mjs', [
    ("check(ROLES.includes('name=\"templateId\"'), '承担角色字段 templateId');",
     "check(ROLES.includes('name=\"templateIds\"'), '承担角色字段 templateIds（v3 多选）');"),
])
