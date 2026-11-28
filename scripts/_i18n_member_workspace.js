#!/usr/bin/env node
/**
 * 入团用户身份改造 v2.1.0 · M-20 六语文案注入。
 *
 * 只做「新增顶层 member 命名空间」，不动既有键；按行插入（保持 LF 与原缩进），
 * 幂等：已存在顶层 member 时先移除再写入（重复执行结果一致）。
 */
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'apps', 'admin', 'src', 'i18n', 'locales');

const TRANSLATIONS = {
  'zh-CN': {
    loading: '正在读取团队身份…',
    boundaryNote: '成员工作台仅展示本人岗位授权范围内的团队业务数据，不包含全平台经营指标。',
    header: { crumb: '团队成员' },
    identity: { member: '团队成员', orgType: '层级', dataScope: '数据范围', team: '所属团队' },
    org: { console: '管理总台', agent: '代理商', provider: '服务商', consoleTeam: '管理总台' },
    scope: {
      self: '本人',
      service: '本人（服务域）',
      provider: '本服务商',
      region: '本辖区',
      agent: '本代理商',
      all: '全平台',
    },
    grant: {
      granted: '已授权', unset: '待授权', revoked: '已撤销',
      column: '授权状态',
      pending: '待接收', disabled: '已停用', exited: '已退出',
      assign: '分配授权', revoke: '撤销授权',
      confirmRevoke: '确认撤销该成员的岗位授权？撤销后立即失去工作台准入。',
      reason: '撤销原因', reasonPlaceholder: '请填写撤销原因（必填）', reasonRequired: '请填写撤销原因',
      assignTitle: '分配岗位授权',
      revokeSuccess: '授权已撤销', assignSuccess: '授权已分配',
      emptySelf: '当前岗位数据范围为自身，暂未产生关联数据',
    },
    authorize: {
      title: '岗位授权',
      hint: '岗位、权限与数据范围候选由统一授权规则提供，最终以团队管理员分配为准。',
    },
    modules: {
      title: '可用模块',
      empty: '当前岗位未分配任何功能权限，请联系团队管理员调整岗位授权。',
    },
    workspace: {
      consoleTitle: '总台成员工作台',
      consoleDesc: '按分配岗位处理总台日常事务；经营总览与平台级设置仅管理员可见。',
      agentTitle: '代理商成员工作台',
      agentDesc: '按分配岗位处理本辖区业务；经营总览仅代理商本人可见。',
      providerTitle: '服务商成员工作台',
      providerDesc: '按分配岗位处理本团队业务；经营总览仅服务商本人可见。',
    },
    waiting: {
      titlePending: '加入申请待接收',
      descPending: '你的加入申请已提交，等待团队管理员接收。接收后还需分配岗位授权才能进入工作台。',
      titleUnset: '等待岗位授权',
      descUnset: '你已是团队成员，但尚未分配岗位授权。请联系团队管理员在「团队成员 · 岗位授权」中为你分配岗位与功能权限。',
      titleRevoked: '岗位授权已撤销',
      descRevoked: '团队管理员已撤销你的岗位授权，你暂时无法进入团队工作台。如仍需协作，请联系管理员重新授权。',
      accountStatus: '成员状态',
      grantState: '授权状态',
      org: '所属团队',
      role: '当前岗位',
      refresh: '刷新授权状态',
      refreshing: '刷新中…',
      toUserCenter: '返回用户中心',
      signOut: '退出登录',
    },
    mod: {
      flow: '流转中心',
      flowDesc: '待办流转单与处理记录',
      users: '用户查询',
      usersDesc: '按授权范围查询用户资料',
      providerReview: '入驻审核',
      providerReviewDesc: '服务商入驻申请审核',
      qualification: '资质审核',
      qualificationDesc: '主体资质与资格申请审核',
      templates: '模板审核',
      templatesDesc: '作品模板上架审核',
      finance: '财务对账',
      financeDesc: '钱包流水与对账',
      withdrawals: '提现审核',
      withdrawalsDesc: '提现单审核与放款',
      feedback: '评价与反馈',
      feedbackDesc: '工单处理与申诉仲裁',
      messages: '消息中心',
      messagesDesc: '站内信与公告',
      providers: '服务商管理',
      providersDesc: '辖区服务商与服务类型',
      agentQualification: '入驻审核',
      agentQualificationDesc: '辖区入驻与资格申请审核',
      orders: '订单管理',
      ordersDesc: '辖区订单查询与处理',
      settle: '分润对账',
      settleDesc: '分润明细与结算记录',
      feedbackAgent: '反馈处理',
      feedbackAgentDesc: '辖区反馈与工单处理',
      team: '团队成员',
      teamDesc: '团队成员与岗位授权',
      ordersProviderDesc: '本团队订单查询与交付',
      templatesProvider: '模板管理',
      templatesProviderDesc: '模板创作与上架',
      works: '作品管理',
      worksDesc: '作品维护与下架',
      qualificationProviderDesc: '本团队资质证照维护',
    },
  },
  en: {
    loading: 'Loading team identity…',
    boundaryNote: 'The member workspace only shows team data within your granted role; platform-wide business metrics are excluded.',
    header: { crumb: 'Team member' },
    identity: { member: 'Team member', orgType: 'Layer', dataScope: 'Data scope', team: 'Team' },
    org: { console: 'Console', agent: 'Agent', provider: 'Provider', consoleTeam: 'Console' },
    scope: {
      self: 'Only me',
      service: 'Me (service)',
      provider: 'This provider',
      region: 'This region',
      agent: 'This agent',
      all: 'Platform-wide',
    },
    grant: {
      granted: 'Granted', unset: 'Pending grant', revoked: 'Revoked',
      column: 'Grant status',
      pending: 'Awaiting acceptance', disabled: 'Disabled', exited: 'Exited',
      assign: 'Grant role', revoke: 'Revoke grant',
      confirmRevoke: 'Revoke this member role grant? Access is lost immediately.',
      reason: 'Reason', reasonPlaceholder: 'Enter a reason (required)', reasonRequired: 'Please enter a reason',
      assignTitle: 'Grant role', revokeSuccess: 'Grant revoked', assignSuccess: 'Grant assigned',
      emptySelf: 'Your role scope is "only me" and no linked data exists yet',
    },
    authorize: {
      title: 'Role authorization',
      hint: 'Role, permission and data-scope options come from the unified authorization rules and are subject to the team owner.',
    },
    modules: {
      title: 'Available modules',
      empty: 'This role has no function permissions yet. Ask your team administrator to grant a role.',
    },
    workspace: {
      consoleTitle: 'Console member workspace',
      consoleDesc: 'Handle console tasks within your granted role; business overview and platform settings stay admin-only.',
      agentTitle: 'Agent member workspace',
      agentDesc: 'Handle regional tasks within your granted role; business overview stays with the agent owner.',
      providerTitle: 'Provider member workspace',
      providerDesc: 'Handle team tasks within your granted role; business overview stays with the provider owner.',
    },
    waiting: {
      titlePending: 'Join request awaiting acceptance',
      descPending: 'Your join request has been submitted and is waiting for the team administrator to accept it. A role grant is still required afterwards.',
      titleUnset: 'Waiting for role grant',
      descUnset: 'You are a team member but no role has been granted yet. Ask your team administrator to grant a role and permissions.',
      titleRevoked: 'Role grant revoked',
      descRevoked: 'Your role grant was revoked, so you cannot enter the team workspace. Contact the administrator if you still need access.',
      accountStatus: 'Member status',
      grantState: 'Grant status',
      org: 'Team',
      role: 'Role',
      refresh: 'Refresh grant status',
      refreshing: 'Refreshing…',
      toUserCenter: 'Back to user center',
      signOut: 'Sign out',
    },
    mod: {
      flow: 'Flow center',
      flowDesc: 'Pending tickets and handling records',
      users: 'User lookup',
      usersDesc: 'Look up users within your scope',
      providerReview: 'Onboarding review',
      providerReviewDesc: 'Review provider onboarding requests',
      qualification: 'Qualification review',
      qualificationDesc: 'Review entity qualifications and applications',
      templates: 'Template review',
      templatesDesc: 'Review template publishing',
      finance: 'Finance reconciliation',
      financeDesc: 'Wallet ledger and reconciliation',
      withdrawals: 'Withdrawal review',
      withdrawalsDesc: 'Review and release withdrawals',
      feedback: 'Feedback',
      feedbackDesc: 'Tickets and appeals',
      messages: 'Messages',
      messagesDesc: 'Notices and in-app messages',
      providers: 'Providers',
      providersDesc: 'Regional providers and services',
      agentQualification: 'Onboarding review',
      agentQualificationDesc: 'Regional onboarding and qualification review',
      orders: 'Orders',
      ordersDesc: 'Regional order lookup and handling',
      settle: 'Profit reconciliation',
      settleDesc: 'Profit details and settlements',
      feedbackAgent: 'Feedback handling',
      feedbackAgentDesc: 'Regional feedback and tickets',
      team: 'Team members',
      teamDesc: 'Team members and role grants',
      ordersProviderDesc: 'Team orders and delivery',
      templatesProvider: 'Templates',
      templatesProviderDesc: 'Template creation and publishing',
      works: 'Works',
      worksDesc: 'Work maintenance and takedown',
      qualificationProviderDesc: 'Team qualification certificates',
    },
  },
  'kk-CN': {
    loading: 'Топтық сәйкестік оқылуда…',
    boundaryNote: 'Мүше жұмыс орны тек сізге берілген рөл шегіндегі топ деректерін көрсетеді.',
    header: { crumb: 'Топ мүшесі' },
    identity: { member: 'Топ мүшесі', orgType: 'Деңгей', dataScope: 'Деректер ауқымы', team: 'Топ' },
    org: { console: 'Басқару орталығы', agent: 'Агент', provider: 'Қызмет көрсетуші', consoleTeam: 'Басқару орталығы' },
    scope: { self: 'Тек өзім', service: 'Өзім (қызмет)', provider: 'Осы қызмет көрсетуші', region: 'Осы аудан', agent: 'Осы агент', all: 'Бүкіл платформа' },
    grant: {
      granted: 'Берілді', unset: 'Берілуін күтуде', revoked: 'Кері қайтарылды',
      column: 'Рұқсат күйі', pending: 'Қабылдауды күтуде', disabled: 'Өшірілген', exited: 'Шыққан',
      assign: 'Рөл беру', revoke: 'Рұқсатты қайтару',
      confirmRevoke: 'Бұл мүшенің рөл рұқсатын қайтаруды растайсыз ба? Кіру дереу жабылады.',
      reason: 'Себеп', reasonPlaceholder: 'Себепті жазыңыз (міндетті)', reasonRequired: 'Себепті жазыңыз',
      assignTitle: 'Рөл беру', revokeSuccess: 'Рұқсат қайтарылды', assignSuccess: 'Рұқсат берілді',
      emptySelf: 'Рөл ауқымы «тек өзім», әзірге байланысты деректер жоқ',
    },
    authorize: {
      title: 'Лауазымдық рұқсат',
      hint: 'Лауазым, рұқсат және деректер ауқымы нұсқалары бірыңғай рұқсат ережелерінен алынады, соңғы шешімді команда басшысы қабылдайды.',
    },
    modules: { title: 'Қолжетімді модульдер', empty: 'Бұл рөлге функция рұқсаттары берілмеген. Топ әкімшісіне хабарласыңыз.' },
    workspace: {
      consoleTitle: 'Орталық мүшесінің жұмыс орны',
      consoleDesc: 'Берілген рөл шегінде орталық істерін орындаңыз.',
      agentTitle: 'Агент мүшесінің жұмыс орны',
      agentDesc: 'Берілген рөл шегінде аймақ істерін орындаңыз.',
      providerTitle: 'Қызмет көрсетуші мүшесінің жұмыс орны',
      providerDesc: 'Берілген рөл шегінде топ істерін орындаңыз.',
    },
    waiting: {
      titlePending: 'Қосылу өтінімі қабылдауды күтуде',
      descPending: 'Өтініміңіз жіберілді, топ әкімшісінің қабылдауын күтуде. Кейін рөл берілуі қажет.',
      titleUnset: 'Рөл берілуін күту',
      descUnset: 'Сіз топ мүшесісіз, бірақ рөл әлі берілмеген. Топ әкімшісіне хабарласыңыз.',
      titleRevoked: 'Рөл беру кері қайтарылды',
      descRevoked: 'Рөліңіз кері қайтарылды, жұмыс орнына кіре алмайсыз. Әкімшіге хабарласыңыз.',
      accountStatus: 'Мүше күйі',
      grantState: 'Рұқсат күйі',
      org: 'Топ',
      role: 'Рөл',
      refresh: 'Күйді жаңарту',
      refreshing: 'Жаңартылуда…',
      toUserCenter: 'Пайдаланушы орталығына',
      signOut: 'Шығу',
    },
    mod: {
      flow: 'Ағын орталығы', flowDesc: 'Күтілетін өтінімдер мен жазбалар',
      users: 'Пайдаланушылар', usersDesc: 'Ауқым бойынша іздеу',
      providerReview: 'Қосылуды тексеру', providerReviewDesc: 'Қызмет көрсетуші өтінімдерін тексеру',
      qualification: 'Біліктілік тексеру', qualificationDesc: 'Біліктілік өтінімдерін тексеру',
      templates: 'Үлгі тексеру', templatesDesc: 'Үлгілерді жариялауды тексеру',
      finance: 'Қаржы салыстыру', financeDesc: 'Әмиян жазбалары',
      withdrawals: 'Шығаруды тексеру', withdrawalsDesc: 'Шығару өтінімдерін тексеру',
      feedback: 'Пікірлер', feedbackDesc: 'Өтініштер мен шағымдар',
      messages: 'Хабарламалар', messagesDesc: 'Ішкі хабарламалар',
      providers: 'Қызмет көрсетушілер', providersDesc: 'Аймақ бойынша қызметтер',
      agentQualification: 'Қосылуды тексеру', agentQualificationDesc: 'Аймақ өтінімдерін тексеру',
      orders: 'Тапсырыстар', ordersDesc: 'Аймақ тапсырыстары',
      settle: 'Пайда салыстыру', settleDesc: 'Пайда бөлшектері',
      feedbackAgent: 'Пікір өңдеу', feedbackAgentDesc: 'Аймақ пікірлері',
      team: 'Топ мүшелері', teamDesc: 'Мүшелер мен рөлдер',
      ordersProviderDesc: 'Топ тапсырыстары',
      templatesProvider: 'Үлгілер', templatesProviderDesc: 'Үлгі жасау және жариялау',
      works: 'Жұмыстар', worksDesc: 'Жұмыстарды өңдеу',
      qualificationProviderDesc: 'Топ біліктілік құжаттары',
    },
  },
  'ky-CN': {
    loading: 'Топтук инсан окулуда…',
    boundaryNote: 'Мүчө иш орду сизге берилген роль чегиндеги топ маалыматтарын гана көрсөтөт.',
    header: { crumb: 'Топ мүчөсү' },
    identity: { member: 'Топ мүчөсү', orgType: 'Деңгээл', dataScope: 'Маалымат чеги', team: 'Топ' },
    org: { console: 'Башкаруу борбору', agent: 'Агент', provider: 'Кызмат көрсөтүүчү', consoleTeam: 'Башкаруу борбору' },
    scope: { self: 'Жалгыз өзүм', service: 'Өзүм (кызмат)', provider: 'Бул кызмат көрсөтүүчү', region: 'Бул аймак', agent: 'Бул агент', all: 'Бүт платформа' },
    grant: {
      granted: 'Берилди', unset: 'Берилишин күтүүдө', revoked: 'Кайтарылып алынды',
      column: 'Укук абалы', pending: 'Кабыл алууну күтүүдө', disabled: 'Өчүрүлгөн', exited: 'Чыккан',
      assign: 'Роль берүү', revoke: 'Укукту кайтаруу',
      confirmRevoke: 'Бул мүчөнүн роль укугун кайтарууну ырастайсызбы? Кирүү дароо жабылат.',
      reason: 'Себеп', reasonPlaceholder: 'Себептин жазыңыз (милдеттүү)', reasonRequired: 'Себептин жазыңыз',
      assignTitle: 'Роль берүү', revokeSuccess: 'Укук кайтарылды', assignSuccess: 'Укук берилди',
      emptySelf: 'Роль чеги «жалгыз өзүм», азырынча байланыштуу маалымат жок',
    },
    authorize: {
      title: 'Кызмат уруксаты',
      hint: 'Кызмат, уруксат жана маалымат чөйрөсүнүн тандоолору бирдиктүү уруксат эрежелеринен алынат, акыркы чечимди команда жетекчиси кабыл алат.',
    },
    modules: { title: 'Жеткиликтүү модулдар', empty: 'Бул роль үчүн укуктар берилген эмес. Топ администраторуна кайрылыңыз.' },
    workspace: {
      consoleTitle: 'Борбор мүчөсүнүн иш орду',
      consoleDesc: 'Берилген роль чегинде борбор иштерин аткарыңыз.',
      agentTitle: 'Агент мүчөсүнүн иш орду',
      agentDesc: 'Берилген роль чегинде аймак иштерин аткарыңыз.',
      providerTitle: 'Кызмат көрсөтүүчү мүчөсүнүн иш орду',
      providerDesc: 'Берилген роль чегинде топ иштерин аткарыңыз.',
    },
    waiting: {
      titlePending: 'Кошулуу өтүнүчү кабыл алууну күтүүдө',
      descPending: 'Өтүнүчүңүз жөнөтүлдү, топ администраторунун кабыл алуусун күтүүдө. Кийин роль берилиши керек.',
      titleUnset: 'Роль берилишин күтүү',
      descUnset: 'Сиз топ мүчөсүсүз, бирок роль бериле элек. Топ администраторуна кайрылыңыз.',
      titleRevoked: 'Роль кайтарылып алынды',
      descRevoked: 'Ролуңуз кайтарылып алынды, иш ордуна кире албайсыз. Администраторго кайрылыңыз.',
      accountStatus: 'Мүчө абалы',
      grantState: 'Укук абалы',
      org: 'Топ',
      role: 'Роль',
      refresh: 'Абалды жаңыртуу',
      refreshing: 'Жаңыртылууда…',
      toUserCenter: 'Колдонуучу борборуна',
      signOut: 'Чыгуу',
    },
    mod: {
      flow: 'Агым борбору', flowDesc: 'Күтүлгөн өтүнүчтөр',
      users: 'Колдонуучулар', usersDesc: 'Чек арасында издөө',
      providerReview: 'Кошулууну текшерүү', providerReviewDesc: 'Кызмат көрсөтүүчү өтүнүчтөрү',
      qualification: 'Квалификация текшерүү', qualificationDesc: 'Квалификация өтүнүчтөрү',
      templates: 'Шаблон текшерүү', templatesDesc: 'Шаблон жарыялоо',
      finance: 'Каржы салыштыруу', financeDesc: 'Капчык жазуулары',
      withdrawals: 'Чыгарууну текшерүү', withdrawalsDesc: 'Чыгаруу өтүнүчтөрү',
      feedback: 'Пикирлер', feedbackDesc: 'Билдирүүлөр жана доо',
      messages: 'Билдирүүлөр', messagesDesc: 'Ички билдирүүлөр',
      providers: 'Кызмат көрсөтүүчүлөр', providersDesc: 'Аймак боюнча кызматтар',
      agentQualification: 'Кошулууну текшерүү', agentQualificationDesc: 'Аймак өтүнүчтөрү',
      orders: 'Буйрутмалар', ordersDesc: 'Аймак буйрутмалары',
      settle: 'Пайда салыштыруу', settleDesc: 'Пайда бөлүктөрү',
      feedbackAgent: 'Пикир иштетүү', feedbackAgentDesc: 'Аймак пикирлери',
      team: 'Топ мүчөлөрү', teamDesc: 'Мүчөлөр жана ролдор',
      ordersProviderDesc: 'Топ буйрутмалары',
      templatesProvider: 'Шаблондор', templatesProviderDesc: 'Шаблон түзүү',
      works: 'Иштер', worksDesc: 'Иштерди тейлөө',
      qualificationProviderDesc: 'Топ квалификация документтери',
    },
  },
  ug: {
    loading: 'گۇرۇپپا كىملىكى ئوقۇلۇۋاتىدۇ…',
    boundaryNote: 'ئەزا خىزمەت ئورنى پەقەت سىزگە بېرىلگەن ۋەزىپە دائىرىسىدىكى گۇرۇپپا سانلىق مەلۇماتىنى كۆرسىتىدۇ.',
    header: { crumb: 'گۇرۇپپا ئەزاسى' },
    identity: { member: 'گۇرۇپپا ئەزاسى', orgType: 'قاتلام', dataScope: 'سانلىق دائىرە', team: 'گۇرۇپپا' },
    org: { console: 'باشقۇرۇش مەركىزى', agent: 'ۋاكالەتچى', provider: 'مۇلازىمەتچى', consoleTeam: 'باشقۇرۇش مەركىزى' },
    scope: { self: 'پەقەت ئۆزۈم', service: 'ئۆزۈم (مۇلازىمەت)', provider: 'بۇ مۇلازىمەتچى', region: 'بۇ رايون', agent: 'بۇ ۋاكالەتچى', all: 'پۈتۈن سۇپا' },
    grant: {
      granted: 'بېرىلدى', unset: 'بېرىلىشنى كۈتۈۋاتىدۇ', revoked: 'قايتۇرۇۋېلىندى',
      column: 'ھوقۇق ھالىتى', pending: 'قوبۇل قىلىشنى كۈتۈۋاتىدۇ', disabled: 'ئۆچۈرۈلگەن', exited: 'چىقىپ كەتكەن',
      assign: 'ۋەزىپە ھوقۇقى بېرىش', revoke: 'ھوقۇقنى قايتۇرۇۋېلىش',
      confirmRevoke: 'بۇ ئەزانىڭ ۋەزىپە ھوقۇقىنى قايتۇرۇۋېلىشنى جەزملەشتۈرەمسىز؟ كىرىش دەرھال تاقىلىدۇ.',
      reason: 'سەۋەب', reasonPlaceholder: 'سەۋەبنى يېزىڭ (شەرت)', reasonRequired: 'سەۋەبنى يېزىڭ',
      assignTitle: 'ۋەزىپە ھوقۇقى بېرىش', revokeSuccess: 'ھوقۇق قايتۇرۇۋېلىندى', assignSuccess: 'ھوقۇق بېرىلدى',
      emptySelf: 'ۋەزىپە دائىرىسى «پەقەت ئۆزۈم»، ھازىرچە مۇناسىۋەتلىك سانلىق مەلۇمات يوق',
    },
    authorize: {
      title: 'ۋەزىپە ھوقۇقى',
      hint: 'ۋەزىپە، ھوقۇق ۋە سانلىق مەلۇمات دائىرىسى تاللانمىلىرى بىرلىككە كەلگەن ھوقۇق قائىدىسىدىن كېلىدۇ، ئاخىرقى قارارنى گۇرۇپپا باشقۇرغۇچىسى بېكىتىدۇ.',
    },
    modules: { title: 'ئىشلەتكىلى بولىدىغان بۆلەكلەر', empty: 'بۇ ۋەزىپىگە ھوقۇق بېرىلمىگەن. گۇرۇپپا باشقۇرغۇچىسىغا مۇراجىئەت قىلىڭ.' },
    workspace: {
      consoleTitle: 'مەركەز ئەزاسىنىڭ خىزمەت ئورنى',
      consoleDesc: 'بېرىلگەن ۋەزىپە دائىرىسىدە مەركەز ئىشلىرىنى بىر تەرەپ قىلىڭ.',
      agentTitle: 'ۋاكالەتچى ئەزاسىنىڭ خىزمەت ئورنى',
      agentDesc: 'بېرىلگەن ۋەزىپە دائىرىسىدە رايون ئىشلىرىنى بىر تەرەپ قىلىڭ.',
      providerTitle: 'مۇلازىمەتچى ئەزاسىنىڭ خىزمەت ئورنى',
      providerDesc: 'بېرىلگەن ۋەزىپە دائىرىسىدە گۇرۇپپا ئىشلىرىنى بىر تەرەپ قىلىڭ.',
    },
    waiting: {
      titlePending: 'قوشۇلۇش ئىلتىماسى قوبۇل قىلىشنى كۈتۈۋاتىدۇ',
      descPending: 'ئىلتىماسىڭىز يوللاندى، گۇرۇپپا باشقۇرغۇچىسىنىڭ قوبۇل قىلىشىنى كۈتۈۋاتىدۇ. ئاندىن ۋەزىپە ھوقۇقى بېرىلىشى كېرەك.',
      titleUnset: 'ۋەزىپە ھوقۇقىنى كۈتۈۋاتىدۇ',
      descUnset: 'سىز گۇرۇپپا ئەزاسى، ئەمما ۋەزىپە ھوقۇقى تېخى بېرىلمىدى. گۇرۇپپا باشقۇرغۇچىسىغا مۇراجىئەت قىلىڭ.',
      titleRevoked: 'ۋەزىپە ھوقۇقى قايتۇرۇۋېلىندى',
      descRevoked: 'ۋەزىپە ھوقۇقىڭىز قايتۇرۇۋېلىندى، خىزمەت ئورنىغا كىرەلمەيسىز. باشقۇرغۇچىغا مۇراجىئەت قىلىڭ.',
      accountStatus: 'ئەزا ھالىتى',
      grantState: 'ھوقۇق ھالىتى',
      org: 'گۇرۇپپا',
      role: 'ۋەزىپە',
      refresh: 'ھالەتنى يېڭىلاش',
      refreshing: 'يېڭىلىنىۋاتىدۇ…',
      toUserCenter: 'ئىشلەتكۈچى مەركىزىگە قايتىش',
      signOut: 'چېكىنىش',
    },
    mod: {
      flow: 'ئېقىم مەركىزى', flowDesc: 'كۈتۈۋاتقان تالونلار',
      users: 'ئىشلەتكۈچى ئىزدەش', usersDesc: 'دائىرە بويىچە ئىزدەش',
      providerReview: 'كىرىش تەكشۈرۈش', providerReviewDesc: 'مۇلازىمەتچى ئىلتىماسىنى تەكشۈرۈش',
      qualification: 'سالاھىيەت تەكشۈرۈش', qualificationDesc: 'سالاھىيەت ئىلتىماسىنى تەكشۈرۈش',
      templates: 'قېلىپ تەكشۈرۈش', templatesDesc: 'قېلىپ ئېلان قىلىشنى تەكشۈرۈش',
      finance: 'مالىيە سېلىشتۇرۇش', financeDesc: 'ھەميان يازما',
      withdrawals: 'پۇل ئېلىشنى تەكشۈرۈش', withdrawalsDesc: 'پۇل ئېلىش تالونى',
      feedback: 'باھا-تەكلىپ', feedbackDesc: 'تالون ۋە ئەرز',
      messages: 'خەۋەر مەركىزى', messagesDesc: 'ئىچكى خەۋەر',
      providers: 'مۇلازىمەتچى باشقۇرۇش', providersDesc: 'رايون مۇلازىمەتچىلىرى',
      agentQualification: 'كىرىش تەكشۈرۈش', agentQualificationDesc: 'رايون ئىلتىماسىنى تەكشۈرۈش',
      orders: 'زاكاز باشقۇرۇش', ordersDesc: 'رايون زاكازلىرى',
      settle: 'پايدا سېلىشتۇرۇش', settleDesc: 'پايدا تەپسىلاتى',
      feedbackAgent: 'تەكلىپ بىر تەرەپ قىلىش', feedbackAgentDesc: 'رايون تەكلىپلىرى',
      team: 'گۇرۇپپا ئەزالىرى', teamDesc: 'ئەزا ۋە ۋەزىپە ھوقۇقى',
      ordersProviderDesc: 'گۇرۇپپا زاكازلىرى',
      templatesProvider: 'قېلىپ باشقۇرۇش', templatesProviderDesc: 'قېلىپ ياساش ۋە ئېلان قىلىش',
      works: 'ئەسەر باشقۇرۇش', worksDesc: 'ئەسەرگە ئاسراش',
      qualificationProviderDesc: 'گۇرۇپپا سالاھىيەت ھۆججىتى',
    },
  },
  'uz-CN': {
    loading: 'Jamoa shaxsi o‘qilmoqda…',
    boundaryNote: 'A’zo ish maydoni faqat sizga berilgan rol doirasidagi jamoa ma’lumotlarini ko‘rsatadi.',
    header: { crumb: 'Jamoa a’zosi' },
    identity: { member: 'Jamoa a’zosi', orgType: 'Qatlam', dataScope: 'Ma’lumot doirasi', team: 'Jamoa' },
    org: { console: 'Boshqaruv markazi', agent: 'Agent', provider: 'Xizmat ko‘rsatuvchi', consoleTeam: 'Boshqaruv markazi' },
    scope: { self: 'Faqat o‘zim', service: 'O‘zim (xizmat)', provider: 'Shu xizmat ko‘rsatuvchi', region: 'Shu hudud', agent: 'Shu agent', all: 'Butun platforma' },
    grant: {
      granted: 'Berildi', unset: 'Berilishi kutilmoqda', revoked: 'Qaytarib olindi',
      column: 'Huquq holati', pending: 'Qabul qilinishini kutmoqda', disabled: 'O‘chirilgan', exited: 'Chiqib ketgan',
      assign: 'Rol berish', revoke: 'Huquqni qaytarib olish',
      confirmRevoke: 'Bu a’zoning rol huquqini qaytarib olishni tasdiqlaysizmi? Kirish darhol yopiladi.',
      reason: 'Sabab', reasonPlaceholder: 'Sababni yozing (shart)', reasonRequired: 'Sababni yozing',
      assignTitle: 'Rol berish', revokeSuccess: 'Huquq qaytarib olindi', assignSuccess: 'Huquq berildi',
      emptySelf: 'Rol doirasi «faqat o‘zim», hozircha bog‘liq ma’lumot yo‘q',
    },
    authorize: {
      title: 'Lavozim vakolati',
      hint: 'Lavozim, ruxsat va ma’lumot doirasi variantlari yagona vakolat qoidalaridan olinadi, yakuniy qarorni jamoa rahbari qabul qiladi.',
    },
    modules: { title: 'Mavjud modullar', empty: 'Bu rolga funksiya huquqlari berilmagan. Jamoa administratoriga murojaat qiling.' },
    workspace: {
      consoleTitle: 'Markaz a’zosining ish maydoni',
      consoleDesc: 'Berilgan rol doirasida markaz ishlarini bajaring.',
      agentTitle: 'Agent a’zosining ish maydoni',
      agentDesc: 'Berilgan rol doirasida hudud ishlarini bajaring.',
      providerTitle: 'Xizmat ko‘rsatuvchi a’zosining ish maydoni',
      providerDesc: 'Berilgan rol doirasida jamoa ishlarini bajaring.',
    },
    waiting: {
      titlePending: 'Qo‘shilish so‘rovi qabul qilinishini kutmoqda',
      descPending: 'So‘rovingiz yuborildi, jamoa administratorining qabul qilishini kutmoqda. Keyin rol berilishi kerak.',
      titleUnset: 'Rol berilishini kutish',
      descUnset: 'Siz jamoa a’zosisiz, lekin rol hali berilmagan. Jamoa administratoriga murojaat qiling.',
      titleRevoked: 'Rol huquqi qaytarib olindi',
      descRevoked: 'Rolingiz qaytarib olindi, ish maydoniga kira olmaysiz. Administratorga murojaat qiling.',
      accountStatus: 'A’zo holati',
      grantState: 'Huquq holati',
      org: 'Jamoa',
      role: 'Rol',
      refresh: 'Holatni yangilash',
      refreshing: 'Yangilanmoqda…',
      toUserCenter: 'Foydalanuvchi markaziga',
      signOut: 'Chiqish',
    },
    mod: {
      flow: 'Oqim markazi', flowDesc: 'Kutilayotgan talablar',
      users: 'Foydalanuvchilar', usersDesc: 'Doira bo‘yicha qidirish',
      providerReview: 'Qo‘shilishni tekshirish', providerReviewDesc: 'Xizmat ko‘rsatuvchi so‘rovlari',
      qualification: 'Malaka tekshiruvi', qualificationDesc: 'Malaka so‘rovlarini tekshirish',
      templates: 'Shablon tekshiruvi', templatesDesc: 'Shablon e’lonini tekshirish',
      finance: 'Moliya solishtiruvi', financeDesc: 'Hamyon yozuvlari',
      withdrawals: 'Pul chiqarishni tekshirish', withdrawalsDesc: 'Pul chiqarish talablari',
      feedback: 'Fikr-mulohaza', feedbackDesc: 'Talablar va shikoyatlar',
      messages: 'Xabarlar', messagesDesc: 'Ichki xabarlar',
      providers: 'Xizmat ko‘rsatuvchilar', providersDesc: 'Hudud xizmatlari',
      agentQualification: 'Qo‘shilishni tekshirish', agentQualificationDesc: 'Hudud so‘rovlarini tekshirish',
      orders: 'Buyurtmalar', ordersDesc: 'Hudud buyurtmalari',
      settle: 'Foyda solishtiruvi', settleDesc: 'Foyda tafsilotlari',
      feedbackAgent: 'Fikrni ko‘rib chiqish', feedbackAgentDesc: 'Hudud fikrlari',
      team: 'Jamoa a’zolari', teamDesc: 'A’zolar va rol huquqlari',
      ordersProviderDesc: 'Jamoa buyurtmalari',
      templatesProvider: 'Shablonlar', templatesProviderDesc: 'Shablon yaratish va e’lon qilish',
      works: 'Ishlar', worksDesc: 'Ishlarni saqlash',
      qualificationProviderDesc: 'Jamoa malaka hujjatlari',
    },
  },
};

