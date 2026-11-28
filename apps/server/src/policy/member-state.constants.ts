/**
 * 会员状态 / 功能策略 —— 单一配置源（注册管线改造）
 *
 * 设计约束：
 *  - 会员状态用整型字段 User.memberState：0=PRE_ACTIVE 预备会员 / 1=ACTIVE 正式会员。
 *    不复用 status（账户启停闸门）、vipLevel（付费等级）、memberLevel（社交圈展示枚举）。
 *  - 所有有偿 / 高风险功能的判定**只在此清单登记**，业务接口禁止散落 memberState 判断；
 *    新增有偿功能只需加一行 FEATURE_CATALOG，全局守卫自动覆盖，杜绝「某接口遗漏拦截」。
 *  - 策略包含三个维度：角色 role / 会员状态 memberState / 身份认证材料状态 identityMaterialVerified。
 *  - OCR 的定位是「证件材料合法性与相关性校验」，不是实名认证，不含活体检测或人脸比对。
 */
import type { Role } from '../../prisma/prisma-client';

/** 整型会员状态（与 User.memberState 一一对应） */
export const MEMBER_STATE = {
  PRE_ACTIVE: 0,
  ACTIVE: 1,
} as const;

export type MemberStateCode = (typeof MEMBER_STATE)[keyof typeof MEMBER_STATE];

export const MEMBER_STATE_LABEL: Record<number, string> = {
  [MEMBER_STATE.PRE_ACTIVE]: '预备会员',
  [MEMBER_STATE.ACTIVE]: '正式会员',
};

/** 统一提示语（两端共用，不得改写；本轮随「完善个人资料」页下线改为指向账户详情编辑态） */
export const PRE_ACTIVE_MESSAGE =
  '你当前处于预备会员状态，无权使用此服务，请前往「账户详情」点击「编辑」完善资料，成为正式会员并申请相关权限后再试。';

export const IDENTITY_MATERIAL_MESSAGE =
  '该操作属于高风险功能，需要先完成身份证正反面证件材料的合法性校验。请前往「账户详情」点击「编辑」，在「身份认证资料」上传身份证正反面照片并完成校验后即可继续。';

/** 入团审批：申请方身份资料不全时的提示（简单弹窗红字文案） */
export const APPLICANT_IDENTITY_INCOMPLETE_MESSAGE =
  '申请方身份认证资料不全，需要认证资料合法性校验';

export const FEATURE_ROLE_MESSAGE = '当前角色无权使用该功能，请先申请相应权限后再试。';

/**
 * 引导路径（后端错误体 guide 与前端跳转共用）。
 * 2026-11-10：独立「完善个人资料」页已下线，唯一落点 = 账户详情；
 * 高风险材料引导带锚点，进入页面后自动展开身份认证资料编辑区。
 */
export const COMPLETE_PROFILE_PATH = '/user/account';
export const IDENTITY_SECTION_PATH = '/user/account#identity-material';

export interface FeatureRule {
  /** 功能标识（稳定键，前端展示层亦按此键禁用按钮） */
  key: string;
  label: string;
  /** 是否属于有偿功能（预备会员一律拦截） */
  paid: boolean;
  /** 是否属于高风险功能（正式会员还需身份材料通过校验） */
  highRisk: boolean;
  methods: string[];
  pattern: RegExp;
  /** 允许的角色；缺省表示所有已转正会员 */
  roles?: Role[];
  /**
   * 是否可由 UserFeatureGrant 动态解锁（业务审批通过后的经营许可）。
   * 🔴 仅覆盖「角色维度」的放行，不削弱会员状态与身份材料硬前置；
   *    仅标记经营类能力，资金类（WITHDRAW）永不标记。
   */
  grantable?: boolean;
}

/**
 * 配置化功能清单（验收要点 1 / 2 / 4）。
 * 匹配规则：按数组顺序取**第一个**命中的规则；常规浏览、资料完善、登录鉴权、公开读取均不在清单内。
 * 🔴 顺序敏感：更具体（尤其是 highRisk）的规则必须排在通用前缀规则之前，
 *    否则会被前缀规则先命中而降级（历史缺陷：`invitations/projects/:id/unlock-record`
 *    曾被 `BATCH_PROJECT` 抢先命中，失去高风险材料校验）。
 * 🔴 并列入口必须一并登记：同一业务能力在 web / 运营端若有多个端点，
 *    任一漏登都会形成「换个入口绕过策略层」的缺口（如服务商提现的 `/api/wallet/withdraw`
 *    与 `/api/provider/withdrawals`）。新增端点后须复跑 `scripts/_policy_catalog_check.py`。
 */
