import type { ResourceProps } from '@refinedev/core';
import { t } from '../i18n/t';
import type { ReactNode } from 'react';
import {
  AppstoreOutlined,
  DashboardOutlined,
  EnvironmentOutlined,
  ApartmentOutlined,
  ShopOutlined,
  TeamOutlined,
  FileImageOutlined,
  ShoppingOutlined,
  WalletOutlined,
  TransactionOutlined,
  CommentOutlined,
  NotificationOutlined,
  SafetyOutlined,
  SettingOutlined,
  UserOutlined,
  IdcardOutlined,
  HomeOutlined,
  StarOutlined,
  FileTextOutlined,
  BellOutlined,
  CalendarOutlined,
  DollarOutlined,
  FileDoneOutlined,
  FileProtectOutlined,
  BankOutlined,
  GiftOutlined,
  UserAddOutlined,
  FontSizeOutlined,
  DeleteOutlined,
  ProfileOutlined,
  UnorderedListOutlined,
  GroupOutlined,
  // ── IA-17 图标—语义映射补充（消除视角内图标复用冲突，见 docs §7 IA-17 映射表）──
  NodeIndexOutlined, // 流转中心（workflow 枢纽，四视角统一）
  HistoryOutlined, // 操作日志（审计历史）
  AlertOutlined, // 红线词库（违规内容告警）
  AccountBookOutlined, // 结算总览 / 账单明细（账本）
  PictureOutlined, // 模板审核（模板缩略图）
  CustomerServiceOutlined, // 我的客户（客户关系）
  ThunderboltOutlined, // AI 接入（平台设置 · AI 润色接入）
  TagsOutlined, // 用户画像标签字典（平台设置 · 画像口径唯一真源）
  BookOutlined, // 字典管理（平台设置 · 部门/角色/岗位/键值对统一入口）
  SafetyCertificateOutlined, // 代理商·资格申请（自身域，区别于辖区资质审核的 SafetyOutlined）
} from '@ant-design/icons';
import type { LayerKey } from './permGroups';

/**
 * 四层资源注册（实测：97 项可渲染菜单 + 4 个视角根 = 101 条 resource；详见 IA-2 / docs/庆柬云_...IA优化开发文档_v1.md）。
 * 2026-10-27：下线 `admin/finance`（无 list 的死资源，D1），故由 97 → 96、视角根由 5 → 4。
 * - resource.name 即 dataProvider 拼接的 /api 路径（与后端端点一致）
 * - meta.layer  决定视角投影（侧栏按当前视角渲染）
 * - meta.group  侧栏分组标签
 * - meta.icon / meta.badgeKey 角标（待办数语义键）
 * - meta.home   该层首页路由（视角切换落点）
 *
 * ── 命名与分组铁律（见 docs/请柬云Teklip_多角色工作台菜单项规范化命名与分组优化开发文档_v2.md）──
 * 1. `name` 是菜单稳定标识，**永不因展示名变更而重建**；改名只动 meta.label + i18n `menu.*`。
 * 2. `meta.group` 是 MenuGroupKey 枚举引用，不是可路由父菜单；顺序由 GROUP_ORDER 决定。
 * 3. 权限编码 `<域>:<动作>` 不从菜单名推导（见 accessControlProvider.permFor / auth.service.getAccess）。
 *
 * ── ⚠️ 前端路由前缀 ≠ 服务端 API 前缀（N5 登记）──
 * 服务商层菜单/路由前缀是 `sp/*`，但服务端 API 前缀是 `api/provider/*`。
 * 已知例外（新增服务商资源时必须显式登记，不要假设 name 等于 API 路径）：
 *   - `sp/team`   → 读写均走 `api/provider/team`（accessControlProvider 已双写兼容）
 *   - `sp/roles`  → 员工岗位/权限配置同样走 `api/provider/team`
 * 其余 `sp/*` 资源走 `api/{name}`（如 `sp/income` → `api/sp/income`）。
 */

/**
 * 侧栏角标语义键。
 * 原型 .mi 的角标是「菜单名 + 该菜单待办数」，数字必须来自真实业务统计，
 * 故此处只声明语义，具体数值由 GET /api/console/badges 按角色作用域下发。
 *
 * 关键契约：每个数字都是对应业务的【新增的待处理（pending）子集】，绝不统计全表记录数。
 * 例如提现审核只数待打款、模板审核只数待审、服务评价/业务反馈只数各自未关闭工单、通知公告只数待审公告。
 */
export type BadgeKey =
  | 'providerReview' // 服务商入驻审核：资质待审(PENDING)的服务商数（待处理子集）
  | 'withdrawals' // 提现审核：待打款(pending)的提现申请数（待处理子集）
  | 'templates' // 模板审核：待审(PENDING)的模板数（待处理子集）
  | 'feedback' // 服务商/代理商/用户视角·评价反馈：未关闭(待处理)的工单数（待处理子集，非全表）
  | 'serviceReviews' // 总台·服务评价：未关闭的「好评感谢/投诉」工单数（PRAISE+COMPLAINT，待处理子集）
  | 'businessFeedback' // 总台·业务反馈：未关闭的「建议/咨询/申诉/售后/其他」工单数（待处理子集）
  | 'messages' // 总台·通知公告：待审核(PENDING)的公告数（待处理子集）
  | 'orders' // 订单处理：已支付待履约(paid)的订单数（服务商待处理子集）
  | 'noticeUnread' // 用户视角·通知公告：本人可见、已发布、未读(无回执)的公告数
  | 'messagePending' // 用户视角·业务消息：本人可见、已发布、未读(无回执)的业务消息数（待处理子集）
  | 'feedbackPending' // 用户视角·我的反馈：本人发起、未关闭的工单数（待回复子集）
  | 'joinPending' // 服务商/代理商·入团管理：本组织收到的「加入团队」在途(PENDING)申请数
  | 'joinPendingAll' // 总台·入团管理：全平台跨组织「加入团队」在途(PENDING)申请总数（治理监察台角标）
  // ── 代理商视角新增角标语义键（v2 红线闸口 + 辖区治理）──
  | 'onboarding' // 代理商·入驻审批：辖区待初审/复审的入驻申请数
  | 'qualification' // 代理商·资质审核：辖区资质待审数
  | 'templateReview' // 代理商·模板审核：本辖区待审(PENDING)模板数（仅 regionPath，区别于总台 templates）
  // 总台·作品审核：全平台待审作品数（D2 新增）。与 templateReview 分离——后者是「代理商辖区」口径，
  // 在 ADMIN 视角恒为 0，曾导致总台「作品审核」角标永远不显示。
  | 'workReview'
  | 'serviceReview' // 代理商·服务审核：本辖区待审(REVIEW_PENDING)服务/作品数
  | 'agentComplaints' // 代理商·意见反馈：辖区待处理投诉/建议工单数
  | 'withdrawReview' // 代理商·提现初审：辖区服务商提现待初审(pending)数
  | 'investPending' // 代理商·招商申请：辖区招商新申请数
  | 'flowPending' // 流转中心：当前视角「待处理」工单数（ADMIN/AGENT=handled 谓词；SP/USER=我发起的未终态）
  | 'agentMessages'; // 代理商·业务消息：待处理业务消息数（区别于总台 messages）