/** 删除已存在的顶层 member 块（幂等重跑） */
function stripMemberBlock(text) {
  // 匹配 `,\n  "member": {` 到与之配对的收尾 `  },` 或 `  }`（顶层键仅一层缩进）
  const startIdx = text.search(/\n\s{2}"member"\s*:\s*\{/);
  if (startIdx === -1) return text;
  // 从 startIdx 起做括号配平，找到 member 对象的结束位置
  let i = text.indexOf('{', startIdx);
  let depth = 0;
  for (; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  let end = i + 1;
  // 吞掉尾随逗号（若 member 不是最后一个键）
  if (text[end] === ',') end += 1;
  // 吞掉前导逗号（member 前一个键的结尾逗号）
  let begin = startIdx;
  const before = text.slice(0, begin).replace(/\s+$/, '');
  if (before.endsWith(',')) begin = before.length - 1;
  return text.slice(0, begin) + text.slice(end);
}

for (const [lang, dict] of Object.entries(TRANSLATIONS)) {
  const file = path.join(DIR, lang, 'common.json');
  if (!fs.existsSync(file)) {
    console.log(`skip (missing): ${lang}`);
    continue;
  }
  let text = fs.readFileSync(file, 'utf8');
  text = stripMemberBlock(text);
  const json = JSON.parse(text);
  const block = JSON.stringify(dict, null, 2)
    .split('\n')
    .map((line, idx) => (idx === 0 ? line : `  ${line}`))
    .join('\n');
  const trimmed = text.replace(/\s+$/, '');
  const out = `${trimmed.slice(0, trimmed.lastIndexOf('}')).replace(/,\s*$/, '')},\n  "member": ${block}\n}\n`;
  // 自检：必须仍是合法 JSON，且顶层键完整
  const parsed = JSON.parse(out);
  const missing = Object.keys(json).filter((k) => !(k in parsed));
  if (missing.length) throw new Error(`${lang} 丢失顶层键: ${missing.join(',')}`);
  if (!parsed.member || !parsed.member.waiting) throw new Error(`${lang} member 块写入失败`);
  fs.writeFileSync(file, out, 'utf8');
  console.log(`ok: ${lang} (${Object.keys(dict).length} groups)`);
}
