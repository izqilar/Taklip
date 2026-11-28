# -*- coding: utf-8 -*-
"""部门管理模块 i18n 补键（标准化开发文档 v1.1 · P2）"""
import json, os

BASE = os.path.join('apps', 'admin', 'src', 'i18n', 'locales')
DEPT = {
    'zh-CN': {'rootName': '请柬云', 'parent': '上级部门', 'name': '部门名称', 'orderNum': '显示排序',
              'leader': '负责人', 'phone': '联系电话', 'email': '部门邮箱', 'status': '状态', 'remark': '备注',
              'hintScopeAll': '候选覆盖平台/代理商/服务商三端员工（随组织层切换），也可直接输入新姓名',
              'hintScopeOrg': '候选仅限本组织员工，也可直接输入新姓名',
              'hintDrag': '拖拽部门行可调整同级显示顺序（跨层级请用「编辑 → 上级部门」）；排序即时保存。'},
    'en':    {'rootName': 'TAKLIP', 'parent': 'Parent Department', 'name': 'Department Name', 'orderNum': 'Display Order',
              'leader': 'Leader', 'phone': 'Phone', 'email': 'Email', 'status': 'Status', 'remark': 'Remark',
              'hintScopeAll': 'Candidates cover all staff across platform/agent/provider (follows org layer); you can also type a new name',
              'hintScopeOrg': 'Candidates are limited to this organization; you can also type a new name',
              'hintDrag': 'Drag a row to reorder siblings (for cross-level moves use Edit > Parent Department); changes save instantly.'},
    'kk-CN': {'rootName': 'TAKLIP', 'parent': 'Жоғары бөлім', 'name': 'Бөлім атауы', 'orderNum': 'Реттік нөмірі',
              'leader': 'Жауапты', 'phone': 'Телефон', 'email': 'Электрондық пошта', 'status': 'Күй', 'remark': 'Ескерту',
              'hintScopeAll': 'Үміткерлер платформа/агент/провайдердің барлық қызметкерлерін қамтиды; жаңа есімді енгізуге болады',
              'hintScopeOrg': 'Үміткерлер тек осы ұйыммен шектелген; жаңа есімді енгізуге болады',
              'hintDrag': 'Бір деңгейдегі бөлімдерді сүйреп реттеуге болады.'},
    'ky-CN': {'rootName': 'TAKLIP', 'parent': 'Жогорку бөлүм', 'name': 'Бөлүм аталышы', 'orderNum': 'Тартип номери',
              'leader': 'Жооптуу', 'phone': 'Телефон', 'email': 'Электрондук почта', 'status': 'Абал', 'remark': 'Эскертүү',
              'hintScopeAll': 'Талапкерлер платформа/агент/провайдердин бардык кызматкерлерин камтыйт; жаңа ысымды киргизсе болот',
              'hintScopeOrg': 'Талапкерлер ушул уюм менен гана чектелген; жаңа ысымды киргизсе болот',
              'hintDrag': 'Бир деңгээлдеги бөлүмдөрдү сүйрөп иреттесе болот.'},
    'ug':    {'rootName': 'TAKLIP', 'parent': 'يۇقىرى بۆلۈم', 'name': 'بۆلۈم نامى', 'orderNum': 'تەرتىپ نومۇرى',
              'leader': 'مەسئۇل', 'phone': 'تېلېفون', 'email': 'ئېلخەت', 'status': 'ھالەت', 'remark': 'ئىزاھات',
              'hintScopeAll': 'نامزاتلار سۇپا/ۋاكالەتچى/مۇلازىمەتچىنىڭ بارلىق خىزمەتچىلىرىنى ئۆز ئىچىگە ئالىدۇ؛ يېڭى ئىسىم يازسىڭىز بولىدۇ',
              'hintScopeOrg': 'نامزاتلار پەقەت بۇ تەشكىلات بىلەن چەكلەنگەن؛ يېڭى ئىسىم يازسىڭىز بولىدۇ',
              'hintDrag': 'ئوخشاش دەرىجىدىكى بۆلۈملەرنى سۆرەپ تەرتىپلەڭ.'},
    'uz-CN': {'rootName': 'TAKLIP', 'parent': 'Yuqori bo\'lim', 'name': 'Bo\'lim nomi', 'orderNum': 'Tartib raqami',
              'leader': 'Mas\'ul', 'phone': 'Telefon', 'email': 'Elektron pochta', 'status': 'Holat', 'remark': 'Izoh',
              'hintScopeAll': 'Nomzodlar platforma/agent/providerning barcha xodimlarini qamrab oladi; yangi ism kiritishingiz mumkin',
              'hintScopeOrg': 'Nomzodlar faqat ushbu tashkilot bilan cheklangan; yangi ism kiritishingiz mumkin',
              'hintDrag': 'Bir darajadagi bo\'limlarni sudrab tartiblang.'},
}

for lang, dept in DEPT.items():
    p = os.path.join(BASE, lang, 'common.json')
    with open(p, 'r', encoding='utf-8') as f:
        data = json.load(f)
    pages = data.setdefault('pages', {})
    pages['dept'] = dept
    with open(p, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write('\n')
    print('OK', lang)
