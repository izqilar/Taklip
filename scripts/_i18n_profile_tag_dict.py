# -*- coding: utf-8 -*-
"""六语插入用户画像标签字典的菜单项 + zh-CN/en 页面文案段。保持 CRLF 与 JSON 合法。"""
import io, json, os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOCALES = ['zh-CN', 'en', 'kk-CN', 'ky-CN', 'ug', 'uz-CN']

MENU_VALUES = {
    'zh-CN': '用户画像标签字典',
    'en': 'Profile Tag Dictionary',
    'kk-CN': 'Пайдаланушы профилінің тегтері',
    'ky-CN': 'Колдонуучу профилинин тегдери',
    'ug': 'ئىشلەتكۈچى ئارخىپى خەتكۈچلىرى',
    'uz-CN': 'Foydalanuvchi profili teglari',
}

PAGE_ZH = {
    'title': '用户画像标签字典',
    'desc': '四视角画像口径的唯一真源。停用不删除，口径变更自动升版并留痕；本页仅维护字典，不采集用户勾选值。',
    'loadFail': '字典加载失败', 'created': '已新增标签', 'updated': '口径已更新并升版',
    'saveFail': '保存失败', 'toggleFail': '状态切换失败', 'statusReason': '总台启停画像标签',
    'versionFail': '版本历史加载失败', 'total': '共', 'items': '条', 'allDims': '全部维度',
    'add': '新增标签', 'level': '层级', 'label': '显示名（中文）', 'code': '稳定标识',
    'source': '来源', 'sensitivity': '敏感度', 'version': '版本', 'status': '状态',
    'actions': '操作', 'edit': '编辑口径', 'history': '版本',
    'disableConfirm': '确认停用？历史勾选仍按原版本解释', 'disable': '停用', 'enable': '启用',
    'noDefinition': '（无口径定义）', 'views': '适用视角', 'remark': '备注',
    'editTitle': '编辑口径', 'addTitle': '新增画像标签',
    'codeRequired': '请输入稳定标识', 'dimension': '所属维度', 'parentCode': '父标签（L3 必填）',
    'i18nLabels': '6 语显示名（全部必填）',
    'definition': '口径定义（适用对象｜判定条件｜排除条件）',
    'positives': '正例（每行一条）', 'negatives': '反例（每行一条）',
    'sourceType': '来源类型', 'sortOrder': '排序权重', 'initialStatus': '初始状态',
    'reason': '变更原因（必填，写入留痕）', 'reasonRequired': '请填写变更原因',
    'reasonCol': '变更原因', 'operator': '操作人', 'time': '时间',
    'latestSnapshot': '最新版本快照', 'snapshot': '快照',
}
PAGE_EN = {
    'title': 'Profile Tag Dictionary',
    'desc': 'Single source of truth for profile dimensions across four views. Disabled tags are kept; definition changes bump version with audit trail.',
    'loadFail': 'Failed to load dictionary', 'created': 'Tag created', 'updated': 'Definition updated and version bumped',
    'saveFail': 'Save failed', 'toggleFail': 'Status change failed', 'statusReason': 'Admin toggled profile tag',
    'versionFail': 'Failed to load version history', 'total': 'Total', 'items': 'items', 'allDims': 'All dimensions',
    'add': 'Add tag', 'level': 'Level', 'label': 'Label (Chinese)', 'code': 'Stable code',
    'source': 'Source', 'sensitivity': 'Sensitivity', 'version': 'Version', 'status': 'Status',
    'actions': 'Actions', 'edit': 'Edit definition', 'history': 'Versions',
    'disableConfirm': 'Disable this tag? Historical selections keep their original version.', 'disable': 'Disable', 'enable': 'Enable',
    'noDefinition': '(no definition)', 'views': 'Views', 'remark': 'Remark',
    'editTitle': 'Edit definition', 'addTitle': 'Add profile tag',
    'codeRequired': 'Enter a stable code', 'dimension': 'Dimension', 'parentCode': 'Parent tag (for L3)',
    'i18nLabels': 'Labels in 6 locales (all required)',
    'definition': 'Definition (applies to | criteria | excludes)',
    'positives': 'Positive examples (one per line)', 'negatives': 'Negative examples (one per line)',
    'sourceType': 'Source type', 'sortOrder': 'Sort order', 'initialStatus': 'Initial status',
    'reason': 'Change reason (required, audited)', 'reasonRequired': 'Enter a change reason',
    'reasonCol': 'Change reason', 'operator': 'Operator', 'time': 'Time',
    'latestSnapshot': 'Latest version snapshot', 'snapshot': 'Snapshot',
}

def insert_menu(path, value):
    with io.open(path, 'r', encoding='utf-8', newline='') as f:
        raw = f.read()
    if '"profile-tags"' in raw:
        return  # 幂等：菜单键已存在
    nl = '\r\n' if '\r\n' in raw else '\n'
    lines = raw.split(nl)
    # 找到 menu.admin 块内 "redline-words" 行，在其后插入
    out, inserted = [], False
    for line in lines:
        out.append(line)
        if not inserted and '"redline-words"' in line and '"profile-tags"' not in line:
            indent = line[:len(line) - len(line.lstrip())]
            out.append(f'{indent}"profile-tags": "{value}",')
            inserted = True
    if not inserted:
        raise RuntimeError(f'menu anchor not found in {path}')
    new = nl.join(out)
    json.loads(new)  # 自检
    with io.open(path, 'w', encoding='utf-8', newline='') as f:
        f.write(new)
    return inserted

def insert_page(path, values):
    """解析 JSON 插入 pages.profileTagDict，整体重写并保持 CRLF。"""
    with io.open(path, 'r', encoding='utf-8', newline='') as f:
        raw = f.read()
    obj = json.loads(raw)
    if 'profileTagDict' in obj.get('pages', {}):
        return  # 幂等
    obj.setdefault('pages', {})['profileTagDict'] = values
    new = json.dumps(obj, ensure_ascii=False, indent=2).replace('\n', '\r\n') + '\r\n'
    json.loads(new)  # 自检
    with io.open(path, 'w', encoding='utf-8', newline='') as f:
        f.write(new)

for loc in LOCALES:
    p = os.path.join(ROOT, 'apps/admin/src/i18n/locales', loc, 'common.json')
    insert_menu(p, MENU_VALUES[loc])
    print(f'menu[{loc}] ok')

insert_page(os.path.join(ROOT, 'apps/admin/src/i18n/locales/zh-CN/common.json'), PAGE_ZH)
insert_page(os.path.join(ROOT, 'apps/admin/src/i18n/locales/en/common.json'), PAGE_EN)
print('page[zh-CN/en] ok')
