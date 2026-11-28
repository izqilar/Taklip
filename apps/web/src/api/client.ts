/**
 * API 客户端 — 封装与 NestJS 后端的 HTTP 通信。
 * 自动携带 JWT Authorization header。
 */

import type { BackgroundMusic, GuestFieldDef, PersonalizeFormatOptions } from '@h5design/core';
import {
  MEMBER_HOME_PATH,
  memberLandingPath,
  type GrantState,
  type MemberRelationLite,
} from '@h5design/core';
/** 社交圈视图类型（回收站 helper 的返回类型；纯类型依赖，运行时零引用） */
import type { CircleView, RecycleCircleItem } from '../user/socialCircleParts';

/**
 * 身份漂移守卫（静态引入安全：它对 client 只有「类型依赖」，运行时不反向引用，
 * 因此不存在 ESM 循环初始化问题；它与 client 之间的运行时公共依赖都在 ./session）。
 */
import {
  ROLE_MISMATCH_CODE,
  IDENTITY_CHANGED_MESSAGE,
  reportFromServerIdentity,
} from '../store/identityDrift';

const BASE_URL = ''; // 开发期走 vite proxy，生产期走 nginx 反代

/**
 * 结构化 API 错误：携带 HTTP 状态码与服务端消息，供上层按状态码给出精确文案
 *（例如 401=账号密码错误、429=限流、5xx=服务端异常），避免把所有失败都误报成「账号密码错误」。
 */
export class ApiError extends Error {
  statusCode: number;
  serverMessage?: string;
  /**
   * 服务端错误响应体（request() 非 2xx 时解析的 JSON 原样附上，如 402 额度不足的
   * { code: 'QUOTA_EXCEEDED', remaining, need }）。供上层按状态码 + 错误体精确处理
   * （典型：批量生成 402 时按 body.remaining 重算缺口引导购买）。
   * 仅新增可选字段，不影响既有调用方行为。
   */
  body?: unknown;
  constructor(statusCode: number, message: string, serverMessage?: string, body?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.serverMessage = serverMessage;
    this.body = body;
  }
}

export type UserRole = 'USER' | 'SERVICE_PROVIDER' | 'AGENT' | 'ADMIN';

/** 服务商复合服务子角色（User.serviceRoles 为 1..n 列表，仅 role=SERVICE_PROVIDER 时有意义） */
export type ServiceRole = 'DESIGN' | 'PHOTO' | 'VENUE' | 'FLORAL' | 'STEWARD' | 'PERFORM';

/** 入驻时可选服务类型（前端展示用；value 与后端 ServiceRole 枚举一一对应） */
export const SERVICE_ROLES: { value: ServiceRole; labelKey: string }[] = [
  { value: 'DESIGN', labelKey: 'common:providers.design.name' },
  { value: 'PHOTO', labelKey: 'common:providers.photo.name' },
  { value: 'VENUE', labelKey: 'common:providers.venue.name' },
  { value: 'FLORAL', labelKey: 'common:providers.floral.name' },
  { value: 'STEWARD', labelKey: 'common:providers.ritual.name' },
  { value: 'PERFORM', labelKey: 'common:providers.show.name' },
];

export interface UserInfo {
  id: string;
  phone: string | null;
  nickname: string | null;
  avatar: string | null;
  realName: string | null;
  bio: string | null;
  email: string | null;
  vipLevel: number;
  locale: string;
  role: UserRole;
  /** 服务商复合服务子角色（已审核通过） */
  serviceRoles: ServiceRole[];
  /** 服务商申请的额外子角色（正在审核中） */
  pendingServiceRoles?: ServiceRole[];
  /** 服务商资质审核状态（混合审核模型；仅 role=SERVICE_PROVIDER 时有意义） */
  providerStatus: 'PENDING' | 'APPROVED' | 'REJECTED' | null;
  /** 实名认证状态（顶栏账号胶囊「已实名/未实名」标签需要，登录响应带回） */
  realNameStatus?: 'PENDING' | 'APPROVED' | 'REJECTED' | null;
  /** 角色管理管线（P0）：代理商管辖区域 */
  regionId?: string | null;
  agentId?: string | null;
  regionPath?: string | null;
  /** 账户启停状态（ACTIVE / DISABLED） */
  status?: 'ACTIVE' | 'DISABLED';
  /** 微信 openid（第三方账号绑定占位：有值即视为已绑定微信） */
  wxOpenid?: string | null;
  /** 身份证号（实名认证；账户详情「身份认证资料」区块使用） */
  idCard?: string | null;
  /** 身份证人像面 / 国徽面影像 URL */
  idCardFront?: string | null;
  idCardBack?: string | null;
  /** 「身份认证资料」六字段 + 证件有效期（与业务申请表单「主体资质材料」共用同一份资料） */
  nation?: string | null;
  idCardBirthDate?: string | null;
  idCardAddress?: string | null;
  idCardExpire?: string | null;
  idCardLongTerm?: boolean;
  /**
   * 登录后应落地的工作台（服务端 ROLE_HOME 单一真值，登录/注册/刷新令牌均带回）。
   * origin 为逻辑端标识：web = 用户端(:5173)；admin = 运营端(:5174)。
   * 与本端一致时内部跳转，不一致时跨端桥接（?ticket= 一次性票据）。
   */
  home?: { origin: 'web' | 'admin'; path: string };
  /**
   * 登录响应随 user 下发的团队成员资格快照（服务端 loadStaffContext：仅 ACTIVE 成员）。
   * 供登录页「普通用户 / 管理员」单选路由判断：USER + 有效成员 = 入团用户，可进运营端。
   * 真正的准入以服务端运营端 authProvider + OrgAccessGuard 为准，此处仅作前端路由意图。
   */
  staff?: {
    sid?: string;
    orgType?: 'PROVIDER' | 'AGENT' | 'CONSOLE' | string;
    orgId?: string | null;
    staffRole?: string | null;
    dataScope?: string | null;
    funcPerms?: string[];
    accountStatus?: string;
  }[];
  /**
   * 入团用户身份改造 v2.1.0：唯一成员关系（含 PENDING）+ 逻辑授权态。
   * web 登录页「管理员」单选据此决定直达成员工作台 / 等待授权页（不再使用票据桥接）。
   */
  membership?: (MemberRelationLite & { sid?: string; staffRole?: string }) | null;
  grantState?: GrantState;
  /** 活动组织上下文（仅已授权成员；服务端 req.user.activeContext）+ 权限摘要快照 */
  activeContext?: {
    role?: string;
    sid: string;
    orgType: 'PROVIDER' | 'AGENT' | 'CONSOLE';
    orgId: string;
    staffRole: string;
    funcPerms: string[];
    dataScope: string;
    grantState: GrantState;
    accountStatus: string;
  } | null;
  /** —— 注册管线：整型会员状态 0=PRE_ACTIVE 预备会员 / 1=ACTIVE 正式会员 —— */
  memberState?: number;
  memberStateUpdatedAt?: string | null;
  stateVersion?: number;
  registrationRole?: UserRole | null;
  memberLevel?: 'PROVISIONAL' | 'FORMAL';
  /** 身份证「材料合法性校验」标记（不是实名认证） */
  identityMaterialVerified?: boolean;
  identityMaterialCheckStatus?: string | null;
  identityMaterialCheckMessage?: string | null;
  contactAddress?: string | null;
  gender?: string | null;
}

/** 统一策略层拒绝码：由 App 根的 PolicyDeniedNotice 统一展示与引导 */
export const POLICY_DENIED_CODES = new Set([
  'PRE_ACTIVE_RESTRICTED',
  'IDENTITY_MATERIAL_REQUIRED',
  'FEATURE_ROLE_FORBIDDEN',
]);

export interface AuthResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: UserInfo;
  /**
   * 登录后应落地的工作台（服务端 ROLE_HOME 单一真值，与 user 平级下发）。
   * authStore 会把它并入 user 后再落 localStorage，使刷新后仍可读。
   */
  home?: UserInfo['home'];
  /** 注册成功后统一为 0（预备会员），guide 指向「账户详情」唯一落点 */
  memberState?: number;
  guide?: string;
}

/** 转正缺失项（后端按角色计算，不含身份认证资料） */
export interface MissingField {
  field: string;
  section: string;
  sectionLabel: string;
  label: string;
}

/** 会员状态摘要（GET /api/user/member-state） */
export interface MemberStateSummary {
  memberState: number;
  memberStateLabel: string;
  memberStateUpdatedAt: string | null;
  stateVersion: number;
  role: UserRole;
  registrationRole: UserRole | null;
  identityMaterialVerified: boolean;
  identityMaterialCheckStatus: string | null;
  identityMaterialCheckMessage: string | null;
  missing: MissingField[];
  canActivate: boolean;
  /** 展示层能力矩阵：前端据此禁用按钮，最终拦截仍以后端为准 */
  capabilities: Record<string, boolean>;
  highRiskFeatureKeys: string[];
  guide: string;
}

/** 身份证人像面识别的六字段（账户详情「身份认证资料」自动填充 / 比对校验） */
export interface OcrRecognizedFields {
  name?: string;
  gender?: string;
  nation?: string;
  birthDate?: string;
  idNumber?: string;
  address?: string;
}