/**
 * 侧栏分组键。
 * 2026-09-01 调整：
 *  - 总台「消息中心」分组（message）统一承载 通知公告 / 服务评价 / 业务反馈 三菜单；
 *    （历史：曾名为「评价与反馈」分组，2026-11-23 更名并对齐全平台命名规范）
 *  - 「系统」分组更名为「系统设置」；
 *  - 「区域管理」由「总览与治理」移入「系统设置」。
 * 2026-09-09 调整（用户视角原型还原）：
 *  - 用户视角按原型 MENU.user 分为 交易中心 / 评价与反馈 / 消息中心 / 个人中心 四组。
 * 分组标题走 i18n `group.<key>`，见 GROUP_LABEL。
 */
export type MenuGroupKey =
  | 'overview'
  | 'ops'
  | 'finance'
  | 'feedback'
  | 'system'
  // ── 用户视角四组（原型 MENU.user）──
  | 'trade'
  | 'message'
  | 'personal'
  | 'resourcecenter' // 资源中心（代理商图库入口；用户图库已并入请柬事务中心）
  // ── 请柬事务中心（§18：与 web 端 USER_CENTER_NAV 同名的独立一级分组）──
  | 'invitationcenter' // 我的图库 / 我的请柬 / 名单模板 / 我的社交圈 / 宾客名单 / 批量生成（用户视角专属，对齐 web 端六项）
  // ── 服务商视角七组（原型 MENU.provider）──
  | 'databoard'
  | 'orderfulfill'
  | 'servicecontent'
  | 'qualification'
  | 'teamsetting'
  // ── 代理商视角新增四组（v2 标准化：辖区治理 + 红线把关）──
  | 'providersupervise' // 辖区治理（代理商监督簇）
  | 'contentreview' // 内容审核（红线把关核心，独立成组）
  | 'regionops' // 辖区运营
  | 'recruit' // 招商拓展（代理商专有拓客）
  | 'contract' // 合同中枢（总台治理专属分组）
  // ── 批量请柬（§16.4 触发 B：服务商侧栏「请柬营销」分组）──
  | 'invitation'
  | 'recycle' // 回收站（僵尸用户，侧栏最底部）
  | 'org'; // 主体管理（代理商 / 服务商 / 用户 / 僵尸用户）

/** 侧栏自上而下的分组展示顺序（不依赖 resources 声明顺序） */
export const GROUP_ORDER: MenuGroupKey[] = [
  'overview',
  'databoard',
  // ── 代理商视角四组（紧跟数据看板，相对顺序：辖区治理 → 内容审核 → 辖区运营 → 招商拓展）──
  'providersupervise',
  // ── 主体管理（ADMIN 专属：代理商 / 服务商 / 用户 / 僵尸用户，IA-3 新增）──
  'org',
  'contentreview',
  // ── 总台：内容审核 → 运营监管(ops) → 招商拓展（原 recruit 在 ops 前，现 ops 上提）──
  'ops',
  'regionops',
  'recruit',
  // ── 用户视角分组顺序对齐 web 端 USER_CENTER_NAV：交易中心 → 请柬事务中心 ──
  'trade',
  'resourcecenter',
  'invitationcenter',
  'orderfulfill',
  'servicecontent',
  // ── 批量请柬：插在「服务与内容」之后（§16.4 触发 B：SP 侧栏「请柬营销」）──
  'invitation',
  'qualification',
  'finance',
  // ── 总台治理专属：合同中枢（财务中心之后、消息中心之前）──
  'contract',
  'feedback',
  'message',
  'teamsetting',
  'personal',
  'system',
  'recycle',
];

/** 分组默认标题（中文）；其余语言由 i18n `group.<key>` 覆盖，缺失时回退到此处 */
export const GROUP_LABEL: Record<MenuGroupKey, string> = {
  overview: '总览与治理',
  // ── 主体管理（IA-3 新增：代理商 / 服务商 / 用户 / 僵尸用户）──
  org: '主体管理',
  ops: '运营监管',
  finance: '财务中心',
  feedback: '评价与反馈',
  // ── 系统设置分组更名为「平台设置」（IA-14 补：原「系统设置」组名与组内菜单 admin/settings「系统设置」**同名**，
  //    违反 R3「组名 ≠ 组内项名」；组名改为抽象域词「平台设置」，项名「系统设置」保留不变）──
  system: '平台设置',
  trade: '交易中心',
  message: '消息中心',
  personal: '个人中心',
  // ── 资源中心（用户/代理商图库与作品入口）──
  resourcecenter: '资源中心',
  // ── 请柬事务中心（独立一级分组，名称与 web 端 USER_CENTER_NAV 分组同名）──
  // ⚠️ N3 双键同展示名：invitationcenter（用户视角）与下方 invitation（服务商）默认标题**必须保持一致**，
  //    改一处必须同步另一处；两键不会出现在同一层，但 i18n group.* 也需同步改 6 个语言包。
  invitationcenter: '请柬事务中心',
  // ── 服务商视角七组（原型 MENU.provider）──
  databoard: '数据看板',
  orderfulfill: '订单履约',
  servicecontent: '服务与内容',
  // ── 批量请柬（服务商代客/自营：名单管理 + 生成任务）──
  // ⚠️ N3 双键同展示名：与上方 invitationcenter 同标题，改一处必须同步另一处。
  invitation: '请柬事务中心',
  qualification: '资质中心',
  teamsetting: '工作台设置',
  // ── 代理商视角四组（v2）──
  providersupervise: '辖区治理',
  contentreview: '内容审核',
  regionops: '辖区运营',
  recruit: '招商拓展',
  // ── 总台治理专属分组 ──
  contract: '合同中枢',
  // ── 回收站（侧栏最底部）──
  recycle: '回收站',
};