export const FEATURE_CATALOG: FeatureRule[] = [
  {
    key: 'SAVE_DESIGN', label: '保存设计稿', paid: true, highRisk: false,
    methods: ['POST', 'PUT', 'PATCH'], pattern: /^\/api\/projects(?:\/|$)/,
  },
  {
    key: 'RENDER_EXPORT', label: '渲染请柬作品', paid: true, highRisk: false,
    methods: ['POST'], pattern: /^\/api\/export\/(?:prepare|image|video)(?:\/|$)/,
  },
  // 解锁批量记录属于消耗额度的高风险动作：必须排在 BATCH_PROJECT 通用前缀之前
  {
    key: 'BATCH_UNLOCK_RECORD', label: '批量请柬解锁记录', paid: true, highRisk: true,
    methods: ['POST'], pattern: /^\/api\/invitations\/projects\/[^/]+\/unlock-record(?:\/|$)/,
  },
  {
    key: 'BATCH_PROJECT', label: '批量请柬项目', paid: true, highRisk: false,
    methods: ['POST', 'PUT', 'PATCH'], pattern: /^\/api\/invitations\/projects(?:\/|$)/,
  },
  {
    key: 'BATCH_RENDER', label: '批量渲染', paid: true, highRisk: true,
    methods: ['POST'],
    pattern: /^\/api\/invitations\/(?:batch-generate|jobs\/[^/]+\/resume|purchase)(?:\/|$)/,
  },
  {
    key: 'USE_TEMPLATE', label: '使用设计模板', paid: true, highRisk: false,
    methods: ['POST'], pattern: /^\/api\/templates\/[^/]+\/(?:use|purchase)(?:\/|$)/,
  },
  {
    key: 'PROVIDER_LISTING', label: '上架付费供给', paid: true, highRisk: true,
    methods: ['POST'], pattern: /^\/api\/templates(?:\/|$)/,
    roles: ['SERVICE_PROVIDER', 'ADMIN'],
    grantable: true, // 业务审批通过后，AGENT 可获上架能力（身份材料硬前置仍在）
  },
  {
    // web 端 /api/publish/:projectId 与运营端服务商视角的两个 publish 同源（PublishService），
    // 三者必须同一策略，不能只拦 web 入口。
    key: 'PUBLISH', label: '对外发布', paid: true, highRisk: true,
    methods: ['POST'],
    pattern: /^\/api\/(?:publish|provider\/(?:works|services)\/[^/]+\/publish)(?:\/|$)/,
    grantable: true,
  },
  {
    // /api/provider/withdrawals 与 /api/wallet/withdraw 是并列的两个服务商提现入口（资金语义一致）
    key: 'WITHDRAW', label: '资金结算/提现', paid: true, highRisk: true,
    methods: ['POST'],
    pattern: /^\/api\/(?:wallet\/withdraw|agent\/wallet-own\/withdraw|provider\/withdrawals)(?:\/|$)/,
    roles: ['SERVICE_PROVIDER', 'AGENT', 'ADMIN'],
  },
  {
    // 🔴 真正的「接单」= 订单履约动作（provider/orders/:id/action 的 action=accept）。
    //    历史缺陷：本规则曾把「入团申请审批」(team/join-applications/:id/accept) 也当作接单高风险，
    //    导致审批方（服务商自己）未验真时被误拦——但入团审批的风险对象是**申请方资料完整性**，
    //    应由业务层 acceptJoin 就地校验，不走本「校验登录者本人证件」的全局策略。
    key: 'ACCEPT_ORDER', label: '服务商或代理商接单', paid: true, highRisk: true,
    methods: ['PATCH'],
    pattern: /^\/api\/(?:agent|provider)\/orders\/[^/]+\/action(?:\/|$)/,
    roles: ['SERVICE_PROVIDER', 'AGENT', 'ADMIN'],
    grantable: true,
  },
  {
    key: 'PAID_ASSET', label: '付费素材分享', paid: true, highRisk: false,
    methods: ['POST'], pattern: /^\/api\/assets\/[^/]+\/share(?:\/|$)/,
    grantable: true,
  },
];

/** 转正必填项定义（身份认证资料**不在其中**） */
export interface RequiredFieldDef {
  field: string;
  section: 'basic' | 'security' | 'region';
  label: string;
}

/** 所有角色共同的转正必填项：基础数据 + 账号安全 + 归属与作用域。
 *  label 使用与界面一致的「纯字段标签名」（不再内嵌板块名），
 *  详情页保存提示直接按 label 以分号拼接，避免「所在地（归属与作用域）（归属（所在地）与作用域）」式重复。 */
export const COMMON_REQUIRED_FIELDS: RequiredFieldDef[] = [
  { field: 'nickname', section: 'basic', label: '昵称' },
  { field: 'phone', section: 'security', label: '绑定手机号' },
  { field: 'password', section: 'security', label: '登录密码' },
  { field: 'email', section: 'security', label: '安全邮箱' },
  { field: 'regionId', section: 'region', label: '所在省/市/区域' },
];

/** 按角色追加的转正必填项（服务商 / 代理商因经营与辖区需要额外资料） */
export const ROLE_REQUIRED_FIELDS: Record<Role, RequiredFieldDef[]> = {
  USER: [],
  SERVICE_PROVIDER: [
    { field: 'realName', section: 'basic', label: '真实姓名' },
    { field: 'contactAddress', section: 'region', label: '经营 / 通讯地址' },
  ],
  AGENT: [
    { field: 'realName', section: 'basic', label: '真实姓名' },
    { field: 'contactAddress', section: 'region', label: '经营 / 通讯地址' },
  ],
  ADMIN: [],
};

/** 高风险功能清单（由配置派生，供前端展示与后端策略共用） */
export const HIGH_RISK_FEATURE_KEYS = FEATURE_CATALOG.filter((f) => f.highRisk).map((f) => f.key);