/** 账户详情「编辑」保存入参（原独立完善资料页逻辑已迁入） */
export interface CompleteProfilePayload {
  nickname?: string;
  realName?: string;
  bio?: string;
  avatar?: string;
  gender?: string;
  email?: string;
  newPassword?: string;
  regionId?: string;
  contactAddress?: string;
  idCard?: string;
  idCardFront?: string;
  idCardBack?: string;
  nation?: string;
  idCardBirthDate?: string;
  idCardAddress?: string;
  /** 「身份认证资料」有效期至 / 长期有效（与业务申请表单「主体资质材料」同表字段） */
  idCardExpire?: string;
  idCardLongTerm?: boolean;
}

export interface CompleteProfileResult {
  activated: boolean;
  saved: boolean;
  memberState: number;
  missing: MissingField[];
  errors: { field: string; message: string }[];
  message: string;
  membership: MemberStateSummary;
}

export interface VerifyMaterialPayload {
  frontKey: string;
  backKey: string;
  realName?: string;
  idCard?: string;
  /** 手填的其余四字段：与证件识别结果逐字段比对，不一致由服务端判 BLOCKED */
  gender?: string;
  nation?: string;
  birthDate?: string;
  address?: string;
  quality?: { blur?: boolean; glare?: boolean; cropped?: boolean; lowRes?: boolean };
  sample?: 'normal' | 'irrelevant' | 'mismatch' | 'low-confidence';
  recognized?: OcrRecognizedFields;
}

export interface VerifyMaterialResult {
  status: 'VERIFIED' | 'QUALITY_RETRY' | 'BLOCKED';
  verified: boolean;
  message: string;
  confidence: number;
  issues: string[];
  simulated: boolean;
  provider: string;
  recognized: OcrRecognizedFields | null;
  scope: string;
  guide: string;
  membership: MemberStateSummary;
}

export interface ProjectListItem {
  id: string;
  title: string;
  cover: string | null;
  status: 'draft' | 'published';
  version: number;
  createdAt: string;
  updatedAt: string;
  publishCode?: string | null;
  /** 完整作品 Schema（用于仪表盘缩略图渲染第一页） */
  schema: unknown;
  /** 批量生成期冻结标记：已被非 DRAFT 批量任务绑定为模板。
   *  列表据此在「编辑」时先弹编辑提示对话框（编辑 / 创建副本 / 取消）。 */
  frozen?: boolean;
}

export interface ProjectDetail extends ProjectListItem {
  schema: unknown;
}

export type TemplateStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'TAKEN_DOWN';

export interface TemplateListItem {
  id: string;
  name: string;
  category: string;
  tags: string[];
  cover: string | null;
  isOfficial: boolean;
  useCount: number;
  price: number;
  currency: string;
  schema: unknown;
}

/** 后端完整返回的模板对象（含作者、审核字段） */
export interface TemplateDetail {
  id: string;
  name: string;
  category: string;
  tags: string[];
  cover: string | null;
  schema: unknown;
  isOfficial: boolean;
  useCount: number;
  price: number;
  currency: string;
  authorId: string | null;
  status: TemplateStatus;
  reviewNote: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
  author?: {
    id: string;
    nickname: string | null;
    avatar: string | null;
    phone?: string | null;
  } | null;
}

/** 提交模板到审核队列的请求体 */
export interface CreateTemplateRequest {
  name: string;
  category: string;
  tags?: string[];
  schema: unknown;
  cover?: string;
  price?: number;
  currency?: string;
}

/** 审核决定 */
export type ReviewDecision = 'APPROVED' | 'REJECTED';

/** 审核请求体 */
export interface ReviewTemplateRequest {
  decision: ReviewDecision;
  reviewNote?: string;
}

/** 付费模板购买订单 */
export interface TemplateOrderInfo {
  id: string;
  buyerId: string;
  templateId: string;
  amount: number; // 实付金额（分）
  platformFee: number; // 平台抽成（分）
  designerIncome: number; // 服务商实得（分）
  status: string; // paid | refunded
  createdAt: string;
  template?: {
    name: string;
    cover: string | null;
    category: string;
    price: number;
    currency: string;
  } | null;
}

/** 服务商钱包 / 收益 */
export interface WalletInfo {
  id: string;
  providerId: string;
  balance: number; // 可提现余额（分）
  totalIncome: number; // 累计收入（分）
  withdrawn: number; // 已提现（分）
  updatedAt: string;
}

/** 提现记录 */
export interface WithdrawalInfo {
  id: string;
  providerId: string;
  walletId: string;
  amount: number; // 提现金额（分）
  currency: string;
  status: string; // pending | paid | failed
  createdAt: string;
  updatedAt: string;
}

/** 模板违规申诉 */
export interface AppealInfo {
  id: string;
  templateId: string;
  providerId: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  adminNote: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
  template?: {
    id: string;
    name: string;
    category: string;
    cover: string | null;
    status: string;
  } | null;
  provider?: {
    id: string;
    nickname: string | null;
    avatar: string | null;
    phone?: string | null;
  } | null;
}

/** 申诉审核决定 */
export type AppealDecision = 'approved' | 'rejected';

export interface PublishResult {
  id: string;
  title: string;
  status: string;
  publishCode: string;
  url: string;
}

export interface AssetItem {
  id: string;
  url: string;
  type: string;
  size: number;
  width: number | null;
  height: number | null;
  createdAt: string;
}

