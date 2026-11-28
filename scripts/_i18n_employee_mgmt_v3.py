# -*- coding: utf-8 -*-
"""员工管理 v3 i18n：
  - 新建成员 → 新建员工（按钮/抽屉标题）
  - 编辑员工权限设置 → 编辑员工
  - 成员编号 → 员工编号；团队角色 → 聘用岗位
  - 承担角色多选提示 / 删除确认（含姓名插值）/ 未选角色提示
  - 权限图谱提示：权限配置统一在角色管理
"""
import json, os

BASE = os.path.join('apps', 'admin', 'src', 'i18n', 'locales')

TEAM = {
    'zh-CN': {
        'create': '＋ 新建员工', 'createMember': '新建员工', 'editPermTitle': '编辑员工',
        'colMemberNo': '员工编号', 'role': '聘用岗位',
        'roleTemplatePlaceholder': '选择角色（可多选）',
        'confirmRemove': '确认移除该员工{{name}}吗？', 'needRole': '请至少选择一个承担角色',
    },
    'en': {
        'create': '＋ New Employee', 'createMember': 'New Employee', 'editPermTitle': 'Edit Employee',
        'colMemberNo': 'Employee No.', 'role': 'Hired Post',
        'roleTemplatePlaceholder': 'Select roles (multiple)',
        'confirmRemove': 'Confirm removing employee {{name}}?', 'needRole': 'Please select at least one role',
    },
    'kk-CN': {
        'create': '＋ Жаңа қызметкер', 'createMember': 'Жаңа қызметкер', 'editPermTitle': 'Қызметкерді өңдеу',
        'colMemberNo': 'Қызметкер нөмірі', 'role': 'Атқаратын қызметі',
        'roleTemplatePlaceholder': 'Рөлдерді таңдаңыз (бірнеше)',
        'confirmRemove': '{{name}} қызметкерін жоюды растайсыз ба?', 'needRole': 'Кем дегенде бір рөл таңдаңыз',
    },
    'ky-CN': {
        'create': '＋ Жаңы кызматкер', 'createMember': 'Жаңы кызматкер', 'editPermTitle': 'Кызматкерди түзөтүү',
        'colMemberNo': 'Кызматкер номери', 'role': 'Кызмат орду',
        'roleTemplatePlaceholder': 'Ролдорду тандаңыз (көптүк)',
        'confirmRemove': '{{name}} кызматкерин алып салууну ырастайсызбы?', 'needRole': 'Жок дегенде бир рол тандаңыз',
    },
    'ug': {
        'create': '＋ يېڭى خىزمەتچى', 'createMember': 'يېڭى خىزمەتچى', 'editPermTitle': 'خىزمەتچىنى تەھرىرلەش',
        'colMemberNo': 'خىزمەتچى نومۇرى', 'role': 'خىزمەت ئورنى',
        'roleTemplatePlaceholder': 'رول تاللاڭ (كۆپ تاللاش)',
        'confirmRemove': '{{name}} خىزمەتچىنى ئۆچۈرۈشنى جەزملەشتۈرەمسىز؟', 'needRole': 'ھېچبولمىغاندا بىر رول تاللاڭ',
    },
    'uz-CN': {
        'create': '＋ Yangi xodim', 'createMember': 'Yangi xodim', 'editPermTitle': 'Xodimni tahrirlash',
        'colMemberNo': 'Xodim raqami', 'role': 'Lavozim',
        'roleTemplatePlaceholder': "Rollarni tanlang (ko'p tanlash)",
        'confirmRemove': "{{name}} xodimni o'chirishni tasdiqlaysizmi?", 'needRole': 'Kamida bitta rol tanlang',
    },
}

PERM_GRAPH_HINT = {
    'zh-CN': '权限点供参考，配置请在角色管理完成',
    'en': 'Permission points are for reference; configure them in Role Management',
    'kk-CN': 'Рұқсаттар тек анықтама үшін; Рөлдерді басқару бөлімінде реттеңіз',
    'ky-CN': 'Уруксаттар маалымат үчүн; Ролдорду башкаруу бөлүмүндө орнотуңуз',
    'ug': 'ئىجازەتلەر پەقەت پايدىلىنىش ئۈچۈن؛ رول باشقۇرۇشتا تەڭشەڭ',
    'uz-CN': "Ruxsatlar faqat ma'lumot uchun; Rollarni boshqarish bo'limida sozlang",
}

for lang, patch in TEAM.items():
    p = os.path.join(BASE, lang, 'common.json')
    with open(p, 'r', encoding='utf-8') as f:
        data = json.load(f)
    data.setdefault('pages', {}).setdefault('team', {}).update(patch)
    pg = data['pages'].get('permGraph')
    if isinstance(pg, dict):
        pg['hint'] = PERM_GRAPH_HINT[lang]
    with open(p, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write('\n')
    print('OK', lang)
