# -*- coding: utf-8 -*-
"""员工管理错误提示自然语言化 i18n 补键（三端共用 roles.tsx）
新增键（不暴露字段名 / 枚举键）：
  pages.msg.accountStatusInvalid  账号状态无效，请选择正常、待激活或停用
  pages.msg.grantStatusInvalid    仅正常状态的成员可以授权，请先启用该成员
"""
import json, os

BASE = os.path.join('apps', 'admin', 'src', 'i18n', 'locales')

MSG = {
    'zh-CN': {
        'accountStatusInvalid': '账号状态无效，请选择正常、待激活或停用',
        'grantStatusInvalid': '仅正常状态的成员可以授权，请先启用该成员',
    },
    'en': {
        'accountStatusInvalid': 'Invalid account status. Please select Active, Pending, or Disabled.',
        'grantStatusInvalid': 'Only active members can be authorized. Please activate this member first.',
    },
    'kk-CN': {
        'accountStatusInvalid': 'Тіркелгі күйі жарамсыз. Белсенді, Күтудегі немесе Өшірілгенді таңдаңыз.',
        'grantStatusInvalid': 'Тек белсенді мүшелерге рұқсат берілуі мүмкін. Алдымен осы мүшені іске қосыңыз.',
    },
    'ky-CN': {
        'accountStatusInvalid': 'Каттоо абалы жараксыз. Актив, Күтүүдө же Өчүрүлгөндү тандаңыз.',
        'grantStatusInvalid': 'Фактивтүү мүчөлөргө гана уруксат берилиши мүмки. Адегенде бул мүчөнү иштетиңиз.',
    },
    'ug': {
        'accountStatusInvalid': 'ھېسابات ھالىتى ئىناۋەتسىز. نورمال، ئاكتىپلاشتۇرۇلمىغان ياكى توختىتىلغاننى تاللاڭ.',
        'grantStatusInvalid': 'پەقەت نورمال ئەزاغىلا ئىجازەت بېرىلىدۇ. ئاۋۋال بۇ ئەزاغا ئاكتىپلاشتۇرۇڭ.',
    },
    'uz-CN': {
        'accountStatusInvalid': 'Hisob holati yaroqsiz. Faol, Kutilayotgan yoki O‘chirilganni tanlang.',
        'grantStatusInvalid': 'Faqat faol aʼzolarga ruxsat berilishi mumkin. Avval bu aʼzoni faollashtiring.',
    },
}

for lang in MSG:
    p = os.path.join(BASE, lang, 'common.json')
    with open(p, 'r', encoding='utf-8') as f:
        data = json.load(f)
    data.setdefault('pages', {}).setdefault('msg', {}).update(MSG[lang])
    with open(p, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write('\n')
    print('OK', lang)