export interface ResourceMeta {
  label: string;
  layer: LayerKey;
  group?: MenuGroupKey;
  icon?: ReactNode;
  /** 角标语义键；未声明则该菜单不显示角标 */
  badgeKey?: BadgeKey;
  home?: string;
  /** 细粒度权限 action 覆盖（见 accessControlProvider.permFor） */
  action?: string;
}

const META = (
  label: string,
  layer: LayerKey,
  extra: Partial<ResourceMeta> = {},
): ResourceMeta => ({ label, layer, ...extra });

export const resources: ResourceProps[] = [
  // ===================== 管理总台（ADMIN · 实测 28 项）=====================
  {
    name: 'admin/console',
    meta: META('管理总台', 'console', { icon: <AppstoreOutlined />, home: '/admin/dashboard' }),
  },
  {
    name: 'admin/dashboard',
    list: '/admin/dashboard',
    meta: META('经营总览', 'console', { group: 'overview', icon: <DashboardOutlined /> }),
  },
  // ── 我的图库（总台自身图库，ungrouped 枢纽位）：与用户/服务商/代理商三视角同一页面，
  //    不传 layer 即 ADMIN 自身账号数据；补齐「四视角图库行为与图标一致」中的总台一项。──
  {
    name: 'admin/gallery',
    list: '/admin/gallery',
    meta: META('我的图库', 'console', { icon: <FileImageOutlined /> }),
  },
  {
    name: 'admin/agents',
    list: '/admin/agents',
    create: '/admin/agents/create',
    edit: '/admin/agents/edit/:id',
    meta: META('代理商管理', 'console', { group: 'org', icon: <ApartmentOutlined /> }),
  },
  {
    name: 'admin/provider-review',
    list: '/admin/provider-review',
    meta: META('服务商管理', 'console', { group: 'org', icon: <ShopOutlined />, badgeKey: 'providerReview' }),
  },
  {
    name: 'admin/users',
    list: '/admin/users',
    show: '/admin/users/show/:id',
    edit: '/admin/users/edit/:id',
    meta: META('用户管理', 'console', { group: 'org', icon: <TeamOutlined /> }),
  },
  {
    // 僵尸用户（归入「主体管理」org 组末位）：从用户管理删除的用户先回收至此，可激活恢复或彻底删除。
    // 仅具备 user:delete 权限的管理员可见（侧栏由 LayerSider 经 useCan 门控）。
    name: 'admin/zombie-users',
    list: '/admin/zombie-users',
    show: '/admin/zombie-users/show/:id',
    meta: META('僵尸用户', 'console', { group: 'org', icon: <DeleteOutlined /> }),
  },
  {
    name: 'admin/templates',
    list: '/admin/templates',
    meta: META('模板审核', 'console', { group: 'contentreview', icon: <PictureOutlined />, badgeKey: 'templates' }),
  },
  {
    name: 'admin/orders',
    list: '/admin/orders',
    // 订单管理归入「财务中心」= 交易与财务聚合（目标树 §3.1「交易与财务(6: 订单/钱包总览/提现审核/结算总览/分账费率/平台合同)」）；
    // 原 group 'ops' 移除后 0 成员自动不渲染（A3 单元素分组归零，ops 键保留不删）。
    meta: META('订单管理', 'console', { group: 'finance', icon: <ShoppingOutlined /> }),
  },
  // ⚠️ D1：原此处注册过「admin/finance」（财务中心，无 list → LayerSider 永不渲染，属死资源），
  //    已在本次规范化中删除。总台「财务中心」分组标题由 group.finance 提供，删除无运行期副作用。
  {
    name: 'admin/wallets',
    list: '/admin/wallets',
    meta: META('钱包总览', 'console', { group: 'finance', icon: <WalletOutlined /> }),
  },
  {
    name: 'admin/withdrawals',
    list: '/admin/withdrawals',
    meta: META('提现审核', 'console', { group: 'finance', icon: <TransactionOutlined />, badgeKey: 'withdrawals' }),
  },
  // 消息中心分组（全平台统一命名）：总台三菜单 = 通知公告 / 服务评价 / 业务反馈。
  // 2026-11-23：原「评价与反馈」分组更名并复用 message 分组键（其余视角 feedback 分组保持不变）；
  // 原「评价与反馈中心」按工单类型拆为「服务评价」(PRAISE/COMPLAINT) 与「业务反馈」(其余类型)。
  {
    name: 'admin/messages',
    list: '/admin/messages',
    meta: META('通知公告', 'console', { group: 'message', icon: <NotificationOutlined />, badgeKey: 'messages' }),
  },
  {
    name: 'admin/service-evaluations',
    list: '/admin/service-evaluations',
    meta: META('服务评价', 'console', { group: 'message', icon: <StarOutlined />, badgeKey: 'serviceReviews' }),
  },
  {
    name: 'admin/business-feedback',
    list: '/admin/business-feedback',
    meta: META('业务反馈', 'console', { group: 'message', icon: <CommentOutlined />, badgeKey: 'businessFeedback' }),
  },
  // 入驻审批台（总台 ADMIN）：用户「入驻」资格升级隧道的两阶段审核（IA-6：group 由 ops → recruit，归入「招商拓展」首位）
  {
    name: 'admin/qualifications',
    list: '/admin/qualifications',
    meta: META('入驻审批', 'console', { group: 'recruit', icon: <FileDoneOutlined /> }),
  },
  // 流转中心（总台 ADMIN）：多层角色交互流转状态机的编排留痕与统一入口（T31）
  // list 带 ?view=handled —— ADMIN/AGENT 是受理方，默认应收件箱（handled）而非「我发起的」。
  // ⚠️ list 含 query 时，LayerSider.isActivePath / LayerHeader 当前项判定已做去 query 处理（否则选中态失效）。
  {
    name: 'admin/flow-tickets',
    list: '/admin/flow-tickets?view=handled',
    meta: META('流转中心', 'console', { icon: <NodeIndexOutlined />, badgeKey: 'flowPending' }),
  },
  {
    name: 'admin/regions',
    list: '/regions',
    meta: META('区域管理', 'console', { group: 'system', icon: <EnvironmentOutlined /> }),
  },
  // ── 入团管理（总台治理视角）：跨组织全量「加入团队」申请监察台 ──
  // 原置于「工作台设置」独立分组；该分组仅承载此一项、对总台已无意义，
  // 本轮迁移至「平台设置」分组、置于「角色与权限」之上（与 SP/AGENT 视角的 teamsetting 分组解耦）。
  {
    name: 'admin/team',
    list: '/admin/team',
    meta: META('入团管理', 'console', { group: 'system', icon: <TeamOutlined />, badgeKey: 'joinPendingAll' }),
  },
  {
    name: 'admin/roles',
    list: '/admin/roles',
    meta: META('员工管理', 'console', { group: 'system', icon: <SafetyOutlined /> }),
  },
  {
    name: 'account/profile',
    list: '/account/profile',
    meta: META('账户详情', 'console', { group: 'system', icon: <IdcardOutlined /> }),
  },
  {
    name: 'admin/settings',
    list: '/admin/settings',
    meta: META('系统设置', 'console', { group: 'system', icon: <SettingOutlined /> }),
  },
  // ── 用户画像标签字典（平台设置组）：四视角画像口径的唯一真源，ADMIN 维护。
  //    仅维护字典本身；用户勾选值采集与「用户画像」板块后置（见 docs/用户画像-总台字典与口径先行策略.md）。──
  {
    name: 'admin/profile-tags',
    list: '/admin/profile-tags',
    meta: META('用户画像标签字典', 'console', { group: 'system', icon: <TagsOutlined /> }),
  },
  // ── 字典管理（平台设置组）：部门名称 / 角色名称 / 岗位名称 / 键值对，同一入口多 Tab，ADMIN 维护。──
  {
    name: 'admin/platform-dicts',
    list: '/admin/platform-dicts',
    meta: META('字典管理', 'console', { group: 'system', icon: <BookOutlined /> }),
  },
  // ── 组织与权限治理（阶段二~四）：岗位字典 / 角色模板 / 组织部门 ──
  {
    name: 'admin/org-posts',
    list: '/admin/org-posts',
    meta: META('岗位管理', 'console', { group: 'system', icon: <TagsOutlined /> }),
  },
  {
    name: 'admin/role-templates',
    list: '/admin/role-templates',
    meta: META('角色管理', 'console', { group: 'system', icon: <SafetyCertificateOutlined /> }),
  },
  {
    name: 'admin/org-depts',
    list: '/admin/org-depts',
    meta: META('部门管理', 'console', { group: 'system', icon: <ApartmentOutlined /> }),
  },
  {
    name: 'admin/ai-providers',
    list: '/admin/ai-providers',
    meta: META('AI接入', 'console', { group: 'system', icon: <ThunderboltOutlined /> }),
  },
  {
    name: 'admin/fonts',
    list: '/admin/fonts',
    meta: META('字体管理', 'console', { group: 'system', icon: <FontSizeOutlined /> }),
  },
  {
    name: 'admin/placeholders',
    list: '/admin/placeholders',
    meta: META('占位符管理', 'console', { group: 'system', icon: <ProfileOutlined /> }),
  },
  {
    name: 'admin/audit-logs',
    list: '/admin/audit-logs',
    meta: META('操作日志', 'console', { group: 'system', icon: <HistoryOutlined /> }),
  },
  {
    name: 'admin/redline-words',
    list: '/admin/redline-words',
    meta: META('红线词库', 'console', { group: 'contentreview', icon: <AlertOutlined /> }),
  },
  // ── 内容审核（总台全量 oversight）：服务审核 / 作品审核（占位期「该功能即将上线」）──
  {
    name: 'admin/service-review',
    list: '/admin/service-review',
    meta: META('服务审核', 'console', { group: 'contentreview', icon: <AppstoreOutlined />, badgeKey: 'serviceReview' }),
  },
  {
    name: 'admin/work-review',
    list: '/admin/work-review',
    // D2：角标改为独立语义键 workReview（全平台待审作品数）。原用 templateReview，
    // 该键仅按代理商辖区口径统计，ADMIN 视角恒为 0，导致总台作品审核角标从不显示。
    meta: META('作品审核', 'console', { group: 'contentreview', icon: <FileTextOutlined />, badgeKey: 'workReview' }),
  },
  // ── 招商拓展（总台全量 oversight）：招商申请 / 意向池 ──
  {
    name: 'admin/invest',
    list: '/admin/invest',
    meta: META('招商申请', 'console', { group: 'recruit', icon: <UserAddOutlined />, badgeKey: 'investPending' }),
  },
  {
    name: 'admin/pool',
    list: '/admin/pool',
    meta: META('意向池', 'console', { group: 'recruit', icon: <BankOutlined /> }),
  },
  // ── 财务中心：结算总览 / 分账费率 ──
  {
    name: 'admin/settle',
    list: '/admin/settle',
    meta: META('结算总览', 'console', { group: 'finance', icon: <AccountBookOutlined /> }),
  },
  {
    name: 'admin/fee-config',
    list: '/admin/fee-config',
    meta: META('分账费率', 'console', { group: 'finance', icon: <DollarOutlined /> }),
  },
  // ── 平台合同管理（IA-4：由 contract 组并入 finance 末位；contract 键保留不删，空置自动不渲染）──
  {
    name: 'admin/contracts',
    list: '/admin/contracts',
    meta: META('平台合同管理', 'console', { group: 'finance', icon: <FileProtectOutlined /> }),
  },

  // ===================== 代理商中心（AGENT · 8 组 实测 23 项）=====================
  {
    name: 'agent/center',
    meta: META('代理商中心', 'agent', { icon: <ApartmentOutlined />, home: '/agent/dashboard' }),
  },
  // ── 数据看板 ──
  {
    name: 'agent/dashboard',
    list: '/agent/dashboard',
    meta: META('经营概览', 'agent', { group: 'databoard', icon: <DashboardOutlined /> }),
  },
  // 流转中心（代理商视角）：与总台同一路由 /admin/flow-tickets，服务端按 REGION 作用域收敛，
  // 只呈现辖区可见工单；本项仅解决「深链落地后侧栏无当前项」的可见性问题（决策 E）。
  // list 带 ?view=handled —— AGENT 是受理方（实测 initiated=0 / handled=20），默认应收件箱。
  // 位置：置于代理商视角 ungrouped 首项（枢纽位置顶，渲染于所有分组之前）。
  {
    name: 'agent/flow-tickets',
    list: '/admin/flow-tickets?view=handled',
    meta: META('流转中心', 'agent', { icon: <NodeIndexOutlined />, badgeKey: 'flowPending' }),
  },
  // ── 我的图库：代理商自有图库，IA-10 去单元素组 → 置为枢纽位（ungrouped，渲染于分组之前）──
  {
    name: 'agent/gallery',
    list: '/agent/gallery',
    meta: META('我的图库', 'agent', { icon: <FileImageOutlined /> }),
  },
  // ── 辖区服务商（代理商监督簇）──
  {
    name: 'agent/providers',
    list: '/agent/providers',
    meta: META('辖区服务商', 'agent', { group: 'providersupervise', icon: <ShopOutlined />, badgeKey: 'providerReview' }),
  },
  {
    name: 'agent/apply',
    list: '/agent/apply',
    meta: META('入驻审批', 'agent', { group: 'providersupervise', icon: <FileDoneOutlined />, badgeKey: 'onboarding' }),
  },
  {
    name: 'agent/qualification',
    list: '/agent/qualification',
    meta: META('资质审核', 'agent', { group: 'providersupervise', icon: <SafetyOutlined />, badgeKey: 'qualification' }),
  },
  {
    name: 'agent/contract',
    list: '/agent/contract',
    meta: META('合同管理', 'agent', { group: 'providersupervise', icon: <FileProtectOutlined /> }),
  },
  // ── 资质中心（代理商自身域 SELF，与「辖区治理」审别人严格分离）──
  // 对标服务商视角 group='qualification'：主体资质 / 业务申请 / 资格申请 / 代理协议，
  // 数据恒取登录者本人（req.user.id），不按 regionPath 收敛，ADMIN 视察走 ?subject=。
  // ⚠️ name 为稳定标识，与「资质审核 agent/qualification」「辖区合同 agent/contract」互不复用。
  {
    name: 'agent/qualification-profile',
    list: '/agent/qualification-profile',
    meta: META(t('menu.agent.qualificationProfile', '主体资质'), 'agent', { group: 'qualification', icon: <IdcardOutlined /> }),
  },
  {
    name: 'agent/business-apply',
    list: '/agent/business-apply',
    meta: META(t('menu.agent.businessApply', '业务申请'), 'agent', { group: 'qualification', icon: <FileDoneOutlined /> }),
  },
  {
    name: 'agent/role-apply',
    list: '/agent/role-apply',
    meta: META(t('menu.agent.roleApply', '资格申请'), 'agent', { group: 'qualification', icon: <SafetyCertificateOutlined /> }),
  },
  {
    name: 'agent/agency-contract',
    list: '/agent/agency-contract',
    meta: META(t('menu.agent.agencyContract', '代理协议'), 'agent', { group: 'qualification', icon: <FileProtectOutlined /> }),
  },
  // ── 内容审核（v2 红线把关核心，独立成组）──
  {
    name: 'agent/template-review',
    list: '/agent/template-review',
    meta: META('模板审核', 'agent', { group: 'contentreview', icon: <PictureOutlined />, badgeKey: 'templateReview' }),
  },
  {
    name: 'agent/service-review',
    list: '/agent/service-review',
    meta: META('服务审核', 'agent', { group: 'contentreview', icon: <AppstoreOutlined />, badgeKey: 'serviceReview' }),
  },
  // ── 辖区运营 ──
  {
    name: 'agent/users',
    list: '/agent/users',
    meta: META('用户', 'agent', { group: 'regionops', icon: <UserOutlined /> }),
  },
  {
    name: 'agent/orders',
    list: '/agent/orders',
    meta: META('订单', 'agent', { group: 'regionops', icon: <ShoppingOutlined /> }),
  },
  {
    name: 'agent/feedback',
    list: '/agent/feedback',
    meta: META('服务评价', 'agent', { group: 'regionops', icon: <StarOutlined />, badgeKey: 'feedback' }),
  },
  {
    name: 'agent/complaints',
    list: '/agent/complaints',
    meta: META('意见反馈', 'agent', { group: 'regionops', icon: <FileTextOutlined />, badgeKey: 'agentComplaints' }),
  },
  // ── 招商拓展（代理商专有）──
  {
    name: 'agent/invest',
    list: '/agent/invest',
    meta: META('招商申请', 'agent', { group: 'recruit', icon: <UserAddOutlined />, badgeKey: 'investPending' }),
  },
  {
    name: 'agent/pool',
    list: '/agent/pool',
    meta: META('意向池', 'agent', { group: 'recruit', icon: <BankOutlined /> }),
  },
  // ── 财务中心 ──
  {
    name: 'agent/wallet-own',
    list: '/agent/wallet-own',
    meta: META(t('menu.agent.walletOwn'), 'agent', { group: 'finance', icon: <WalletOutlined /> }),
  },
  {
    name: 'agent/settle',
    list: '/agent/settle',
    meta: META('结算总览', 'agent', { group: 'finance', icon: <AccountBookOutlined /> }),
  },
  {
    name: 'agent/withdraw-review',
    list: '/agent/withdraw-review',
    meta: META('提现初审', 'agent', { group: 'finance', icon: <DollarOutlined />, badgeKey: 'withdrawReview' }),
  },
  // ── 消息中心 ──
  {
    name: 'agent/notices',
    list: '/agent/notices',
    meta: META('通知公告', 'agent', { group: 'message', icon: <NotificationOutlined />, badgeKey: 'noticeUnread' }),
  },
  {
    name: 'agent/messages',
    list: '/agent/messages',
    meta: META('业务消息', 'agent', { group: 'message', icon: <BellOutlined />, badgeKey: 'agentMessages' }),
  },
  // ── 工作台设置（2026-09-23：与服务商侧完全对齐，拆为「入团管理」+「员工角色」）──
  {
    name: 'agent/team',
    list: '/agent/team',
    meta: META('入团管理', 'agent', { group: 'teamsetting', icon: <TeamOutlined />, badgeKey: 'joinPending' }),
  },
  {
    name: 'agent/roles',
    list: '/agent/roles',
    meta: META('员工管理', 'agent', { group: 'teamsetting', icon: <SafetyOutlined /> }),
  },
  // ── 组织与权限治理（v1.2 分层嵌入）：岗位字典(只读) / 角色模板 / 组织部门 / 操作日志(只读) ──
  //    组织级治理属拥有者能力：不在 MEMBER_MENU_PERMS 登记 → 成员侧 fail-closed 不可见。
  {
    name: 'agent/org-posts',
    list: '/agent/org-posts',
    meta: META('岗位管理', 'agent', { group: 'teamsetting', icon: <TagsOutlined /> }),
  },
  {
    name: 'agent/role-templates',
    list: '/agent/role-templates',
    meta: META('角色管理', 'agent', { group: 'teamsetting', icon: <SafetyCertificateOutlined /> }),
  },
  {
    name: 'agent/org-depts',
    list: '/agent/org-depts',
    meta: META('部门管理', 'agent', { group: 'teamsetting', icon: <ApartmentOutlined /> }),
  },
  {
    name: 'agent/org-audit',
    list: '/agent/org-audit',
    meta: META('操作日志', 'agent', { group: 'teamsetting', icon: <HistoryOutlined /> }),
  },
  {
    name: 'account/profile-agent',
    list: '/account/profile',
    meta: META('账户详情', 'agent', { group: 'teamsetting', icon: <IdcardOutlined /> }),
  },

  // ===================== 服务商中心（SERVICE_PROVIDER · 8 组 实测 27 项）=====================
  {
    name: 'sp/center',
    meta: META('服务商中心', 'provider', { icon: <ShopOutlined />, home: '/sp/studio' }),
  },
  // 流转中心（服务商 SP 视角）：与总台同一路由 /admin/flow-tickets，服务端按 SELF 作用域收敛。
  // 刻意**不带** ?view=handled —— SP 无受理席位，`viewPredicate(SP,'handled')` 走 handlerId 恒为空集
  //（2026-10-30 实测：SP initiated=8 / handled=0），强指 handled 会落成空列表；
  // SP 的流转口径是「我发起的入驻 / 资质 / 合同 / 提现」，故默认落到 initiated（= 不传 view）。
  // 位置：置于服务商视角 ungrouped 首项（枢纽位置顶，渲染于所有分组之前）。
  {
    name: 'sp/flow-tickets',
    list: '/admin/flow-tickets',
    meta: META('流转中心', 'provider', { icon: <NodeIndexOutlined />, badgeKey: 'flowPending' }),
  },
  // ── 我的工作台（顶层项，不归入任何分组：既是视角落点也是经营首页）──
  {
    name: 'sp/studio',
    list: '/sp/studio',
    meta: META('我的工作台', 'provider', { icon: <HomeOutlined /> }),
  },
  // ── 订单履约 ──
  {
    name: 'sp/orders',
    list: '/sp/orders',
    meta: META('我的订单', 'provider', { group: 'orderfulfill', icon: <ShoppingOutlined />, badgeKey: 'orders' }),
  },
  {
    name: 'sp/schedule',
    list: '/sp/schedule',
    meta: META('档期管理', 'provider', { group: 'orderfulfill', icon: <CalendarOutlined /> }),
  },
  // ── 服务与内容 ──
  // ⚠️ 2026-10-17 调整：「我的图库 / 作品管理」已迁出本组，归入下方「请柬事务中心」(invitation)，
  //    并按 web 端 USER_CENTER_NAV 的顺序与命名对齐（见 §18）。本组保留：我的客户 / 模板管理 / 服务管理。
  {
    name: 'sp/clients',
    list: '/sp/clients',
    meta: META('我的客户', 'provider', { group: 'orderfulfill', icon: <CustomerServiceOutlined /> }),
  },
  // ── 请柬事务中心（§16.4 触发 B：服务商侧栏，组名与 web 端 USER_CENTER_NAV 分组同名）──
  // ⚠️ 2026-10-17 与 web 端对齐（§18）：本组的**顺序与命名**严格镜像
  //    apps/web/src/user/shared.tsx USER_CENTER_NAV 的「请柬事务中心」五项：
  //        我的图库 → 我的请柬 → 名单模板 → 宾客名单 → 批量生成
  //    「我的图库 / 作品管理」由 servicecontent 迁入，后者按 web 端命名改为「我的请柬」。
  //    ⚠️ 只动 group + label：name / list 路由 / 页面 / 权限(action)一律不变。
  //    「营销分组」为服务商专有能力（web 端 USER_CENTER_NAV 无对应项），故排在五项之后。
  {
    name: 'sp/gallery',
    list: '/sp/gallery',
    meta: META('我的图库', 'provider', { group: 'invitation', icon: <FileImageOutlined /> }),
  },
  {
    name: 'sp/works',
    list: '/sp/works',
    meta: META('我的请柬', 'provider', { group: 'invitation', icon: <FileImageOutlined /> }),
  },
  {
    name: 'sp/invitations/fields',
    list: '/sp/invitations/fields',
    meta: META('名单模板', 'provider', { group: 'invitation', icon: <UnorderedListOutlined /> }),
  },
  {
    name: 'sp/invitations/lists',
    list: '/sp/invitations/lists',
    meta: META('宾客名单', 'provider', { group: 'invitation', icon: <UserAddOutlined /> }),
  },
  {
    name: 'sp/invitations/generate',
    list: '/sp/invitations/generate',
    meta: META('批量生成', 'provider', { group: 'invitation', icon: <FileTextOutlined /> }),
  },
  {
    name: 'sp/invitations/groups',
    list: '/sp/invitations/groups',
    meta: META('营销分组', 'provider', { group: 'invitation', icon: <GroupOutlined /> }),
  },
  {
    name: 'sp/recycle',
    list: '/sp/recycle',
    meta: META('回收站', 'provider', { group: 'invitation', icon: <DeleteOutlined /> }),
  },
  {
    name: 'sp/templates',
    list: '/sp/templates',
    meta: META('模板管理', 'provider', { group: 'servicecontent', icon: <AppstoreOutlined />, badgeKey: 'templates' }),
  },
  {
    name: 'sp/services',
    list: '/sp/services',
    meta: META('服务管理', 'provider', { group: 'servicecontent', icon: <ProfileOutlined /> }),
  },
  // ── 评价与反馈（与用户视角同组名，归并「我的评价 / 意见反馈」）──
  {
    name: 'sp/feedback',
    list: '/sp/feedback',
    // N1：原名「我的评价」→「服务评价」。本页是服务商【收到的】评价，与代理商 agent/feedback
    // 同语义；保留"我的"会与用户端「我的评价（我发出的评价）」混淆。name/路由/权限均未变更。
    meta: META('服务评价', 'provider', { group: 'feedback', icon: <StarOutlined /> }),
  },
  {
    name: 'sp/complaints',
    list: '/sp/complaints',
    meta: META('意见反馈', 'provider', { group: 'feedback', icon: <FileTextOutlined />, badgeKey: 'feedback' }),
  },
  // ── 资质中心 ──
  {
    name: 'sp/apply',
    list: '/sp/apply',
    meta: META('业务申请', 'provider', { group: 'qualification', icon: <FileDoneOutlined /> }),
  },
  {
    name: 'sp/qualification',
    list: '/sp/qualification',
    meta: META('资质管理', 'provider', { group: 'qualification', icon: <SafetyOutlined /> }),
  },
  // 资格申请（服务商视角，挂在「资质中心」）：与 web 端「资格申请」同构，
  // 新建申请仅两种：① 加入代理商团队（JOIN→代理商受理）② 成为代理商（SETTLE→总台审核），无服务商选项。
  {
    name: 'sp/qualification-apply',
    list: '/sp/qualification-apply',
    meta: META('资格申请', 'provider', { group: 'qualification', icon: <FileDoneOutlined /> }),
  },
  {
    name: 'sp/contract',
    list: '/sp/contract',
    meta: META('合同管理', 'provider', { group: 'qualification', icon: <FileProtectOutlined /> }),
  },
  // ── 财务中心（IA-9：顺序 我的钱包 → 提现记录 → 账单明细）──
  {
    name: 'sp/wallet',
    list: '/sp/wallet',
    meta: META('我的钱包', 'provider', { group: 'finance', icon: <WalletOutlined /> }),
  },
  {
    name: 'sp/withdraw',
    list: '/sp/withdraw',
    meta: META('提现记录', 'provider', { group: 'finance', icon: <DollarOutlined />, badgeKey: 'withdrawals' }),
  },
  {
    name: 'sp/income',
    list: '/sp/income',
    meta: META('账单明细', 'provider', { group: 'finance', icon: <AccountBookOutlined /> }),
  },
  // ── 消息中心 ──
  {
    name: 'sp/notices',
    list: '/sp/notices',
    meta: META('通知公告', 'provider', { group: 'message', icon: <NotificationOutlined />, badgeKey: 'noticeUnread' }),
  },
  {
    name: 'sp/messages',
    list: '/sp/messages',
    meta: META('业务消息', 'provider', { group: 'message', icon: <BellOutlined />, badgeKey: 'messagePending' }),
  },
  // ── 工作台设置（2026-09-23 拆分：「团队与角色」→「入团管理」+「员工角色」）──
  // 入团管理：引入按钮（web 端「入驻申请」加入隧道）→ 接收 / 拒绝
  {
    name: 'sp/team',
    list: '/sp/team',
    meta: META('入团管理', 'provider', { group: 'teamsetting', icon: <TeamOutlined />, badgeKey: 'joinPending' }),
  },
  // 员工角色：已组队成员的岗位 / 权限配置（仍走 provider/team API）
  {
    name: 'sp/roles',
    list: '/sp/roles',
    meta: META('员工管理', 'provider', { group: 'teamsetting', icon: <SafetyOutlined /> }),
  },
  // ── 组织与权限治理（v1.2 分层嵌入）：岗位字典(只读) / 角色模板 / 组织部门 / 操作日志(只读) ──
  {
    name: 'sp/org-posts',
    list: '/sp/org-posts',
    meta: META('岗位管理', 'provider', { group: 'teamsetting', icon: <TagsOutlined /> }),
  },
  {
    name: 'sp/role-templates',
    list: '/sp/role-templates',
    meta: META('角色管理', 'provider', { group: 'teamsetting', icon: <SafetyCertificateOutlined /> }),
  },
  {
    name: 'sp/org-depts',
    list: '/sp/org-depts',
    meta: META('部门管理', 'provider', { group: 'teamsetting', icon: <ApartmentOutlined /> }),
  },
  {
    name: 'sp/org-audit',
    list: '/sp/org-audit',
    meta: META('操作日志', 'provider', { group: 'teamsetting', icon: <HistoryOutlined /> }),
  },
  {
    name: 'account/profile-provider',
    list: '/account/profile',
    meta: META('账户详情', 'provider', { group: 'teamsetting', icon: <IdcardOutlined /> }),
  },

  // ===================== 用户视角（USER · 实测 19 项 · 原型 MENU.user 四组）=====================
  // 还原依据：docs/庆柬云 · 用户视角UI原型还原开发文档.md §三 + UI_Design/index.html MENU.user
  // 交易中心：我的工作台 / 我的服务商 / 我的订单
  // 评价与反馈：我的评价 / 我的反馈
  // 消息中心：通知公告 / 业务消息
  // 个人中心：我的钱包 / 优惠与权益 / 入驻申请 / 账户详情（与 web 端同序，2026-09-24 对齐）
  {
    name: 'user/center',
    meta: META('用户视角', 'user', { icon: <UserOutlined />, home: '/user/dashboard' }),
  },
  {
    name: 'user/dashboard',
    list: '/user/dashboard',
    meta: META('我的工作台', 'user', { group: 'trade', icon: <HomeOutlined /> }),
  },
  {
    name: 'user/providers',
    list: '/user/providers',
    meta: META('我的服务商', 'user', { group: 'trade', icon: <ShopOutlined /> }),
  },
  {
    name: 'user/orders',
    list: '/user/orders',
    meta: META('我的订单', 'user', { group: 'trade', icon: <ShoppingOutlined /> }),
  },
  {
    name: 'user/gallery',
    list: '/user/gallery',
    meta: META('我的图库', 'user', { group: 'invitationcenter', icon: <FileImageOutlined /> }),
  },
  {
    name: 'user/works',
    list: '/user/works',
    meta: META('我的请柬', 'user', { group: 'invitationcenter', icon: <FileImageOutlined /> }),
  },
  // ── 请柬事务中心（独立一级分组）：严格对齐 web 端 USER_CENTER_NAV 同名分组的三项 ──
  // 基准：apps/web/src/user/shared.tsx USER_CENTER_NAV
  // （顺序 我的图库 → 我的请柬 → 名单模板 → 我的社交圈 → 宾客名单 → 批量生成；资源中心已并入）
  // 「我的社交圈」2026-10-23 起由分组末项上移至「名单模板」与「宾客名单」之间（与 web 端同步）
  // 运营端已原生实现，不再 iframe 内嵌 web 端；路由路径与 web 端逐一对齐。
  {
    name: 'user/invitations/fields',
    list: '/user/invitations/fields',
    meta: META('名单模板', 'user', { group: 'invitationcenter', icon: <UnorderedListOutlined /> }),
  },
  {
    name: 'user/social-circles',
    list: '/user/social-circles',
    meta: META('我的社交圈', 'user', { group: 'invitationcenter', icon: <TeamOutlined /> }),
  },
  {
    name: 'user/invitations/lists',
    list: '/user/invitations/lists',
    meta: META('宾客名单', 'user', { group: 'invitationcenter', icon: <UserAddOutlined /> }),
  },
  {
    name: 'user/invitations/jobs',
    list: '/user/invitations/jobs',
    meta: META('批量生成', 'user', { group: 'invitationcenter', icon: <FileTextOutlined /> }),
  },
  {
    name: 'user/recycle',
    list: '/user/recycle',
    meta: META('回收站', 'user', { group: 'invitationcenter', icon: <DeleteOutlined /> }),
  },
  {
    name: 'user/reviews',
    list: '/user/reviews',
    meta: META('我的评价', 'user', { group: 'feedback', icon: <StarOutlined /> }),
  },
  {
    name: 'user/complaints',
    list: '/user/complaints',
    create: '/user/complaints/new',
    meta: META('我的反馈', 'user', { group: 'feedback', icon: <FileTextOutlined />, badgeKey: 'feedbackPending' }),
  },
  {
    name: 'user/notices',
    list: '/user/notices',
    meta: META('通知公告', 'user', { group: 'message', icon: <NotificationOutlined />, badgeKey: 'noticeUnread' }),
  },
  {
    name: 'user/messages',
    list: '/user/messages',
    meta: META('业务消息', 'user', { group: 'message', icon: <BellOutlined />, badgeKey: 'messagePending' }),
  },
  // 流转中心（用户视角）：与其余三视角同源同路由 /admin/flow-tickets，服务端按 SELF 作用域收敛。
  // 位置严格对齐 web 端 USER_CENTER_NAV（业务消息 → 流转中心 → 我的钱包），实现「web 端功能在运营端无差异映射」。
  // 刻意**不带** ?view=handled —— USER 无受理席位，viewPredicate 走 handlerId 恒为空集（同 SP 口径实测），
  // 强指 handled 会落成空列表；USER 的流转口径是「我发起的」，故默认落 initiated（= 不传 view）。
  {
    name: 'user/flow-tickets',
    list: '/admin/flow-tickets',
    meta: META('流转中心', 'user', { icon: <NodeIndexOutlined />, badgeKey: 'flowPending' }),
  },
  {
    name: 'user/wallet',
    list: '/user/wallet',
    meta: META('我的钱包', 'user', { group: 'personal', icon: <WalletOutlined /> }),
  },
  {
    name: 'user/coupons',
    list: '/user/coupons',
    meta: META('优惠与权益', 'user', { group: 'personal', icon: <GiftOutlined /> }),
  },
  // 资格申请：与 web 端个人中心分组对齐（2026-09-24 新增 —— JOIN 加入 / SETTLE 入驻双隧道）
  // 位置同 web 端：我的钱包 → 优惠与权益 → 资格申请 → 账户详情
  {
    name: 'user/apply',
    list: '/user/apply',
    meta: META('资格申请', 'user', { group: 'personal', icon: <FileDoneOutlined /> }),
  },
  {
    name: 'account/profile-user',
    list: '/account/profile',
    meta: META('账户详情', 'user', { group: 'personal', icon: <IdcardOutlined /> }),
  },
];

/** 各层首页路由（视角切换落点） */
export const LAYER_HOME: Record<LayerKey, string> = {
  console: '/admin/dashboard',
  agent: '/agent/dashboard',
  provider: '/sp/studio',
  user: '/user/dashboard',
};

/** 各层视角切换展示名 */
export const LAYER_LABEL: Record<LayerKey, string> = {
  console: '总台',
  agent: '代理商',
  provider: '服务商',
  user: '用户',
};