/* ── 批量请柬（名单 / 项目 / 任务）── 字段口径见规范 §9/§10 ── */
export interface GuestListRow {
  id: string;
  name: string;
  ownerType: string;
  clientId: string | null;
  recordCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface GuestRecordPage {
  listId: string;
  page: number;
  size: number;
  total: number;
  /** 名单字段定义（名单创建时快照的模板字段，如婚礼模板为 ext_husband/ext_wife）；服务人员名单弹窗据此渲染表头与取数 */
  columnDefs?: GuestFieldDef[];
  records: { id: string; seq: number; data: Record<string, string | null> }[];
}

export interface BatchProjectView {
  id: string;
  state: 'DRAFT' | 'LOCKED' | 'PAID';
  freeRendered: number;
  paidRendered: number;
  purchasedHeadcount: number;
  /** 免费赠样人次上限（C1：服务端常量 FREE_SAMPLE_CAP = 3，服务端恒返回） */
  freeSampleCap: number;
  totalRenderable: number;
  alreadyRendered: number;
  remaining: number;
  locked: boolean;
  /** 是否已永久绑定（首渲快照存在 = 不可仅用 state 判定，purchase 会将 state 置 PAID 但未绑定）；弹窗一次性与任务编号置灰以此为准 */
  bound?: boolean;
  /** 已购买的重渲染次数额度（item3 服务端新增，持久化） */
  purchasedRerender?: number;
  /** 所属宾客名单 id（projectView 恒返回；选中历史配对记录时据此拉名单记录做逐人预览） */
  listId?: string;
  /** 模板名（GET /invitations/projects 列表项新增，可选） */
  templateTitle?: string;
  /** 名单名（列表项新增，可选） */
  listName?: string;
  /** 配对数 = 渲染快照锁定 ∪ 勾选并集（列表项新增，可选） */
  pairCount?: number;
  /** cmv 任务编号（列表项新增，可选） */
  projectCode?: string;
}

export interface GuestSelectionView {
  projectId: string;
  listId: string;
  selectedRecordIds: string[];
}

export interface RenderJobRow {
  id: string;
  projectId: string;
  status: 'PENDING' | 'RUNNING' | 'SUCCESS' | 'FAILED' | 'PARTIAL';
  mode: 'FREE_SAMPLE' | 'PAID' | 'RERENDER';
  progress: number;
  total: number;
  error: string | null;
  createdAt: string;
}

/** 项目级逐人渲染状态（跨 job 聚合，§18.3） */
export interface ProjectResultRow {
  recordId: string;
  name: string | null;
  status: 'ok' | 'failed' | 'pending';
  url: string | null;
  error: string | null;
  /**
   * 该宾客「尚未渲染且已超出剩余额度」→ 需购买人次（后端 L1264 恒返回布尔值）。
   * 已渲染行 / 失败行恒为 false（失败行配额已回退，可续跑/重渲）。
   * UI 上须区别于 status:'failed'：paywalled 既无图也不是失败，不应复用失败态红色样式。
   */
  paywalled?: boolean;
  /** 该记录已被「重新生成」的次数（后端按历史 RERENDER job 推导，清理历史后归零） */
  rerenders?: number;
  /** 该记录对应的渲染任务名（'cmv'+时间戳），编辑弹窗回填与历史关联用（后端新增） */
  taskName?: string;
  /** 宾客字段名+值列表（编辑弹窗展示/回填用，后端新增） */
  fields?: { key: string; label: string; value: string }[];
  /** 原始 guestRecord.data（编辑弹窗表单初始值用，后端新增） */
  data?: Record<string, unknown>;
}

export interface ProjectResultsView {
  projectId: string;
  total: number;
  rerenderLimit?: number;
  results: ProjectResultRow[];
  /** 已修改记录 id 列表（编辑闸门，后端新增） */
  editedRecordIds?: string[];
  /** 修改记录上限（= 总记录数 × 10%，后端新增） */
  editLimit?: number;
  /** 已购买的重渲染次数额度（item3 服务端新增，持久化，已废弃：前端改以 remaining 为准） */
  purchasedRerender?: number;
  /**
   * 项目全局剩余可渲染额度（= freeSampleCap + purchasedHeadcount − 已渲染，
   * 与 projectView.remaining 同口径）。超限重渲与否的唯一真值：>0 则允许消耗额度继续生成。
   */
  remaining?: number;
}
export const RERENDER_LIMIT = 5;

/** 生成前变量匹配体检（D4 反转：含映射改指向，§2.5） */
export interface BindingHealth {
  projectId: string;
  templateId: string;
  listId: string;
  mapping: Record<string, string>;
  /** 模板变量视图（S5 新增） */
  vars: { key: string; name?: string | null; label: string; elementIds: string[]; isStandard?: boolean }[];
  /** 名单可用列（S5 新增，D 模式候选项） */
  candidates: { key: string; label: string }[];
  matched: { key: string; label: string; name?: string | null }[];
  missing: { key: string; label: string; name?: string | null; critical: boolean; remapTargets: string[] }[];
  emptyHits: { key: string; label: string; rows: number }[];
  unusedFields: { key: string; label: string }[];
  /** 字体覆盖体检（非阻断，琥珀色建议）：所选字体未覆盖实际数据字符 */
  fontCoverage: {
    elementId: string;
    fontFamily: string;
    bindingKey?: string;
    missingChars: string[];
    missingCodepoints: number[];
    affectedRecords: number;
    totalRecords: number;
    /** true=仅维吾尔文缺字，已由整段确定性回退处理（设计预期，非缺陷） */
    uyghurFallback?: boolean;
  }[];
  blocked: boolean;
  /** S5 新增：孤儿变量（模板有、名单无关） */
  orphaned: string[];
  /** S5 新增：被取代字段（旧映射指向已重命名的列） */
  superseded: string[];
}

/**
 * 令牌 / 本地用户快照的读写已迁到 ./session（单一真值源），
 * 这里统一再导出，保持既有 import 路径不变（authStore 等大量依赖此处的导出）。
 */
import {
  getToken,
  getStoredToken,
  getRefreshToken,
  getStoredUser,
  setStoredUser,
  setTokens,
  clearTokens,
} from './session';

export {
  getToken,
  getStoredToken,
  getRefreshToken,
  getStoredUser,
  setStoredUser,
  setTokens,
  clearTokens,
};

/** ------ ↑ 会话存储 ↓ 业务 API ------ */

/**
 * 用 refresh token 换取新的 access/refresh token。
 * 成功返回 true 并写入 localStorage；失败（无 refresh token / 已过期）返回 false。
 * 注意：这里用裸 fetch，避免与 request 内部的 401 逻辑形成递归。
 */
async function refreshAccessToken(): Promise<boolean> {
  const rt = getRefreshToken();
  if (!rt) return false;
  try {
    const res = await fetch(`${BASE_URL}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: rt }),
    });
    if (!res.ok) return false;
    const data = await res.json();
    if (!data?.accessToken) return false;
    setTokens(data.accessToken, data.refreshToken ?? rt);
    // home 与 user 平级下发；刷新令牌时若新响应带回则更新，否则沿用旧值（别把它抹掉）
    if (data.user) {
      setStoredUser(data.home ? { ...data.user, home: data.home } : { ...getStoredUser(), ...data.user });
    }
    return true;
  } catch {
    return false;
  }
}

// getStoredUser / setStoredUser 的实现已迁到 ./session（见文件顶部批量再导出）。

/** 运营端（管理后台）基址：跨端跳转统一从这里取，避免多处硬编码漂移 */
export const ADMIN_BASE = 'http://localhost:5174';

/**
 * 向服务端申请一次性跨端票据（需已登录）。
 * 用于把登录态从 Web 端安全带到运营端，避免把 JWT 明文放进 URL。
 * 失败返回 null（调用方应降级为不带登录态的跳转，让用户到对端重新登录）。
 */
export async function issueBridgeTicket(tokenOverride?: string): Promise<string | null> {
  // tokenOverride：登录成功但**尚未在本端落库**时（运营端角色走了 web 登录入口），
  // 用刚拿到的 token 直接申请票据，避免在 web 端写入运营端会话后再跳转。
  const token = tokenOverride ?? getStoredToken();
  if (!token) return null;
  try {
    const res = await fetch('/api/auth/ticket', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.ticket ?? null;
  } catch {
    return null;
  }
}

/**
 * 登录响应是否属于运营端角色（SERVICE_PROVIDER / AGENT / ADMIN）。
 *
 * 以服务端权威字段 `home.origin` 为准（`ROLE_HOME` 单一真值），role 兜底：
 * - home 缺失时按 role 判定，兼容旧后端；
 * - USER 一律 false；未知角色默认按终端用户处理，避免误伤。
 */
export function isConsoleLogin(
  home: { origin?: 'web' | 'admin' } | undefined,
  role: string | undefined,
): boolean {
  if (home?.origin) return home.origin === 'admin';
  return role === 'ADMIN' || role === 'AGENT' || role === 'SERVICE_PROVIDER';
}

/**
 * 运营端「各角色层独立工作台」落点表（web 端唯一真源，与服务端 ROLE_HOME 对齐）。
 *
 * 🔴 入团用户身份改造 v2.1.0（文档 §3.3 / M-01）：
 *  - 平台运营角色（ADMIN/AGENT/SERVICE_PROVIDER）→ 各自拥有者工作台；
 *  - 入团用户（USER + 成员）→ **成员工作台**（/admin/member、/agent/member、/sp/member），
 *    不落拥有者经营总览；未授权 / 待接收 → 等待授权页（零团队数据）。
 * 落点表与 `@h5design/core` 的 MEMBER_HOME_PATH 同一真源，禁止另行手写。
 */
export const CONSOLE_ROLE_HOME_PATH: Record<string, string> = {
  ADMIN: '/admin/dashboard',
  AGENT: '/agent/dashboard',
  SERVICE_PROVIDER: '/sp/studio',
};

/** 入团用户（USER + 团队成员）按「团队层级 orgType」落到对应**成员工作台** —— 无默认总台兜底 */
export const MEMBER_ORG_HOME_PATH: Record<string, string> = { ...MEMBER_HOME_PATH };

/** 兼容旧名（外部若有 import CONSOLE_HOME_PATH 不中断） */
export const CONSOLE_HOME_PATH: Record<string, string> = {
  ...CONSOLE_ROLE_HOME_PATH,
  ...MEMBER_ORG_HOME_PATH,
};

/**
 * 计算账号在运营端应直达的工作台路径（分层唯一出口）。
 *
 * - 平台运营角色（ADMIN/AGENT/SERVICE_PROVIDER）：按 role 精确落点；
 * - 入团用户（USER + 成员关系，含 PENDING）：由 `memberLandingPath` 唯一判定 ——
 *   ACTIVE+GRANTED → 对应层成员工作台；PENDING / UNSET / REVOKED → 等待授权页；
 * - 纯 USER / 未知角色：返回 null（不得进运营端）。
 */
export function consoleTargetPath(
  role: string | undefined,
  membership: MemberRelationLite | null | undefined,
  grantState?: GrantState | null,
): string | null {
  // ① 平台运营角色：按平台角色落点（各进各的独立工作台）
  if (role && role !== 'USER') return CONSOLE_ROLE_HOME_PATH[role] ?? null;
  // ② 入团用户：成员工作台 or 等待授权页（判定表来自共享包，杜绝前后端漂移）
  if (role === 'USER' && membership?.orgType) {
    return memberLandingPath(
      { orgType: membership.orgType, accountStatus: membership.accountStatus, grantState: membership.grantState },
      grantState ?? membership.grantState ?? null,
    );
  }
  // ③ 纯 USER / 无有效层级成员 / 未知角色：拒绝进入运营端
  return null;
}

/**
 * 构造运营端 URL。
 *
 * 🔴 文档 v2.1.0 D-05 / D-10 / M-12：新主流程**不再携带一次性票据**，
 * 「前往运营端」是纯链接 —— 运营端独立登录 + 上下文门禁。
 * 票据端点（/api/auth/ticket + /auth/exchange）保留兼容既有业务深链调用方，
 * `ticket` 参数仅为兼容旧调用签名，主流程不得传入。
 *
 * @param path   目标工作台路径（由 consoleTargetPath 计算）
 * @param ticket 兼容参数（业务深链可选；登录主流程禁止使用）
 */
export async function buildAdminUrl(path = '', ticket?: string | null): Promise<string> {
  const base = `${ADMIN_BASE}${path || '/login'}`;
  return ticket ? `${base}?ticket=${encodeURIComponent(ticket)}` : base;
}

/**
 * 认证入口端点判定。
 *
 * ⚠️ 这些端点返回的 401 属于**业务失败**（账号密码错误 / 账户被停用 / 重置令牌无效），
 *    不是「access token 过期」，因此**不得**进入「静默刷新令牌后重试」的管线。
 *
 * 历史缺陷（2026-10-30 定位）：登录端点的 401 走了刷新分支后，无论刷新成败都抛出
 * 一个**不带 body** 的通用 401，服务端的 `ACCOUNT_DISABLED` 错误码被整个吞掉，
 * 前端只能按状态码渲染成「登录失败，请检查手机号和密码」——把「账户已被停用」
 * 误报成「密码错误」，用户反复核对密码却永远登不进去。
 */
function isAuthEntryEndpoint(path: string): boolean {
  return (
    path.startsWith('/api/auth/login') ||
    path.startsWith('/api/auth/register') ||
    path.startsWith('/api/auth/forgot-password') ||
    path.startsWith('/api/auth/reset-password')
  );
}

async function request<T>(
  path: string,
  options?: RequestInit,
  _retry = false,
): Promise<T> {
  const url = `${BASE_URL}${path}`;
  const token = getToken();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options?.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const res = await fetch(url, {
    ...options,
    headers,
  });

  // 访问令牌过期（401）：尝试用 refresh token 静默刷新后重试一次，避免用户被静默登出
  // ⚠️ 认证入口端点不走此分支：其 401 是业务失败，重试既无意义又会吞掉服务端错误码（见 isAuthEntryEndpoint）
  if (res.status === 401 && !_retry && !isAuthEntryEndpoint(path)) {
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      return request<T>(path, options, true);
    }
    // 刷新也失败：清理整个会话（含 user_info），使 UI 登录态与存储一致
    clearTokens();
    localStorage.removeItem('user_info');
    throw new ApiError(401, 'API 401: 登录已失效，请重新登录', '登录已失效，请重新登录');
  }

  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);

    // 解析服务端业务消息（Nest 统一错误体形如 { statusCode, message }）
    let body: any = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = {};
    }
    const serverMessage =
      typeof body?.message === 'string'
        ? body.message
        : typeof body?.error === 'string'
          ? body.error
          : undefined;

    // ★ 账号资质变更（403 + code=ROLE_MISMATCH）：这是前端唯一的统一入口。
    // 服务端 RolesGuard 已在响应体回带当前权威身份，零额外请求即可比对本地快照；
    // 命中后由漂移守卫弹友好提示并安排「清登录态 → 跳登录页」，此处不再把原始错误抛给业务页。
    if (res.status === 403 && body?.code === ROLE_MISMATCH_CODE && body?.identity) {
      reportFromServerIdentity(body.identity);
      throw new Error(IDENTITY_CHANGED_MESSAGE);
    }

    // ★ 统一策略层拒绝（预备会员 / 身份材料缺失 / 角色权限）：由 App 根的
    //   PolicyDeniedNotice 统一展示服务端原文与引导跳转，业务页无需各自实现提示，
    //   保证「提示语 + 跳转路径」全站一致。仍抛 ApiError 供调用方追加局部处理。
    if (res.status === 403 && typeof body?.code === 'string' && POLICY_DENIED_CODES.has(body.code)) {
      // 记住被拦下的目标功能，转正 / 材料校验成功后可返回原目标
      try {
        sessionStorage.setItem('policy:next', window.location.pathname + window.location.search);
      } catch {
        /* 隐私模式下 sessionStorage 不可用，忽略 */
      }
      window.dispatchEvent(
        new CustomEvent('app:policy-denied', {
          detail: {
            code: body.code,
            message: typeof body.message === 'string' ? body.message : '',
            guide: typeof body.guide === 'string' ? body.guide : '/user/account',
            feature: body.feature,
          },
        }),
      );
    }

    // 结构化抛出：携带状态码与服务端消息，让上层（如登录页）按状态码给出精确文案，
    // 而不是把所有失败都误报成「账号或密码错误」。body 透出服务端错误体原文
    // （如 402 额度不足的 remaining），供「批量生成次数不足」场景按同口径缺口引导购买。
    throw new ApiError(res.status, `API ${res.status}: ${text}`, serverMessage, body);
  }

  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

/**
 * 带登录态的裸 fetch —— 供「需要自行处理响应体」的页面使用
 *（下载 Blob、FormData 上传、需要读自定义状态码/自定义错误体等场景）。
 *
 * ★ 铁律（P0 缺陷修复，2026-10-05）：任何打后端 `/api` 的请求都必须走
 *   `request()` 或本函数，**不得在页面里手搓 `Authorization` 头 + 裸 `fetch`**。
 *
 * 历史缺陷：`TemplateFieldDesignPage` / `GuestLists` / `GuestListEditor` 三个页面
 * 各自手搓 `authHeaders()` 后直接 `fetch()`，绕过了 `request()` 里的
 * 「401 → refresh token 静默续期 → 重试一次」管线。后果：
 *   - access token（TTL 2h）过期或被清掉时，这些页面的 GET/POST 直接拿到
 *     `401 {"message":"Unauthorized"}`，页面把服务端原文当业务错误抛给用户
 *     （「新建模板」保存时弹出 "Unauthorized"、配置无法保存）；
 *   - 而走 api client 的其它页面会静默续期、用户毫无感知 ⇒ 表现为「只有这个页面坏」。
 *
 * 本函数与 `request()` 共享同一条鉴权策略：注入 Authorization → 401 静默续期重试一次
 * → 续期也失败则清理会话并抛「登录已失效，请重新登录」（不再把原始 "Unauthorized" 暴露给用户）。
 * 注意：**不覆盖调用方显式提供的 header**（如 FormData 上传不得强设 Content-Type）。
 */
export async function authFetch(
  path: string,
  options: RequestInit = {},
  _retry = false,
): Promise<Response> {
  const headers = new Headers(options.headers);
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);

  const res = await fetch(`${BASE_URL}${path}`, { ...options, headers });

  // 访问令牌过期（401）：静默续期后重试一次，避免用户被静默登出
  if (res.status === 401 && !_retry) {
    const refreshed = await refreshAccessToken();
    if (refreshed) return authFetch(path, options, true);
    // 续期也失败（refresh token 缺失/过期）：清理整个会话，使 UI 登录态与存储一致
    clearTokens();
    localStorage.removeItem('user_info');
    throw new ApiError(401, 'API 401: 登录已失效，请重新登录', '登录已失效，请重新登录');
  }

  return res;
}

/**
 * 二进制响应请求（服务端导出图片/视频 / 打包下载）：带 JWT、返回 Blob，不做 JSON 解析。
 * 走 authFetch ⇒ 与 request() 同享「401 静默续期」策略（历史上这里也是裸 fetch，同样会 401）。
 */
async function requestBlob(path: string, body: unknown): Promise<Blob> {
  const res = await authFetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let msg = `请求失败 ${res.status}`;
    try {
      const j = await res.json();
      if (j?.message) msg = Array.isArray(j.message) ? j.message.join('; ') : j.message;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  return res.blob();
}

/** 二进制 GET 请求（如打包下载 Zip）：带 JWT、返回 Blob */
async function requestBlobGet(path: string): Promise<Blob> {
  const res = await authFetch(path, { method: 'GET' });
  if (!res.ok) {
    let msg = `请求失败 ${res.status}`;
    try {
      const j = await res.json();
      if (j?.message) msg = Array.isArray(j.message) ? j.message.join('; ') : j.message;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  return res.blob();
}

export const api = {
  // ── 认证 ──
  /**
   * 注册（注册管线改造）：role 三选一（USER / SERVICE_PROVIDER / AGENT）。
   * 三种角色注册成功后统一为「预备会员」，响应回带 memberState=0 与 guide=/user/account；
   * 兼容旧 intent 字段（user|provider|agent），同时提供时以 role 为准。
   */
  register: (
    phone: string,
    password: string,
    nickname?: string,
    extra?: {
      realName?: string;
      intent?: 'user' | 'provider' | 'agent';
      role?: 'USER' | 'SERVICE_PROVIDER' | 'AGENT';
    },
  ) =>
    request<AuthResponse>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ phone, password, nickname, ...(extra ?? {}) }),
    }),

  /**
   * 多方式登录（D6 显式 type）：type = phone | email | userId | username；account 为对应标识值。
   * 统一落点仍由服务端 ROLE_HOME 决定（home 字段），本端只做路由分发。
   */
  login: (type: string, account: string, password: string) =>
    request<AuthResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ type, account, password }),
    }),

  /** 忘记密码：提交任一登录标识，定位账户并发放重置凭证（D1 模拟送达会回带 devCode）
   *  simulated=true 表示当前为模拟送达模式（未接入真实 SMTP/SMS）：
   *  此时「没拿到 devCode」= 账户不存在或已停用，前端据此给出明确提示而非让用户空等。 */
  forgotPassword: (identifier: string) =>
    request<{ message: string; simulated?: boolean; devChannel?: 'email' | 'sms' | 'none'; devCode?: string }>('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ identifier }),
    }),

  /** 重置密码：凭重置令牌（邮件链接令牌 或 SMS 验证码）设置新密码 */
  resetPassword: (token: string, newPassword: string) =>
    request<{ message: string }>('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, newPassword }),
    }),

  /** 发起微信/QQ 扫码：返回 state 与二维码 URL（configured=false 表示服务端未配置开放平台资质） */
  qrStart: (provider: 'wechat' | 'qq') =>
    request<{ state: string; qrcodeUrl: string; configured: boolean }>(`/api/auth/${provider}/qr/start`, {
      method: 'POST',
    }),

  /** 轮询扫码状态；done 时一次性返回令牌 */
  qrStatus: (provider: 'wechat' | 'qq', state: string) =>
    request<{ status: 'pending' | 'scanned' | 'done' | 'expired'; token?: AuthResponse }>(`/api/auth/${provider}/qr/status?state=${encodeURIComponent(state)}`),

  /** 开发态模拟扫码（仅服务端非生产可用）：无开放平台资质时演练全流程 */
  qrDevScan: (provider: 'wechat' | 'qq', state: string, openid?: string) =>
    request<{ ok: boolean }>(`/api/auth/${provider}/qr/dev-scan`, {
      method: 'POST',
      body: JSON.stringify({ state, openid }),
    }),

  getMe: () =>
    request<UserInfo>('/api/auth/me', { method: 'POST' }),

  // ── 注册管线：会员状态 / 完善资料转正 / 身份材料合法性校验 ──
  /** 会员状态摘要 + 转正缺失项 + 展示层能力矩阵（转正成功后据此刷新权限） */
  getMemberState: () =>
    request<MemberStateSummary>('/api/user/member-state'),

  /** 保存「完善个人资料」：先暂存，再按角色校验必填项决定是否转正 */
  completeProfile: (dto: CompleteProfilePayload) =>
    request<CompleteProfileResult>('/api/user/profile/complete', {
      method: 'POST',
      body: JSON.stringify(dto),
    }),

  /**
   * 身份证正反面「材料合法性校验」（不是实名认证，不含活体/人脸比对）。
   * 质量不足返回 QUALITY_RETRY 可重试；无关图片或信息不一致返回 BLOCKED。
   */
  verifyIdentityMaterial: (dto: VerifyMaterialPayload) =>
    request<VerifyMaterialResult>('/api/user/identity-material/verify', {
      method: 'POST',
      body: JSON.stringify(dto),
    }),

  // 行政区划树复用代理商工作台段已有的 api.getRegionTree()（返回 RegionNode[]），避免重复定义。

  /**
   * 通用 GET —— 用于 /api/user/* 等尚未逐一封装的端点。
   * 自动拼接查询参数，并忽略 undefined / null / 空字符串（避免拼出 key=undefined）。
   */
  get: <T>(path: string, params?: Record<string, unknown>) => {
    const qs = params
      ? '?' +
        new URLSearchParams(
          Object.entries(params)
            .filter(([, v]) => v !== undefined && v !== null && v !== '')
            .map(([k, v]) => [k, String(v)]),
        ).toString()
      : '';
    return request<T>(`${path}${qs}`);
  },

  /** 通用 POST —— 用于 /api/user/* 等尚未逐一封装的端点 */
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'POST', body: JSON.stringify(body ?? {}) }),

  /** 通用 DELETE —— 用于撤回申请等尚未逐一封装的端点 */
  del: <T>(path: string) => request<T>(path, { method: 'DELETE' }),

  /** 字体目录（自定义 / 艺术字体），供编辑器字体选择器拉取 */
  // ⚠️ 必须走 `/api` 前缀：web 端 BASE_URL=''，vite 只代理 /api、/uploads、/public，
  // 写 `/fonts` 会打到 dev server 上拿到 index.html（JSON 解析失败被静默吞掉）。
  fonts: () => request<any[]>('/api/fonts'),

  /** 服务端导出准备：做字体授权判定并颁发一次性 token */
  exportPrepare: (projectId: string, source: 'draft' | 'published' = 'draft') =>
    request<{
      token: string;
      licensed: boolean;
      missing: string[];
      pageCount: number;
      width: number;
      height: number;
    }>('/api/export/prepare', {
      method: 'POST',
      body: JSON.stringify({ projectId, source }),
    }),

  /** 服务端导出图片（导出硬门槛：分辨率/水印由服务端按授权决定） */
  exportImage: (o: {
    token: string;
    page: number;
    mode: 'current' | 'all';
    format: 'png' | 'jpeg' | 'webp';
    filename?: string;
  }) => requestBlob('/api/export/image', o),

  /** 服务端导出视频（逐页截图 + ffmpeg 合成） */
  exportVideo: (o: { token: string; secondsPerPage?: number; filename?: string }) =>
    requestBlob('/api/export/video', o),

  /**
   * 申请入驻服务商（复合服务子角色多选）。
   * ⚠️ 语义变更：不再即时升级身份，仅提交资格申请进入两段审管线（代理商一审 → 总台终审）。
   * 返回资格申请（QualificationApplication）而非更新后的 UserInfo。
   */
  applyForProvider: (serviceRoles: ServiceRole[]) =>
    request<{ id: string; status: string; duplicated?: boolean }>('/api/auth/apply-provider', {
      method: 'POST',
      body: JSON.stringify({ serviceRoles }),
    }),

  // ⚠️ submitProviderReview 已随后端自批端点一并下线：资质审核改由总台终审落地，禁止自助通过。

  /** 已通过审核的服务商申请扩展业务（增加服务子角色，进入 pendingServiceRoles） */
  expandServices: (serviceRoles: ServiceRole[]) =>
    request<UserInfo>('/api/auth/provider/expand-services', {
      method: 'POST',
      body: JSON.stringify({ serviceRoles }),
    }),

  /** 管理员批准服务商的 pendingServiceRoles（仅 ADMIN） */
  approveServiceRoles: (userId: string) =>
    request<UserInfo>('/api/auth/provider/approve-services', {
      method: 'POST',
      body: JSON.stringify({ userId }),
    }),

  /** 更新账户资料（昵称 / 头像 / 手机 / 真实姓名 / 简介 / 邮箱 / 证件号 / 证件影像） */
  updateProfile: (dto: {
    nickname?: string;
    avatar?: string;
    phone?: string;
    realName?: string;
    bio?: string;
    email?: string;
    idCard?: string;
    idCardFront?: string;
    idCardBack?: string;
    /** 与账户详情「编辑」共用字段：性别 / 所在地 / 通讯地址 */
    gender?: string;
    regionId?: string;
    contactAddress?: string;
    /** 身份证人像面识别 / 手填的结构化字段 */
    nation?: string;
    idCardBirthDate?: string;
    idCardAddress?: string;
    /** 「身份认证资料」有效期至 / 长期有效 */
    idCardExpire?: string;
    idCardLongTerm?: boolean;
  }) =>
    request<UserInfo>('/api/auth/me', {
      method: 'PATCH',
      body: JSON.stringify(dto),
    }),

  /** 修改密码 */
  changePassword: (oldPassword: string, newPassword: string) =>
    request<UserInfo>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ oldPassword, newPassword }),
    }),

  // ── 作品 ──
  listProjects: () => request<ProjectListItem[]>('/api/projects'),

  getProject: (id: string) => request<ProjectDetail>(`/api/projects/${id}`),

  createProject: (title: string, templateId?: string) =>
    request<ProjectDetail>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ title, templateId }),
    }),

  /**
   * 创建副本：基于源作品当前有效内容（草稿优先）生成一件全新独立作品。
   * 冻结期作品「创建副本」按钮走此接口；返回的新作品未绑定任何批量任务，
   * 可正常编辑/保存/发布。标题由服务端加「副本」后缀。
   */
  copyProject: (id: string) =>
    request<ProjectDetail>(`/api/projects/${id}/copy`, { method: 'POST' }),

  updateProject: (
    id: string,
    data: { title?: string; schema?: unknown; status?: string; snapshot?: boolean },
  ) =>
    request<ProjectDetail>(`/api/projects/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  /**
   * 编辑器保存草稿（方案 A draft/live）—— 仅写 Project.draftSchema，不动线上 schema。
   * 与 updateProject（写 live schema + 版本号）区分：编辑器每次保存都走这里。
   */
  saveProjectDraft: (
    id: string,
    data: { title?: string; schema?: unknown; snapshot?: boolean },
  ) =>
    request<ProjectDetail>(`/api/projects/${id}/draft`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  /** 列出某作品的历史版本（按创建时间倒序） */
  listVersions: (projectId: string) =>
    request<{ id: string; createdAt: string }[]>(`/api/projects/${projectId}/versions`),

  /** 回滚到指定历史版本 */
  rollback: (projectId: string, versionId: string) =>
    request<ProjectDetail>(`/api/projects/${projectId}/versions/${versionId}/rollback`, {
      method: 'POST',
    }),

  deleteProject: (id: string) =>
    request<void>(`/api/projects/${id}`, { method: 'DELETE' }),

  // ── 数据看板 ──
  getStatsOverview: () =>
    request<{
      totalViews: number;
      totalProjects: number;
      publishedProjects: number;
      totalTemplates: number;
    }>('/api/stats/overview'),

  getStatsProjects: () =>
    request<
      {
        id: string;
        title: string;
        status: string;
        viewCount: number;
        publishCode: string | null;
        updatedAt: string;
      }[]
    >('/api/stats/projects'),

  // ── 模板 ──
  listTemplates: (category?: string, search?: string) =>
    request<TemplateListItem[]>(
      `/api/templates${category ? `?category=${category}` : ''}${search ? `${category ? '&' : '?'}search=${search}` : ''}`,
    ),

  getTemplate: (id: string) => request<{ id: string; name: string; schema: unknown }>(`/api/templates/${id}`),

  getTemplateCategories: () => request<string[]>('/api/templates/categories'),

  useTemplate: (templateId: string, title?: string) =>
    request<ProjectDetail>(`/api/templates/${templateId}/use`, {
      method: 'POST',
      body: JSON.stringify({ title }),
    }),

  /** 设计师：提交模板到审核队列（状态为 PENDING） */
  createTemplate: (data: CreateTemplateRequest) =>
    request<TemplateDetail>('/api/templates', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  /**
   * 沙盒→闸门桥接（阶段 D）：把「个人作品 Project」提交为「服务商模板 Template（PENDING）」，
   * 进入运营端审核队列。仅服务商可调用。
   */
  submitAsTemplate: (
    projectId: string,
    data: { name?: string; category?: string; tags?: string[]; price?: number; intro?: string; cover?: string },
  ) =>
    request<TemplateDetail>('/api/provider/from-project', {
      method: 'POST',
      body: JSON.stringify({ projectId, ...data }),
    }),

  /** 设计师：列出自己提交的模板 */
  listMyTemplates: () => request<TemplateDetail[]>('/api/templates/mine'),

  /** 设计师：删除自己的模板（仅服务商/管理员） */
  deleteTemplate: (id: string) =>
    request<{ ok: boolean }>(`/api/provider/services/${id}`, { method: 'DELETE' }),

  /** 管理员：获取待审核模板列表（含作者信息） */
  listPendingTemplates: () => request<TemplateDetail[]>('/api/templates/pending'),

  /** 管理员：审核模板（通过 / 驳回） */
  reviewTemplate: (templateId: string, decision: ReviewDecision, reviewNote?: string) =>
    request<TemplateDetail>(`/api/templates/${templateId}/review`, {
      method: 'PATCH',
      body: JSON.stringify({ decision, reviewNote }),
    }),

  /** 管理员：违规下架已通过的模板 */
  takedownTemplate: (templateId: string, reason: string) =>
    request<TemplateDetail>(`/api/templates/${templateId}/takedown`, {
      method: 'PATCH',
      body: JSON.stringify({ reason }),
    }),

  /** 设计师：对下架/驳回的模板提交申诉 */
  createAppeal: (templateId: string, reason: string) =>
    request<AppealInfo>(`/api/templates/${templateId}/appeal`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  /** 管理员：获取申诉列表（默认仅 pending） */
  listAppeals: (status?: string) =>
    request<AppealInfo[]>(`/api/templates/appeals${status ? `?status=${status}` : ''}`),

  /** 管理员：审核申诉（approve → 恢复上架；reject → 维持下架） */
  reviewAppeal: (appealId: string, decision: AppealDecision, adminNote?: string) =>
    request<AppealInfo>(`/api/templates/appeals/${appealId}/review`, {
      method: 'PATCH',
      body: JSON.stringify({ decision, adminNote }),
    }),

  /** 买家：购买付费模板（幂等，已购直接返回原订单） */
  purchaseTemplate: (templateId: string) =>
    request<TemplateOrderInfo>(`/api/templates/${templateId}/purchase`, {
      method: 'POST',
    }),

  // ── 订单 ──
  /** 买家：列出自己的购买订单 */
  listOrders: () => request<TemplateOrderInfo[]>('/api/orders'),

  // ── 钱包 / 收益 ──
  /** 服务商：获取自己的钱包 */
  getMyWallet: () => request<WalletInfo>('/api/wallet/mine'),

  /** 服务商：申请提现（amount 单位：分） */
  withdrawWallet: (amount: number) =>
    request<WithdrawalInfo>('/api/wallet/withdraw', {
      method: 'POST',
      body: JSON.stringify({ amount }),
    }),

  /** 服务商：提现记录列表 */
  listWithdrawals: () => request<WithdrawalInfo[]>('/api/wallet/withdrawals'),

  // ── 发布 ──
  publish: (projectId: string) =>
    request<PublishResult>(`/api/publish/${projectId}`, { method: 'POST' }),

  unpublish: (projectId: string) =>
    request<void>(`/api/publish/${projectId}`, { method: 'DELETE' }),

  getPublished: (publishCode: string) =>
    request<{ title: string; schema: unknown }>(`/api/p/${publishCode}`),

  // ── 健康检查 ──
  health: () => request<{ status: string; timestamp: string }>('/health'),

  // ── 素材 ──
  uploadAsset: (
    file: File,
    meta?: { width?: number; height?: number; derivedFrom?: string },
  ) => {
    const formData = new FormData();
    formData.append('file', file);
    const params = new URLSearchParams();
    if (meta?.width && meta.width > 0) params.set('width', String(Math.round(meta.width)));
    if (meta?.height && meta.height > 0) params.set('height', String(Math.round(meta.height)));
    // 图库图经编辑器选择器转存为公开 media 副本时回带源图库图 id，
    // 使副本可追溯（asset.derivedFrom），支撑「图库图被作品使用」的级联保护与「使用中 N」计数。
    if (meta?.derivedFrom) params.set('derivedFrom', meta.derivedFrom);
    const qs = params.toString();
    const token = getToken();
    const headers: Record<string, string> = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return fetch(`${BASE_URL}/api/assets/upload${qs ? `?${qs}` : ''}`, {
      method: 'POST',
      headers,
      body: formData,
    }).then(async (res) => {
      if (!res.ok) throw new Error(`Upload failed: ${res.status}`);
      return res.json() as Promise<AssetItem>;
    });
  },

  listAssets: (type?: string) =>
    request<AssetItem[]>(`/api/assets${type ? `?type=${type}` : ''}`),

  deleteAsset: (id: string) =>
    request<void>(`/api/assets/${id}`, { method: 'DELETE' }),

  /** 分享图片给其他对象（USER / SERVICE_PROVIDER / AGENT / PLATFORM） */
  shareAsset: (assetId: string, dto: { targetType: string; targetId?: string }) =>
    request<{
      id: string;
      assetId: string;
      targetType: string;
      targetId: string;
      ownerId: string;
      sharedAt: string;
      duplicated: boolean;
    }>('/api/assets/' + assetId + '/share', {
      method: 'POST',
      body: JSON.stringify(dto),
    }),

  /** 分享选对象：按 ID/手机号/姓名/昵称 检索用户（role: USER|SERVICE_PROVIDER|AGENT） */
  searchShareUsers: (q: string, role: string) =>
    request<
      Array<{
        id: string;
        realName?: string | null;
        nickname?: string | null;
        phoneMasked?: string | null;
        role?: string;
        providerStatus?: string | null;
      }>
    >('/api/social-circles/search-users?q=' + encodeURIComponent(q) + '&role=' + encodeURIComponent(role)),

  /**
   * 某张图的有效共享记录（序号由前端索引）。
   * 所有者调用返回该图全部有效共享（targetName=接收方名称）；
   * 接收方调用仅返回授权给本人且未被本人隐藏的记录（sharerName=分享方），用于「共享图片」溯源。
   */
  listAssetShares: (assetId: string) =>
    request<
      Array<{
        id: string;
        targetType: string;
        targetId: string;
        targetName: string;
        /** 分享方（图片所有者）：接收方溯源弹窗展示用 */
        sharerId?: string;
        sharerName?: string;
        sharedAt: string;
      }>
    >('/api/assets/' + assetId + '/shares'),

  /**
   * 撤销共享（分享方「删除共享」/ 接收方「删除共享图片」共用）。
   * 后端按主体分流：scope='owner' 表示全局失效（原始记录置 revokedAt）；
   * scope='self' 表示仅对本人隐藏（不影响分享方记录与其他接收方）。
   */
  revokeAssetShare: (shareId: string) =>
    request<{ id: string; revoked: boolean; scope?: 'owner' | 'self' }>(
      '/api/assets/shares/' + shareId,
      { method: 'DELETE' },
    ),

  // ── 背景音乐 ──
  /** 获取平台预置的系统背景音乐列表（公开接口） */
  getSystemMusic: () => request<BackgroundMusic[]>('/api/music/system'),

  // ── 批量请柬（名单导入与个性化渲染，§10 接口清单）──
  /** 名单列表（归属由后端按 ownerType/clientId 收窄，前端不自行拼租户条件） */
  listGuestLists: (params?: { ownerType?: string; clientId?: string }) => {
    const q = new URLSearchParams();
    if (params?.ownerType) q.set('ownerType', params.ownerType);
    if (params?.clientId) q.set('clientId', params.clientId);
    const s = q.toString();
    return request<GuestListRow[]>(`/api/guest-lists${s ? `?${s}` : ''}`);
  },

  /** 分页读取名单人员 */
  listGuestRecords: (listId: string, page = 1, size = 50) =>
    request<GuestRecordPage>(`/api/guest-lists/${listId}/records?page=${page}&size=${size}`),

  /**
   * 创建/复用批量渲染项目（模板 + 名单）。
   * `projectId` 可选：显式传入既有项目 id 时后端**强制复用**该项目（模板一致才复用，
   * 不一致回退常规路径且不抛错），用于「换名单 / 追加名单」场景 —— 否则按 (templateId, listId)
   * 命中才复用，换名单会新建项目导致已购人次作废。不传则行为与旧版逐字一致。
   */
  createBatchProject: (payload: {
    templateId: string;
    listId: string;
    projectId?: string;
    ownerType?: string;
    clientId?: string;
  }) =>
    request<BatchProjectView>('/api/invitations/projects', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  /** 购买渲染人次（提升批量请柬可渲染上限） */
  purchaseInvitation: (payload: { projectId: string; headcount: number }) =>
    request<BatchProjectView>('/api/invitations/purchase', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  /**
   * 解锁单条已达重渲上限的记录（小锁 / 行内「生成」→ 确认解锁）：
   * 消耗 1 个请柬币，把该记录渲染次数重置为满额 5 次，不触发渲染。
   * 402 QUOTA_EXCEEDED（body.remaining=0）→ 前端引导购买；409 NOT_AT_LIMIT → 无需解锁。
   */
  unlockInvitationRecord: (payload: { projectId: string; recordId: string }) =>
    request<BatchProjectView>(`/api/invitations/projects/${payload.projectId}/unlock-record`, {
      method: 'POST',
      body: JSON.stringify({ recordId: payload.recordId }),
    }),

  /** 读取项目状态与配额 */
  getBatchProject: (projectId: string) =>
    request<BatchProjectView>(`/api/invitations/projects/${projectId}`),

  /** 配对记录列表（projectView + templateTitle/listName/pairCount/projectCode，供 radio 选中操作对象） */
  listInvitationProjects: () => request<BatchProjectView[]>('/api/invitations/projects'),

  /** 读取当前勾选子集 */
  getGuestSelection: (projectId: string) =>
    request<GuestSelectionView>(`/api/invitations/projects/${projectId}/selection`),

  /** 保存勾选子集（有序）。返回「已锁定 ids ∪ 本次提交 ids」的并集，调用方须以响应体为准回写本地勾选 */
  setGuestSelection: (payload: {
    projectId: string;
    listId: string;
    selectedRecordIds: string[];
  }) =>
    request<{
      projectId: string;
      listId: string;
      selectedRecordIds: string[];
      count: number;
    }>(`/api/invitations/projects/${payload.projectId}/selection`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  /** 发起批量渲染（FREE_SAMPLE 首渲 / PAID 续渲 / RERENDER 重渲） */
  batchGenerate: (payload: {
    projectId: string;
    mode?: 'FREE_SAMPLE' | 'PAID' | 'RERENDER';
    targetRecordIds?: string[];
  }) =>
    request<{ jobId: string | null; total: number; status?: string; message?: string }>(
      '/api/invitations/batch-generate',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  /** 生成前变量匹配体检（D4 反转：含映射改指向） */
  getInvitationHealth: (projectId: string) =>
    request<BindingHealth>(`/api/invitations/projects/${projectId}/health`),

  /**
   * 占位符注册表（只读，供编辑器绑定）。
   * 返回全部 visible 占位符；编辑器按元素类型本地过滤。
   * 端点：`GET /api/console/placeholders`（任意已登录角色可读）。
   */
  listPlaceholders: () =>
    request<{ items: any[]; total: number }>('/api/console/placeholders'),

  /** 保存变量映射（D4 反转：variableMapping 持久化） */
  saveInvitationMapping: (projectId: string, mapping: Record<string, string>) =>
    request<{ projectId: string; variableMapping: Record<string, string> }>(
      `/api/invitations/projects/${projectId}/mapping`,
      { method: 'PUT', body: JSON.stringify({ mapping }) },
    ),

  /** 占位符地区格式化字典（只读）：datetime/address 的格式串，供逐人预览与导出同口径渲染 */
  getInvitationFormatContext: () =>
    request<PersonalizeFormatOptions>('/api/invitations/format-context'),

  /** 获取项目生成期画布元素（D 模式点选用，§2.5） */
  getProjectElements: (projectId: string) =>
    request<{
      projectId: string;
      templateId: string;
      previewSchema: unknown;
      elements: Array<{ id: string; type: string; pageIndex: number; text?: string; bindingKey?: string }>;
    }>(`/api/invitations/projects/${projectId}/elements`),

  /** 保存 D 模式元素级绑定（project.elementBindings，不回写模板，§2.5） */
  saveElementBindings: (
    projectId: string,
    elementBindings: Record<string, { key: string; name?: string; listField?: string }>,
  ) =>
    request<{ projectId: string; elementBindings: unknown }>(
      `/api/invitations/projects/${projectId}/element-bindings`,
      { method: 'PUT', body: JSON.stringify({ elementBindings }) },
    ),

  /** 渲染任务列表（进度 / 结果） */
  listInvitationJobs: (projectId?: string) =>
    request<RenderJobRow[]>(`/api/invitations/jobs${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`),

  /** 跨 job 聚合某项目的逐人渲染状态（按锁定快照顺序，§18.3） */
  projectResults: (projectId: string) =>
    request<ProjectResultsView>(`/api/invitations/projects/${projectId}/results`),

  /** 编辑单条宾客记录字段（POST /api/invitations/projects/:id/records/:recordId/edit） */
  editInvitationRecord: (projectId: string, recordId: string, data: Record<string, unknown>) =>
    request<{ ok: boolean; editedCount: number; editLimit: number }>(
      `/api/invitations/projects/${projectId}/records/${recordId}/edit`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data }),
      },
    ),

  /** 跨 job 按 ?recordIds= 子集（或不传=全部）打包 Zip（§18.4） */
  downloadProjectZip: (projectId: string, recordIds?: string[]) => {
    const q = recordIds?.length ? `?recordIds=${recordIds.join(',')}` : '';
    return requestBlobGet(`/api/invitations/projects/${projectId}/download${q}`);
  },

  /** 删除指定 recordIds 的生成记录（不退配额，§18.4） */
  deleteProjectResults: (payload: { projectId: string; recordIds: string[] }) =>
    request<void>(`/api/invitations/projects/${payload.projectId}/results`, {
      method: 'DELETE',
      body: JSON.stringify({ recordIds: payload.recordIds }),
    }),

  /**
   * 删除配对记录（2026-10-23）。
   * 草稿态（DRAFT）→ 物理彻底删除，不可恢复；已锁定/已付费态（LOCKED/PAID）→ 软删入通用回收站。
   * 响应 mode 供前端给不同成功提示。
   */
  deleteInvitationProject: (projectId: string) =>
    request<{ id: string; mode: 'purged' | 'recycled' }>(
      `/api/invitations/projects/${projectId}`,
      { method: 'DELETE' },
    ),

  /** 单条生成图鉴权下载（逐人预览，§18.3） */
  downloadJobFile: (jobId: string, recordId: string) =>
    requestBlobGet(`/api/invitations/jobs/${jobId}/files/${recordId}`),

  /** 断点续跑：仅重渲某 job 内失败/缺失的记录（T6） */
  resumeInvitationJob: (jobId: string) =>
    request<{ jobId: string; projectId: string; mode: string; total: number; resumedFrom: string }>(
      `/api/invitations/jobs/${jobId}/resume`,
      { method: 'POST', body: JSON.stringify({}) },
    ),

  // ── 代理商工作台（辖区内数据，依赖后端 DataScopeInterceptor 的 REGION 作用域）──
  /** 行政区划树（用于把 agent.regionPath 解析成「省/市/区」可读名） */
  getRegionTree: () => request<RegionNode[]>('/api/regions/tree'),

  /**
   * 辖区内用户/服务商列表（AGENT 调用会被后端按 regionPath 前缀自动收窄到辖区）。
   * 返回 { items, total, page, pageSize }，与 admin 端一致。
   */
  listAgentUsers: (role?: string, pageSize = 50) =>
    request<{ items: AgentUserRow[]; total: number; page: number; pageSize: number }>(
      `/api/admin/users${role ? `?role=${role}&pageSize=${pageSize}` : `?pageSize=${pageSize}`}`,
    ),

  /** 辖区内待审服务商资质（pendingServiceRoles 非空者，已按辖区收窄） */
  listAgentProviderReviews: () => request<AgentReviewRow[]>('/api/admin/provider-review'),

  /** 代理商批准服务商扩展业务（AGENT/ADMIN 均可） */
  approveProviderReview: (userId: string) =>
    request<AgentReviewRow>(`/api/admin/provider-review/${userId}/approve`, { method: 'POST' }),

  /** 代理商驳回服务商扩展业务 */
  rejectProviderReview: (userId: string) =>
    request<AgentReviewRow>(`/api/admin/provider-review/${userId}/reject`, { method: 'POST' }),

  // ── 服务商控制台（与「管理总台 · 服务商视角」共用同一批端点）──
  /** 我的工作台看板：钱包 / 订单 / 服务 / 反馈 + 成交订单六口径 */
  providerDashboard: () => request<ProviderDashboard>('/api/provider/dashboard'),

  /** 服务管理：我发布的模板（服务供给） */
  providerServices: (page = 1, pageSize = 20) =>
    request<{ items: ProviderServiceRow[]; total: number; page: number; pageSize: number }>(
      `/api/provider/services?page=${page}&pageSize=${pageSize}`,
    ),

  /** 订单处理：我提供的模板产生的订单 */
  providerOrders: (page = 1, pageSize = 10, status?: string) =>
    request<{ items: ProviderOrderRow[]; total: number; page: number; pageSize: number }>(
      `/api/provider/orders?page=${page}&pageSize=${pageSize}${status ? `&status=${status}` : ''}`,
    ),

  /** 资质管理：当前服务商的资质状态与业务子角色 */
  providerQualification: () => request<ProviderQualification>('/api/provider/qualification'),

  // ── 工单（评价与反馈中心）──
  /** 列表；status 传 not_closed 表示「待处理（未关闭）」 */
  listTickets: (status?: string) =>
    request<TicketRow[]>(`/api/tickets${status ? `?status=${status}` : ''}`),

  createTicket: (payload: { type: string; title: string; content: string; targetId?: string }) =>
    request<TicketRow>('/api/tickets', { method: 'POST', body: JSON.stringify(payload) }),

  /** 工单流转：assign 认领协商 / escalate 升级转总台 / resolve 仲裁关闭 */
  actTicket: (id: string, action: 'assign' | 'escalate' | 'resolve', note?: string) =>
    request<TicketRow>(`/api/tickets/${id}/${action}`, {
      method: 'PATCH',
      body: JSON.stringify(note ? { note } : {}),
    }),

  // ── 消息中心 ──
  listMessages: () => request<MessageRow[]>('/api/messages'),

  /**
   * 发布消息。范围由角色固定：服务商只能发普通消息（scope=OWN + targetRole）。
   * 代理商发辖区公告需总台审核，见 messages/audit。
   */
  createMessage: (payload: {
    type: string;
    scope: string;
    title: string;
    content: string;
    targetRole?: string;
    regionPath?: string;
  }) => request<MessageRow>('/api/messages', { method: 'POST', body: JSON.stringify(payload) }),
};

// ── 社交圈回收站（用户端「回收站」页，2026-10-20；与管理总台同规则：软删入站 / 站内恢复 / 站内彻底删除）──

/**
 * 回收站列表（圈主视角）：软删的社交圈连同圈内成员名单（phone 已脱敏）一并下发。
 * 注意：软删圈在 GET /api/social-circles/:id 会 404，详情接口不可用，
 * 回收站页只能依赖本端点拿全部数据（含成员名单）。
 */
export const listRecycleCircles = () =>
  request<{ items: RecycleCircleItem[] }>('/api/social-circles/recycle-bin');

/** 恢复软删社交圈（deletedAt 清空，成员名单随之回归可见） */
export const restoreCircle = (id: string) =>
  request<{ circle: CircleView }>(`/api/social-circles/${id}/restore`, { method: 'POST' });

/** 彻底删除（物理删除，不可恢复；连同全部成员名单一并清除） */
export const purgeCircle = (id: string) =>
  request<{ id: string; purged: true }>(`/api/social-circles/${id}/permanent`, { method: 'DELETE' });

// ── 通用回收站（2026-10-23：社交圈 / 宾客名单 / 配对记录 / 请柬作品统一入站）──

/** 回收站条目内容类型（与服务端注册表 RECYCLE_CONTENT_TYPES 一致） */
export type RecycleContentType = 'CIRCLE' | 'GUEST_LIST' | 'PAIR_RECORD' | 'PROJECT';

/** 通用回收站条目；meta 为类型特有快照（成员数 / 记录数 / 已购人次 / 重渲额度 / 配对数等） */
export interface RecycleItemView {
  id: string;
  contentType: RecycleContentType;
  contentId: string;
  contentName: string;
  deletedAt: string;
  meta: Record<string, unknown>;
}

/** 通用回收站列表（本作用域全部内容类型，入站时间倒序） */
export const listRecycleItems = () =>
  request<{ items: RecycleItemView[] }>('/api/recycle');

/** 恢复：源内容重新出现在对应列表（配对记录回到「配对记录」区） */
export const restoreRecycleItem = (id: string) =>
  request<{ id: string; restored?: boolean }>(`/api/recycle/${id}/restore`, { method: 'POST' });

/** 彻底删除（仅回收站内）：物理删除源内容及全部关联数据，不可恢复 */
export const purgeRecycleItem = (id: string) =>
  request<{ id: string; purged?: boolean }>(`/api/recycle/${id}/permanent`, { method: 'DELETE' });

/** 服务商看板（/api/provider/dashboard 响应） */
export interface ProviderDashboard {
  balanceCents: number;
  totalIncomeCents: number;
  withdrawnCents: number;
  orderCount: number;
  dealOrders: number;
  refundedOrders: number;
  dealRate: number;
  returnRate: number;
  refundRate: number;
  serviceCount: number;
  feedbackCount: number;
  serviceCategoryShare: { category: string; count: number }[];
  monthlyRevenue: { month: string; amountCents: number }[];
}

/** 服务管理行（我发布的模板） */
export interface ProviderServiceRow {
  id: string;
  name: string;
  category: string;
  status: string;
  useCount: number;
  price: number;
  createdAt: string;
}

/** 订单处理行 */
export interface ProviderOrderRow {
  id: string;
  orderNo?: string | null;
  amount: number;
  platformFee: number;
  designerIncome?: number;
  status: string;
  createdAt: string;
  buyer?: { id: string; nickname: string | null; phone: string | null } | null;
  template?: { id: string; name: string; category: string; cover: string | null } | null;
}

/** 资质信息 */
export interface ProviderQualification {
  id: string;
  nickname: string | null;
  phone: string | null;
  realName: string | null;
  providerStatus: 'PENDING' | 'APPROVED';
  serviceRoles: string[];
  pendingServiceRoles: string[];
}

/** 工单行 */
export interface TicketRow {
  id: string;
  type: string;
  title: string;
  content?: string;
  status: string;
  createdAt: string;
  reporter?: { id: string; nickname?: string | null; phone?: string | null } | null;
  target?: { id: string; nickname?: string | null; phone?: string | null } | null;
}

/** 消息行 */
export interface MessageRow {
  id: string;
  title: string;
  content?: string;
  type?: string;
  status?: string;
  createdAt?: string;
  read?: boolean;
}

/** 行政区划树节点（与后端 RegionService.getTree 对齐） */
export interface RegionNode {
  id: string;
  code: string;
  name: string;
  level: number;
  parentId: string | null;
  regionPath: string | null;
  children: RegionNode[];
}

/** 代理商辖区内用户/服务商行（与后端 admin.service.userListSelect 对齐） */
export interface AgentUserRow {
  id: string;
  phone: string | null;
  nickname: string | null;
  role: UserRole;
  serviceRoles: ServiceRole[];
  pendingServiceRoles?: ServiceRole[];
  providerStatus?: 'PENDING' | 'APPROVED';
  status?: 'ACTIVE' | 'DISABLED';
  regionPath?: string | null;
  region?: { id: string; code: string; name: string; regionPath: string | null } | null;
}

/** 代理商辖区内待审服务商资质行 */
export interface AgentReviewRow {
  id: string;
  phone: string | null;
  nickname: string | null;
  realName: string | null;
  serviceRoles: ServiceRole[];
  pendingServiceRoles: ServiceRole[];
  providerStatus?: 'PENDING' | 'APPROVED';
  regionPath?: string | null;
  region?: { id: string; name: string; regionPath: string | null } | null;
}

/* ── 多层角色交互流转状态机（§14，flow.controller）── */
export interface FlowTicketRow {
  id: string;
  code: string;
  title: string;
  kind: string;
  status: string;
  summary?: string | null;
  updatedAt: string;
}
export interface FlowTransitionRow {
  seq: number;
  action: string;
  fromStatus: string;
  toStatus: string;
  actorRole?: string | null;
  reason?: string | null;
  reasonCode?: string | null;
  createdAt: string;
}
export interface FlowTicketDetail extends FlowTicketRow {
  availableActions: string[];
  transitions: FlowTransitionRow[];
  participants?: Array<{ userId: string; role: string; seat: string }>;
}

/** 流转工单端点（§14 / flow.controller）：列表 / 详情 / 统一转移入口 */
export const apiFlow = {
  // ⚠️ 分页参数名是 `size` 不是 `take`：服务端 parseListQuery 只读 `size`，`take` 被静默忽略并按
  //    defaultPageSize(=20) 截断（曾致列表恒为 20 条）。maxPageSize=100。
  // `q`：服务端检索单号/标题/工单 ID + 命中用户（用户名/昵称/手机号/邮箱/用户 ID）的关联工单
  list: (size = 50, q?: string) =>
    request<{ items: FlowTicketRow[]; total: number }>(
      `/api/flow/tickets?size=${size}${q ? `&q=${encodeURIComponent(q)}` : ''}`,
    ),
  detail: (id: string) => request<FlowTicketDetail>(`/api/flow/tickets/${id}`),
  transition: (id: string, body: { action: string; reason?: string }) =>
    request<{ toStatus: string }>(`/api/flow/tickets/${id}/transition`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};
