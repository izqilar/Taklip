#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
flow.* 文案同步 / 校验（六语种 × admin|web）。

用法：
  python scripts/_i18n_flow_sync.py --write   # 写入 12 份 common.json 的 flow 块（保持 CRLF 与 2 空格缩进）
  python scripts/_i18n_flow_sync.py --check   # 只校验：缺键 / 空值 / 值仍是键名（占位符残留）零容忍

设计要点：
  - flow 块是唯一权威（状态与动作枚举取自 @h5design/flow-core 的 FLOW_STATUSES / FLOW_ACTIONS / FLOW_KINDS），
    脚本两端共用同一份词典，杜绝 admin 与 web 文案漂移；
  - 只做「块级替换」，其余字节不动（locale 为 CRLF，整文件重写会造成 diff 暴涨 → 项目铁律）；
  - 值不得为 null/空串/键名本身，否则 --check 失败。
"""
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

LANGS = ['zh-CN', 'en', 'kk-CN', 'ky-CN', 'ug', 'uz-CN']
APPS = ['admin', 'web']

# 枚举真相（与 packages/flow-core/src/types.ts 保持一致）
STATUSES = ['DRAFT', 'PENDING', 'IN_REVIEW', 'SUPPLEMENT_REQUIRED', 'SUPPLEMENTING', 'APPROVED',
            'REJECTED', 'SIGNING', 'SIGNED', 'COMPLETED', 'WITHDRAWN', 'VOIDED', 'CLOSED']
ACTIONS = ['CREATE', 'EDIT', 'SUBMIT', 'REASSIGN', 'CLAIM', 'REQUEST_SUPPLEMENT', 'SUBMIT_SUPPLEMENT',
           'RESUME_REVIEW', 'APPROVE', 'REJECT', 'WITHDRAW', 'START_SIGNING', 'SIGN', 'DECLINE_SIGN',
           'COMPLETE', 'EXPIRE', 'VOID', 'CLOSE', 'REOPEN']
KINDS = ['TEMPLATE_APPROVAL', 'BUSINESS_DEVELOPMENT', 'ROLE_UPGRADE', 'CONTRACT_SIGNING',
         'AGREEMENT_SUPPLEMENT', 'QUALIFICATION_UPLOAD', 'TEAM_JOIN', 'WITHDRAWAL_REVIEW']
TODOS = ['TODO_REVIEW', 'TODO_SUPPLEMENT', 'TODO_NEXT', 'TODO_SIGN', 'TODO_COMPLETE']
ROLES = ['ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER']
# 镜像单标题模板允许的参数名（真相源：packages/flow-core/src/title.ts 的 FLOW_TITLE_PARAM_NAMES）
TITLE_PARAM_NAMES = ['amount', 'who', 'code']


def build(meta, status, action, kind, todo, role, detail):
    return {
        'adminTitle': meta[0],
        'adminSub': meta[1],
        'goCenter': meta[2],
        'viewInitiated': meta[3],
        'viewHandled': meta[4],
        'viewWatch': meta[5],
        'listTitle': meta[6],
        'detailTitle': meta[7],
        'emptyDetail': meta[8],
        'emptyList': meta[9],
        'loadFailed': meta[10],
        'actionOk': meta[11],
        'actionFailed': meta[12],
        'reasonPlaceholder': meta[13],
        'reasonRequired': meta[14],
        'confirm': meta[15],
        'cancel': meta[16],
        'userTitle': meta[17],
        'userSub': meta[18],
        'empty': meta[19],
        'filterKind': meta[20],
        'filterClear': meta[21],
        'detail': detail,
        'attachment': meta[22],
        'status': dict(zip(STATUSES, status)),
        'action': dict(zip(ACTIONS, action)),
        'kind': dict(zip(KINDS, kind)),
        'todoItem': dict(zip(TODOS, todo)),
        'role': dict(zip(ROLES, role)),
    }


ZH = build(
    ['流转中心', '多层角色交互流转 · 编排留痕与统一入口', '去流转中心', '我发起的', '待我处理', '我参与',
     '工单列表', '工单详情', '左侧选择工单查看详情', '暂无工单', '工单加载失败', '操作成功', '操作失败',
     '请填写原因（将写入流转留痕）', '该动作必须填写原因', '确认', '取消',
     '流转中心', '交互流转 · 进度与留痕', '暂无工单', '类型筛选', '清除筛选', '附件'],
    ['草稿', '待受理', '处理中', '待补充', '补充中', '已通过', '已驳回', '签署中', '已签署', '已完成',
     '已撤回', '已作废', '已关闭'],
    ['建单', '编辑', '提交', '转派', '认领', '要求补充', '提交补充', '收讫复审', '审核通过', '驳回',
     '撤回', '发起签署', '签署', '拒签', '闭环完成', '到期处理', '作废', '关闭', '重开'],
    ['模板审批', '招商拓展', '角色升级', '合同签约', '协议补充', '资质上传', '团队加入', '提现审核'],
    ['待审核', '待补充', '待后续', '待签署', '待闭环'],
    ['管理总台', '代理商', '服务商', '用户'],
    {'code': '单号', 'kind': '类型', 'initiator': '发起', 'handler': '受理', 'timeline': '流转记录',
     'todoPrefix': '待办：'},
)

EN = build(
    ['Workflow Center', 'Multi-role workflow · orchestration trace and unified entry', 'Go to workflow center',
     'Created by me', 'Assigned to me', 'Involved', 'Ticket list', 'Ticket detail',
     'Select a ticket on the left to view details', 'No tickets', 'Failed to load tickets',
     'Action completed', 'Action failed', 'Please enter a reason (recorded in the workflow log)',
     'A reason is required for this action', 'Confirm', 'Cancel', 'Workflow Center',
     'Workflow · progress and trace', 'No tickets', 'Type filter', 'Clear filter', 'Attachment'],
    ['Draft', 'Pending', 'In review', 'Supplement required', 'Supplementing', 'Approved', 'Rejected',
     'Signing', 'Signed', 'Completed', 'Withdrawn', 'Voided', 'Closed'],
    ['Create', 'Edit', 'Submit', 'Reassign', 'Claim', 'Request supplement', 'Submit supplement',
     'Resume review', 'Approve', 'Reject', 'Withdraw', 'Start signing', 'Sign', 'Decline to sign',
     'Complete', 'Expire', 'Void', 'Close', 'Reopen'],
    ['Template review', 'Business development', 'Role upgrade', 'Contract signing', 'Agreement supplement',
     'Qualification upload', 'Team join', 'Withdrawal review'],
    ['Review', 'Supplement', 'Follow-up', 'Signing', 'Complete'],
    ['Platform admin', 'Agent', 'Service provider', 'User'],
    {'code': 'No.', 'kind': 'Type', 'initiator': 'From', 'handler': 'Handled by',
     'timeline': 'Transition history', 'todoPrefix': 'To-do: '},
)

KK = build(
    ['Ағын орталығы', 'Көп рөлді өзара әрекеттесу ағыны · басқару іздері мен бірыңғай кіру нүктесі',
     'Ағын орталығына өту', 'Мен бастағандар', 'Менің өңдеуімді күтуде', 'Мен қатысқандар',
     'Билеттер тізімі', 'Билет мәліметтері', 'Мәліметтерді көру үшін сол жақтан билет таңдаңыз',
     'Әзірге билет жоқ', 'Билеттерді жүктеу сәтсіз аяқталды', 'Әрекет орындалды',
     'Әрекет сәтсіз аяқталды', 'Себебін жазыңыз (ағын журналына жазылады)',
     'Бұл әрекет үшін себеп міндетті', 'Растау', 'Болдырмау', 'Ағын орталығы',
     'Өзара әрекеттесу ағыны · барысы мен іздері', 'Әзірге билет жоқ', 'Түрі бойынша сүзгі',
     'Сүзгіні тазалау', 'Тіркеме'],
    ['Жоба', 'Қабылдауды күтуде', 'Өңделуде', 'Толықтыру қажет', 'Толықтырылуда', 'Мақұлданды',
     'Қабылданбады', 'Қол қою үстінде', 'Қол қойылды', 'Аяқталды', 'Кері шақырылды',
     'Күшін жойды', 'Жабылды'],
    ['Билет құру', 'Өңдеу', 'Ұсыну', 'Қайта тағайындау', 'Өзіне алу', 'Толықтыруды талап ету',
     'Толықтыруды ұсыну', 'Қайта қарау', 'Мақұлдау', 'Қабылдамау', 'Кері шақыру',
     'Қол қоюды бастау', 'Қол қою', 'Қол қоюдан бас тарту', 'Аяқтау', 'Мерзімі біту',
     'Күшін жою', 'Жабу', 'Қайта ашу'],
    ['Үлгіні тексеру', 'Инвестор тарту', 'Рөлді жоғарылату', 'Келісімшартқа қол қою',
     'Келісімді толықтыру', 'Біліктілік жүктеу', 'Топқа қосылу', 'Ақша алуды тексеру'],
    ['Тексеруді күтуде', 'Толықтыруды күтуде', 'Келесі қадамды күтуде', 'Қол қоюды күтуде',
     'Аяқталуды күтуде'],
    ['Басқару пульті', 'Агент', 'Қызмет көрсетуші', 'Пайдаланушы'],
    {'code': 'Нөмірі', 'kind': 'Түрі', 'initiator': 'Бастаған', 'handler': 'Қабылдаған',
     'timeline': 'Ағын журналы', 'todoPrefix': 'Күтуде: '},
)

KY = build(
    ['Агым борбору', 'Көп ролдуу өз ара аракеттешүү агымы · башкаруу изи жана бирдиктүү кирүү',
     'Агым борборуна өтүү', 'Мен баштагандар', 'Менин иштетүүмдү күтүүдө', 'Мен катышкандар',
     'Билеттер тизмеси', 'Билет маалыматы', 'Маалыматты көрүү үчүн сол жактан билет тандаңыз',
     'Азырынча билет жок', 'Билеттерди жүктөө ишке ашкан жок', 'Аракет аткарылды',
     'Аракет ишке ашкан жок', 'Себебин жазыңыз (агым журналына жазылат)',
     'Бул аракет үчүн себеп милдеттүү', 'Ырастоо', 'Жокко чыгаруу', 'Агым борбору',
     'Өз ара аракеттешүү агымы · жүрүшү жана изи', 'Азырынча билет жок', 'Түрү боюнча чыпка',
     'Чыпканы тазалоо', 'Тиркеме'],
    ['Долбоор', 'Кабыл алууну күтүүдө', 'Иштетилүүдө', 'Толуктоо талап кылынат', 'Толукталууда',
     'Жактырылды', 'Четке кагылды', 'Кол коюуда', 'Кол коюлду', 'Аякталды', 'Кайтарылып алынды',
     'Күчү жойулду', 'Жабылды'],
    ['Билет түзүү', 'Оңдоо', 'Сунуштоо', 'Кайра дайындоо', 'Өзүнө алуу', 'Толуктоону талап кылуу',
     'Толуктоону сунуштоо', 'Кайра кароо', 'Жактыруу', 'Четке кагуу', 'Кайтарып алуу',
     'Кол коюуну баштоо', 'Кол коюу', 'Кол коюудан баш тартуу', 'Аяктоо', 'Мөөнөтү бүтүү',
     'Күчүн жоюу', 'Жабуу', 'Кайра ачуу'],
    ['Үлгүнү текшерүү', 'Инвестор тартуу', 'Ролду жогорулатуу', 'Келишимге кол коюу',
     'Келишимди толуктоо', 'Квалификация жүктөө', 'Топко кошулуу', 'Акча алууну текшерүү'],
    ['Текшерүүнү күтүүдө', 'Толуктоону күтүүдө', 'Кийинки кадамды күтүүдө', 'Кол коюуну күтүүдө',
     'Аяктоону күтүүдө'],
    ['Башкаруу пульту', 'Агент', 'Кызмат көрсөтүүчү', 'Колдонуучу'],
    {'code': 'Номери', 'kind': 'Түрү', 'initiator': 'Баштаган', 'handler': 'Кабыл алган',
     'timeline': 'Агым журналы', 'todoPrefix': 'Күтүүдө: '},
)

UG = build(
    ['ئېقىم مەركىزى', 'كۆپ روللۇق ئۆزئارا ھەرىكەت ئېقىمى · باشقۇرۇش ئىزى ۋە بىر تۇتاش كىرىش ئېغىزى',
     'ئېقىم مەركىزىگە ئۆتۈش', 'مەن باشلىغانلار', 'مېنىڭ بىر تەرەپ قىلىشىمنى كۈتۈۋاتىدۇ',
     'مەن قاتناشقانلار', 'بېلەت تىزىملىكى', 'بېلەت تەپسىلاتى',
     'تەپسىلاتنى كۆرۈش ئۈچۈن سول تەرەپتىن بېلەت تاللاڭ', 'ھازىرچە بېلەت يوق',
     'بېلەتنى يۈكلەش مەغلۇپ بولدى', 'مەشغۇلات مۇۋەپپەقىيەتلىك بولدى', 'مەشغۇلات مەغلۇپ بولدى',
     'سەۋەبنى يېزىڭ (ئېقىم خاتىرىسىگە يېزىلىدۇ)', 'بۇ مەشغۇلات ئۈچۈن سەۋەب تولدۇرۇش شەرت',
     'جەزملەش', 'بىكار قىلىش', 'ئېقىم مەركىزى', 'ئۆزئارا ھەرىكەت ئېقىمى · تەرەققىيات ۋە ئىز',
     'ھازىرچە بېلەت يوق', 'تۈر بويىچە سۈزۈش', 'سۈزگۈچنى تازىلاش', 'قوشۇمچە ھۆججەت'],
    ['قارالما', 'قوبۇل قىلىشنى كۈتۈۋاتىدۇ', 'بىر تەرەپ قىلىنىۋاتىدۇ', 'تولۇقلىما تەلەپ قىلىنىدۇ',
     'تولۇقلىنىۋاتىدۇ', 'تەستىقلاندى', 'رەت قىلىندى', 'ئىمزالاپ بېرىلىۋاتىدۇ', 'ئىمزالاندى',
     'تاماملاندى', 'قايتۇرۇۋېلىندى', 'بىكار قىلىندى', 'تاقالدى'],
    ['بېلەت قۇرۇش', 'تەھرىرلەش', 'تاپشۇرۇش', 'قايتا تەيىنلەش', 'ئۆزى ئۈستىگە ئېلىش',
     'تولۇقلىما تەلەپ قىلىش', 'تولۇقلىما تاپشۇرۇش', 'قايتا تەكشۈرۈش', 'تەستىقلاش', 'رەت قىلىش',
     'قايتۇرۇۋېلىش', 'ئىمزالاشنى باشلاش', 'ئىمزالاش', 'ئىمزالاشتىن باش تارتىش', 'تاماملاش',
     'مۇددىتى ئۆتۈش', 'بىكار قىلىش', 'تاقاش', 'قايتا ئېچىش'],
    ['قېلىپ تەكشۈرۈش', 'مەبلەغدار تەرەققىياتى', 'رول دەرىجىسىنى ئۆستۈرۈش', 'توختام ئىمزالاش',
     'كېلىشىم تولۇقلىماسى', 'سالاھىيەت يوللاش', 'گۇرۇپپىغا قوشۇلۇش',
     'پۇل چىقىرىشنى تەكشۈرۈش'],
    ['تەكشۈرۈشنى كۈتۈۋاتىدۇ', 'تولۇقلىمىنى كۈتۈۋاتىدۇ', 'كېيىنكى قەدەمنى كۈتۈۋاتىدۇ',
     'ئىمزالاشنى كۈتۈۋاتىدۇ', 'تاماملىنىشنى كۈتۈۋاتىدۇ'],
    ['باشقۇرۇش مەركىزى', 'ۋاكالەتچى', 'مۇلازىمەتچى', 'ئىشلەتكۈچى'],
    {'code': 'نومۇرى', 'kind': 'تۈرى', 'initiator': 'باشلىغۇچى', 'handler': 'بىر تەرەپ قىلغۇچى',
     'timeline': 'ئېقىم خاتىرىسى', 'todoPrefix': 'كۈتۈۋاتىدۇ: '},
)

UZ = build(
    ['Oqim markazi', "Ko'p rolli o'zaro harakat oqimi · boshqaruv izi va yagona kirish nuqtasi",
     "Oqim markaziga o'tish", 'Men boshlaganlar', "Mening ko'rib chiqishimni kutmoqda",
     'Men ishtirok etganlar', "Biletlar ro'yxati", 'Bilet tafsilotlari',
     'Tafsilotlarni ko\u2018rish uchun chapdan bilet tanlang', "Hozircha bilet yo'q",
     "Biletlarni yuklab bo'lmadi", 'Amal bajarildi', 'Amal bajarilmadi',
     'Sababni yozing (oqim jurnaliga yoziladi)', 'Bu amal uchun sabab majburiy', 'Tasdiqlash',
     'Bekor qilish', 'Oqim markazi', "O'zaro harakat oqimi · jarayon va iz", "Hozircha bilet yo'q",
     "Turi bo'yicha filtr", 'Filtrni tozalash', 'Ilova'],
    ['Qoralama', 'Qabul qilishni kutmoqda', "Ko'rib chiqilmoqda", "To'ldirish talab qilinadi",
     "To'ldirilmoqda", 'Tasdiqlandi', 'Rad etildi', 'Imzolanmoqda', 'Imzolandi', 'Yakunlandi',
     'Qaytarib olindi', 'Bekor qilindi', 'Yopildi'],
    ['Bilet yaratish', 'Tahrirlash', 'Topshirish', 'Qayta tayinlash', "O'z zimmasiga olish",
     "To'ldirishni talab qilish", "To'ldirishni topshirish", 'Qayta ko\u2018rib chiqish',
     'Tasdiqlash', 'Rad etish', 'Qaytarib olish', 'Imzolashni boshlash', 'Imzolash',
     'Imzolashdan bosh tortish', 'Yakunlash', 'Muddati o\u2018tdi', 'Bekor qilish', 'Yopish',
     'Qayta ochish'],
    ['Shablonni ko\u2018rib chiqish', 'Investor jalb qilish', 'Rolni oshirish', 'Shartnoma imzolash',
     "Kelishuvni to'ldirish", 'Malaka yuklash', "Jamoaga qo'shilish",
     'Pul yechishni ko\u2018rib chiqish'],
    ['Ko\u2018rib chiqishni kutmoqda', "To'ldirishni kutmoqda", 'Keyingi qadamni kutmoqda',
     'Imzolashni kutmoqda', 'Yakunlanishini kutmoqda'],
    ['Boshqaruv markazi', 'Agent', 'Xizmat ko\u2018rsatuvchi', 'Foydalanuvchi'],
    {'code': 'Raqami', 'kind': 'Turi', 'initiator': 'Boshlovchi', 'handler': 'Qabul qiluvchi',
     'timeline': 'Oqim jurnali', 'todoPrefix': 'Kutilmoqda: '},
)

DATA = {'zh-CN': ZH, 'en': EN, 'kk-CN': KK, 'ky-CN': KY, 'ug': UG, 'uz-CN': UZ}

# ── 镜像段（Phase 6）────────────────────────────────────────────────────────────
# 三类文案：
#   readonly —— 流转中心里镜像单的只读说明（该单由领域侧生成，操作不在流转中心）
#   goto.<domain> —— 「前往处理」按钮文案（散页降级 R1 的双向导航闭环）
#   title.<x> —— 系统生成标题的模板，**唯一允许出现 {{参数}} 的位置**
# 参数名必须与 packages/flow-core/src/title.ts 的 FLOW_TITLE_PARAM_NAMES 一致，
# 且只放业务数据（金额 / 单号 / 主体展示串），不放可翻译词汇：
# 「代理商提现」「服务商提现」各占一个 key，绝不用 {{owner}} 插中文称谓 —— 参数不随语言变化。
GOTO_KEYS = ['qualification', 'teamJoin', 'recruit', 'cashout']
TITLE_KEYS = ['withdrawalAgent', 'withdrawalProvider', 'recruit', 'roleUpgrade', 'teamJoin']

MIRROR = {
    'zh-CN': {
        'readonly': '该工单由业务侧自动生成，此处仅查看进度与留痕，操作请在原业务页完成。',
        'stubHint': '该业务页保留原生操作；进度、待办与流转留痕统一在流转中心查看。',
        'goto': ['前往入驻审批', '前往团队加入审核', '前往招商申请', '前往提现审核'],
        'title': ['代理商提现审核 ¥{{amount}}', '服务商提现审核 ¥{{amount}}', '招商意向 {{who}}',
                  '角色升级申请 {{code}}', '团队加入申请 {{code}}'],
    },
    'en': {
        'readonly': 'This ticket is generated automatically by the business module. Progress and history '
                    'are shown here for reference; perform actions on the original business page.',
        'stubHint': 'This page keeps the native actions; progress, to-dos and history are shown in the workflow center.',
        'goto': ['Go to onboarding review', 'Go to team join review', 'Go to recruitment',
                 'Go to withdrawal review'],
        'title': ['Agent withdrawal review ¥{{amount}}', 'Provider withdrawal review ¥{{amount}}',
                  'Recruitment lead {{who}}', 'Role upgrade application {{code}}',
                  'Team join application {{code}}'],
    },
    'kk-CN': {
        'readonly': 'Бұл билет бизнес модулі жағында автоматты түрде жасалады. Мұнда барысы мен журналы '
                    'ғана көрсетіледі, әрекеттерді бастапқы бизнес бетінде орындаңыз.',
        'stubHint': 'Бұл бетте бастапқы әрекеттер қалады; барысы, күтудегі істер мен журнал ағын орталығында көрсетіледі.',
        'goto': ['Қабылдау тексеруіне өту', 'Топқа қосылуды тексеруге өту', 'Инвестор тартуға өту',
                 'Ақша алуды тексеруге өту'],
        'title': ['Агенттің ақша алуын тексеру ¥{{amount}}',
                  'Қызмет көрсетушінің ақша алуын тексеру ¥{{amount}}',
                  'Инвестор тарту ниеті {{who}}', 'Рөлді жоғарылату өтінімі {{code}}',
                  'Топқа қосылу өтінімі {{code}}'],
    },
    'ky-CN': {
        'readonly': 'Бул билет бизнес модулү тарабынан автоматты түрдө түзүлөт. Бул жерде жүрүшү жана '
                    'журналы гана көрсөтүлөт, аракеттерди баштапкы бизнес барагында аткарыңыз.',
        'stubHint': 'Бул бетте баштапкы аракеттер калат; жүрүшү, күтүүдөгү иштер жана журнал агым борборунда көрсөтүлөт.',
        'goto': ['Кабыл алуу текшерүүсүнө өтүү', 'Топко кошулууну текшерүүгө өтүү',
                 'Инвестор тартууга өтүү', 'Акча алууну текшерүүгө өтүү'],
        'title': ['Агенттин акча алуусун текшерүү ¥{{amount}}',
                  'Кызмат көрсөтүүчүнүн акча алуусун текшерүү ¥{{amount}}',
                  'Инвестор тартуу ниети {{who}}', 'Ролду жогорулатуу өтүнүчү {{code}}',
                  'Топко кошулуу өтүнүчү {{code}}'],
    },
    'ug': {
        'readonly': 'بۇ بېلەت سودا بۆلىكى تەرىپىدىن ئاپتوماتىك قۇرۇلىدۇ. بۇ يەردە پەقەت تەرەققىيات ۋە '
                    'خاتىرە كۆرۈلىدۇ، مەشغۇلاتنى ئەسلى سودا بېتىدە ئورۇندىڭ.',
        'stubHint': 'بۇ بەتتە ئەسلى مەشغۇلاتلار ساقلىنىدۇ؛ تەرەققىيات، كۈتۈۋاتقان ئىشلار ۋە خاتىرە ئېقىم مەركىزىدە كۆرۈلىدۇ.',
        'goto': ['كىرىش تەكشۈرۈشىگە ئۆتۈش', 'گۇرۇپپىغا قوشۇلۇشنى تەكشۈرۈشكە ئۆتۈش',
                 'مەبلەغدار تەرەققىياتىغا ئۆتۈش', 'پۇل چىقىرىشنى تەكشۈرۈشكە ئۆتۈش'],
        'title': ['ۋاكالەتچىنىڭ پۇل چىقىرىشىنى تەكشۈرۈش ¥{{amount}}',
                  'مۇلازىمەتچىنىڭ پۇل چىقىرىشىنى تەكشۈرۈش ¥{{amount}}',
                  'مەبلەغدار تەرەققىياتى نىشانى {{who}}', 'رول دەرىجىسىنى ئۆستۈرۈش ئىلتىماسى {{code}}',
                  'گۇرۇپپىغا قوشۇلۇش ئىلتىماسى {{code}}'],
    },
    'uz-CN': {
        'readonly': "Bu bilet biznes modul tomonidan avtomatik yaratiladi. Bu yerda faqat jarayon va "
                    "jurnal ko'rinadi, amallarni asl biznes sahifasida bajaring.",
        'stubHint': "Bu sahifada asl amallar qoladi; jarayon, kutilayotgan ishlar va jurnal oqim markazida ko'rsatiladi.",
        'goto': ["Qabul qilish tekshiruviga o'tish", "Jamoaga qo'shilish tekshiruviga o'tish",
                 'Investor jalb qilishga o\u2018tish', "Pul yechish tekshiruviga o'tish"],
        'title': ["Agentning pul yechishini ko\u2018rib chiqish ¥{{amount}}",
                  "Xizmat ko\u2018rsatuvchining pul yechishini ko\u2018rib chiqish ¥{{amount}}",
                  'Investor jalb qilish niyati {{who}}', 'Rolni oshirish arizasi {{code}}',
                  "Jamoaga qo'shilish arizasi {{code}}"],
    },
}


def with_mirror(flow, spec):
    """把镜像段并入 flow 块（放在末尾，与前端使用顺序无关）"""
    flow['mirror'] = {
        'readonly': spec['readonly'],
        'stubHint': spec['stubHint'],
        'goto': dict(zip(GOTO_KEYS, spec['goto'])),
        'title': dict(zip(TITLE_KEYS, spec['title'])),
    }
    return flow


DATA = {lang: with_mirror(flow, MIRROR[lang]) for lang, flow in DATA.items()}


def render_obj(obj, indent, lines):
    """递归渲染字典（2 空格缩进，保持插入顺序）—— 镜像段有两层嵌套（mirror.goto / mirror.title）"""
    items = list(obj.items())
    for i, (k, v) in enumerate(items):
        tail = '' if i == len(items) - 1 else ','
        if isinstance(v, dict):
            lines.append('%s%s: {' % (' ' * indent, json.dumps(k, ensure_ascii=False)))
            render_obj(v, indent + 2, lines)
            lines.append('%s}%s' % (' ' * indent, tail))
        else:
            lines.append('%s%s: %s%s' % (' ' * indent, json.dumps(k, ensure_ascii=False),
                                         json.dumps(v, ensure_ascii=False), tail))


def block_lines(flow):
    """生成 flow 块文本行（2 空格根缩进 / 4 空格子级 / 保持插入顺序）"""
    out = ['  "flow": {']
    render_obj(flow, 4, out)
    out.append('  }')
    return out


def find_flow_block(lines):
    """返回 flow 块的行区间 [start, end]（含），未找到返回 None"""
    start = None
    for i, ln in enumerate(lines):
        if ln == '  "flow": {':
            start = i
            break
    if start is None:
        return None
    depth = 0
    for j in range(start, len(lines)):
        depth += lines[j].count('{') - lines[j].count('}')
        if depth == 0:
            return (start, j)
    return None


def write_file(path, flow):
    raw = open(path, 'rb').read().decode('utf-8')
    assert '\r\n' in raw, 'locale 必须是 CRLF: ' + path
    lines = raw.split('\r\n')
    new_block = block_lines(flow)
    span = find_flow_block(lines)
    if span:
        s, e = span
        block = list(new_block)
        # 保持原有尾随逗号语义：若块后仍有根键，则补逗号
        followed = e + 1 < len(lines) and lines[e + 1].strip() != '}'
        block[-1] = '  }' + (',' if followed else '')
        lines[s:e + 1] = block
    else:
        # 追加为最后一个根键：给前一个根键补逗号，块本身以逗号结尾
        close = max(i for i, ln in enumerate(lines) if ln == '}')
        prev = close - 1
        while lines[prev].strip() == '':
            prev -= 1
        if not lines[prev].rstrip().endswith(','):
            lines[prev] = lines[prev] + ','
        # flow 追加为最后一个根键 → 块尾不能带逗号
        block = list(new_block)
        block[-1] = '  }'
        lines[close:close] = block
    out = '\r\n'.join(lines)
    open(path, 'wb').write(out.encode('utf-8'))


def flatten(flow):
    acc = {}

    def walk(prefix, o):
        for k, v in o.items():
            key = prefix + k
            if isinstance(v, dict):
                walk(key + '.', v)
            else:
                acc[key] = v

    walk('flow.', flow)
    return acc


def check():
    import re
    bad = 0
    for app in APPS:
        for lang in LANGS:
            path = os.path.join(ROOT, 'apps', app, 'src', 'i18n', 'locales', lang, 'common.json')
            data = json.load(open(path, encoding='utf-8'))
            flat = flatten(data.get('flow', {}))
            expect = flatten(DATA[lang])
            missing = [k for k in expect if k not in flat]
            placeholder = [k for k, v in flat.items()
                           if v is None or (isinstance(v, str) and (not v.strip() or v == k.split('.')[-1]))]
            extra_empty = [k for k in flat if k not in expect]
            label = '%s/%s' % (app, lang)
            if missing or placeholder:
                bad += 1
                print('[FAIL] %s missing=%s placeholder=%s' % (label, missing[:6], placeholder[:6]))
            else:
                print('[ OK ] %s keys=%d' % (label, len(expect)))
            if extra_empty:
                print('       note: 存在本脚本之外的键 %d 个（不阻断）' % len(extra_empty))
    # 占位符残留：除 `flow.mirror.title.*` 的已知模板参数外，任何 `{{...}}` 或 TODO_ 大写枚举外泄都算失败
    param_re = re.compile(r'\{\{(\w+)\}\}')
    for app in APPS:
        for lang in LANGS:
            path = os.path.join(ROOT, 'apps', app, 'src', 'i18n', 'locales', lang, 'common.json')
            data = json.load(open(path, encoding='utf-8'))
            for k, v in flatten(data.get('flow', {})).items():
                if not isinstance(v, str):
                    continue
                if re.search(r'\bTODO_[A-Z_]+\b', v):
                    bad += 1
                    print('[FAIL] %s/%s %s 含占位符: %r' % (app, lang, k, v))
                    continue
                if '{{' not in v:
                    continue
                found = param_re.findall(v)
                is_title = k.startswith('flow.mirror.title.')
                unknown = [p for p in found if p not in TITLE_PARAM_NAMES]
                if not is_title or unknown or not found:
                    bad += 1
                    print('[FAIL] %s/%s %s 含非模板占位符: %r (unknown=%s)' % (app, lang, k, v, unknown))
    print('\n结果：%s' % ('全部通过' if bad == 0 else '%d 项不通过' % bad))
    return 0 if bad == 0 else 1


if __name__ == '__main__':
    mode = sys.argv[1] if len(sys.argv) > 1 else '--check'
    if mode == '--write':
        for app in APPS:
            for lang in LANGS:
                p = os.path.join(ROOT, 'apps', app, 'src', 'i18n', 'locales', lang, 'common.json')
                write_file(p, DATA[lang])
                print('written', app, lang)
        sys.exit(check())
    sys.exit(check())
