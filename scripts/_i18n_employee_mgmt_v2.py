# -*- coding: utf-8 -*-
"""员工管理 v2 i18n：
  - pages.team.viewPermTitle   查看员工权限设置（原「成员」）
  - pages.team.editPermTitle   编辑员工权限设置（原「成员」）
  - pages.team.colStaffStatus  员工状态（列表列，独立于全局 pages.col.status）
"""
import json, os

BASE = os.path.join('apps', 'admin', 'src', 'i18n', 'locales')

TEAM = {
    'zh-CN': {'viewPermTitle': '查看员工权限设置', 'editPermTitle': '编辑员工权限设置', 'colStaffStatus': '员工状态'},
    'en':    {'viewPermTitle': 'View Employee Permissions', 'editPermTitle': 'Edit Employee Permissions', 'colStaffStatus': 'Employee Status'},
    'kk-CN': {'viewPermTitle': 'Қызметкер рұқсаттарын қарау', 'editPermTitle': 'Қызметкер рұқсаттарын өңдеу', 'colStaffStatus': 'Қызметкер күйі'},
    'ky-CN': {'viewPermTitle': 'Кызматкер уруксаттарын көрүү', 'editPermTitle': 'Кызматкер уруксаттарын түзөтүү', 'colStaffStatus': 'Кызматкер абалы'},
    'ug':    {'viewPermTitle': 'خىزمەتچى ئىجازىتىنى كۆرۈش', 'editPermTitle': 'خىزمەتچى ئىجازىتىنى تەھرىرلەش', 'colStaffStatus': 'خىزمەتچى ھالىتى'},
    'uz-CN': {'viewPermTitle': 'Xodim ruxsatlarini ko\'rish', 'editPermTitle': 'Xodim ruxsatlarini tahrirlash', 'colStaffStatus': 'Xodim holati'},
}

for lang, patch in TEAM.items():
    p = os.path.join(BASE, lang, 'common.json')
    with open(p, 'r', encoding='utf-8') as f:
        data = json.load(f)
    data.setdefault('pages', {}).setdefault('team', {}).update(patch)
    with open(p, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write('\n')
    print('OK', lang)
