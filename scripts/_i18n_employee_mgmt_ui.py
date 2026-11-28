# -*- coding: utf-8 -*-
"""员工管理详情页 UI 调整 i18n 补键（三端共用 roles.tsx）
新增键：
  pages.team.employeeList      员工列表（原「员工团队」更名）
  pages.team.permissionScope   权限作用域（原「数据权限」更名）
  pages.team.viewPermTitle     查看成员权限设置
  pages.team.editPermTitle     编辑成员权限设置
  member.grant.switchOn        授权（滑块文案）
  member.grant.switchOff       取消授权（滑块文案）
"""
import json, os

BASE = os.path.join('apps', 'admin', 'src', 'i18n', 'locales')

TEAM = {
    'zh-CN': {'employeeList': '员工列表', 'permissionScope': '权限作用域', 'viewPermTitle': '查看成员权限设置', 'editPermTitle': '编辑成员权限设置'},
    'en':    {'employeeList': 'Employee List', 'permissionScope': 'Permission Scope', 'viewPermTitle': 'View Member Permissions', 'editPermTitle': 'Edit Member Permissions'},
    'kk-CN': {'employeeList': 'Қызметкерлер тізімі', 'permissionScope': 'Рұқсат ауқымы', 'viewPermTitle': 'Қызметкер рұқсаттарын қарау', 'editPermTitle': 'Қызметкер рұқсаттарын өңдеу'},
    'ky-CN': {'employeeList': 'Кызматкерлер тизмеси', 'permissionScope': 'Уруксат чөйрөсү', 'viewPermTitle': 'Кызматкер уруксаттарын көрүү', 'editPermTitle': 'Кызматкер уруксаттарын түзөтүү'},
    'ug':    {'employeeList': 'خىزمەتچىلەر تىزىملىكى', 'permissionScope': 'ئىجازەت دائىرىسى', 'viewPermTitle': 'ئەزا ئىجازىتىنى كۆرۈش', 'editPermTitle': 'ئەزا ئىجازىتىنى تەھرىرلەش'},
    'uz-CN': {'employeeList': 'Xodimlar ro\'yxati', 'permissionScope': 'Ruxsat doirasi', 'viewPermTitle': 'Aʼzo ruxsatlarini ko\'rish', 'editPermTitle': 'Aʼzo ruxsatlarini tahrirlash'},
}

GRANT = {
    'zh-CN': {'switchOn': '授权', 'switchOff': '取消授权'},
    'en':    {'switchOn': 'Authorize', 'switchOff': 'Unauthorize'},
    'kk-CN': {'switchOn': 'Рұқсат беру', 'switchOff': 'Рұқсатты алу'},
    'ky-CN': {'switchOn': 'Уруксат берүү', 'switchOff': 'Уруксатты алуу'},
    'ug':    {'switchOn': 'ئىجازەت بېرىش', 'switchOff': 'ئىجازەتنى بىكار قىلىش'},
    'uz-CN': {'switchOn': 'Ruxsat berish', 'switchOff': 'Ruxsatni olish'},
}

for lang in TEAM:
    p = os.path.join(BASE, lang, 'common.json')
    with open(p, 'r', encoding='utf-8') as f:
        data = json.load(f)
    data.setdefault('pages', {}).setdefault('team', {}).update(TEAM[lang])
    data.setdefault('member', {}).setdefault('grant', {}).update(GRANT[lang])
    with open(p, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write('\n')
    print('OK', lang)
