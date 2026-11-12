/**
 * 各业务类型（kind）的状态机定义注册表（§4 / §5.4 —— single source of truth）。
 *
 * 规则：
 *   · 每个 kind 必须声明 §4 表格的全部列（附录 A checklist）；
 *   · `defVersion` 在创建工单时钉住（§5.5），运行期改定义不影响在途单据；
 *   · 领域真相在本表声明为 `bizDomain`，双写映射见服务端 §17.2，本包不得直接写库；
 *   · 新增 / 删除动作必须递增 defVersion，并经 §15.4 CI 不变量校验。
 */
import type {
  FlowAction,
  FlowBizDomain,
  FlowKind,
  FlowStatus,
  Role,
} from './types';

export interface FlowDefinition {
  /** 定义版本：变更即 +1（§5.5） */
  defVersion: number;
  /** 中文名 */
  label: string;
  /**
   * 是否允许引擎受理。
   * ROLE_UPGRADE 暂不接入（§6.3 / §18）：既有 QualificationApplication.status 仍是唯一真相，
   * 本 kind 仅保留定义的映射形态，禁止建单，避免双真相。
   */
  enabled: boolean;
  /**
   * 仅镜像（mirrorOnly）：该 kind 禁止经 HTTP 端点直建工单，只允许服务端领域管线内部镜像写。
   * 用途：ROLE_UPGRADE / TEAM_JOIN 的业务真相在各自领域对象（QualificationApplication /
   * TeamJoinApplication），流转工单只是单向镜像；若开放 API 直建会造出无领域对象的孤儿工单，
   * 破坏「领域唯一真相」。拦截仅在 flow.controller 建单边界（§7.4），引擎内部镜像调用不受限。
   */
  mirrorOnly?: boolean;
  /** 发起方席位对应的角色 */
  initiatorRole: readonly Role[];
  /** 受理方席位对应的角色 */
  counterpartRole: readonly Role[];
  /**
   * 阶段受理方切换（§6.3 ROLE_UPGRADE 一审 / 终审切换用）。
   * 键为状态，值为该状态下生效的受理方角色；未覆盖的状态沿用 counterpartRole。
   */
  stageCounterpart?: Partial<Record<FlowStatus, readonly Role[]>>;
  /** 关联领域对象所属域；null = 本模块自身为真相 */
  bizDomain: FlowBizDomain | null;
  /** 该 kind 启用的状态子集 */
  states: readonly FlowStatus[];
  /** 该 kind 启用的动作子集 */
  actions: readonly FlowAction[];
  /** 强制要求携带附件的动作（§5.4） */
  requireAttachmentOn: readonly FlowAction[];
  /** 各状态 SLA（小时）；0 或未列出 = 不设时限 */
  slaHours: Partial<Record<FlowStatus, number>>;
  /** 是否启用签署域 */
  signing: boolean;
}

/** 无签署域的通用状态子集（§5.4 TEMPLATE_APPROVAL 原文，BUSINESS_DEVELOPMENT / QUALIFICATION_UPLOAD 同理） */
const REVIEW_ONLY_STATES: readonly FlowStatus[] = [
  'DRAFT',
  'PENDING',
  'IN_REVIEW',
  'SUPPLEMENT_REQUIRED',
  'SUPPLEMENTING',
  'APPROVED',
  'REJECTED',
  'COMPLETED',
  'WITHDRAWN',
  'CLOSED',
];

/** 无签署域的通用动作子集（§5.4 原文 15 个） */
const REVIEW_ONLY_ACTIONS: readonly FlowAction[] = [
  'CREATE',
  'EDIT',
  'SUBMIT',
  'REASSIGN',
  'CLAIM',
  'REQUEST_SUPPLEMENT',
  'SUBMIT_SUPPLEMENT',
  'RESUME_REVIEW',
  'APPROVE',
  'REJECT',
  'WITHDRAW',
  'COMPLETE',
  'EXPIRE',
  'CLOSE',
  'REOPEN',
];

/** 含签署域的完整状态子集 */
const SIGNING_STATES: readonly FlowStatus[] = [
  'DRAFT',
  'PENDING',
  'IN_REVIEW',
  'SUPPLEMENT_REQUIRED',
  'SUPPLEMENTING',
  'APPROVED',
  'REJECTED',
  'SIGNING',
  'SIGNED',
  'COMPLETED',
  'WITHDRAWN',
  'VOIDED',
  'CLOSED',
];

/** 含签署域的完整动作子集（19 个） */
const SIGNING_ACTIONS: readonly FlowAction[] = [
  'CREATE',
  'EDIT',
  'SUBMIT',
  'REASSIGN',
  'CLAIM',
  'REQUEST_SUPPLEMENT',
  'SUBMIT_SUPPLEMENT',
  'RESUME_REVIEW',
  'APPROVE',
  'REJECT',
  'WITHDRAW',
  'START_SIGNING',
  'SIGN',
  'DECLINE_SIGN',
  'COMPLETE',
  'EXPIRE',
  'VOID',
  'CLOSE',
  'REOPEN',
];

export const FLOW_DEFINITIONS: Record<FlowKind, FlowDefinition> = {
  TEMPLATE_APPROVAL: {
    defVersion: 1,
    label: '模板审批',
    enabled: true,
    initiatorRole: ['SERVICE_PROVIDER'],
    counterpartRole: ['ADMIN'],
    bizDomain: 'template',
    states: REVIEW_ONLY_STATES,
    actions: REVIEW_ONLY_ACTIONS,
    requireAttachmentOn: ['SUBMIT', 'SUBMIT_SUPPLEMENT'],
    slaHours: { PENDING: 24, IN_REVIEW: 48, SUPPLEMENT_REQUIRED: 72 },
    signing: false,
  },

  BUSINESS_DEVELOPMENT: {
    defVersion: 1,
    label: '业务拓展 / 招商',
    enabled: true,
    // §相位4（提现/招商接入）：招商无审批语义、server 端从未建过任何 BUSINESS_DEVELOPMENT 工单，
    // recruitlead 自身为真相。改为 mirrorOnly 单向投影（与 ROLE_UPGRADE / TEAM_JOIN 同构），
    // 禁止经 HTTP 端点直建孤儿工单；领域回写映射已从 flow-domain-sync.TABLE 移除。
    mirrorOnly: true,
    initiatorRole: ['AGENT'],
    counterpartRole: ['ADMIN'],
    bizDomain: 'recruit_lead',
    states: REVIEW_ONLY_STATES,
    actions: REVIEW_ONLY_ACTIONS,
    requireAttachmentOn: [],
    slaHours: { PENDING: 72 },
    signing: false,
  },

  ROLE_UPGRADE: {
    defVersion: 1,
    label: '角色升级',
    // §6.3 / §18：保持 QualificationApplication.status 为唯一真相，本 kind 仅作镜像
    enabled: true,
    mirrorOnly: true,
    initiatorRole: ['USER'],
    counterpartRole: ['ADMIN'],
    /** §6.3 阶段受理方切换：一审由辖区 AGENT 承接，终审由 ADMIN 承接 */
    stageCounterpart: {
      PENDING: ['AGENT', 'ADMIN'],
      IN_REVIEW: ['ADMIN'],
    },
    bizDomain: 'qualification',
    states: REVIEW_ONLY_STATES,
    actions: REVIEW_ONLY_ACTIONS,
    // mirrorOnly：镜像只发 SUBMIT/CLAIM/APPROVE/REJECT/WITHDRAW，均无需附件；补料子态归并到 IN_REVIEW，不触发 SUBMIT_SUPPLEMENT
    requireAttachmentOn: [],
    slaHours: { PENDING: 48, IN_REVIEW: 72, SUPPLEMENT_REQUIRED: 72 },
    signing: false,
  },

  CONTRACT_SIGNING: {
    defVersion: 1,
    label: '在线合同签约',
    enabled: true,
    initiatorRole: ['SERVICE_PROVIDER', 'AGENT'],
    counterpartRole: ['ADMIN'],
    bizDomain: 'provider_contract',
    states: SIGNING_STATES,
    actions: SIGNING_ACTIONS,
    // §5.2：SUBMIT_SUPPLEMENT / START_SIGNING 明标必须携带附件
    requireAttachmentOn: ['SUBMIT_SUPPLEMENT', 'START_SIGNING'],
    slaHours: { PENDING: 24, IN_REVIEW: 72, SUPPLEMENT_REQUIRED: 72, SIGNING: 168 },
    signing: true,
  },

  AGREEMENT_SUPPLEMENT: {
    defVersion: 1,
    label: '协议补充',
    enabled: true,
    // §6.5：补充协议由既有合同任一方发起，对方可能是 SP 或 AGENT（可同席位）
    initiatorRole: ['SERVICE_PROVIDER', 'AGENT', 'ADMIN'],
    counterpartRole: ['SERVICE_PROVIDER', 'AGENT', 'ADMIN'],
    bizDomain: 'provider_contract',
    states: SIGNING_STATES,
    actions: SIGNING_ACTIONS,
    requireAttachmentOn: ['SUBMIT_SUPPLEMENT', 'START_SIGNING'],
    slaHours: { PENDING: 24, IN_REVIEW: 72, SUPPLEMENT_REQUIRED: 72, SIGNING: 168 },
    signing: true,
  },

  QUALIFICATION_UPLOAD: {
    defVersion: 1,
    label: '资质上传',
    enabled: true,
    initiatorRole: ['USER', 'SERVICE_PROVIDER', 'AGENT'],
    counterpartRole: ['ADMIN', 'SERVICE_PROVIDER'],
    // §1.3：该场景无既有领域状态字段，本模块自身为首个规范化真相
    bizDomain: null,
    states: REVIEW_ONLY_STATES,
    actions: REVIEW_ONLY_ACTIONS,
    // §6.6 明文：SUBMIT 与 SUBMIT_SUPPLEMENT 均须带附件
    requireAttachmentOn: ['SUBMIT', 'SUBMIT_SUPPLEMENT'],
    slaHours: { PENDING: 24, IN_REVIEW: 48, SUPPLEMENT_REQUIRED: 72 },
    signing: false,
  },

  TEAM_JOIN: {
    defVersion: 1,
    label: '团队加入',
    // 业务真相在 TeamJoinApplication（JOIN 隧道），流转工单仅作单向镜像，禁止 API 直建
    enabled: true,
    mirrorOnly: true,
    // 发起方：普通用户或已入驻服务商申请加入某组织；受理方：代理商或服务商（组织 owner）
    initiatorRole: ['USER', 'SERVICE_PROVIDER'],
    counterpartRole: ['AGENT', 'SERVICE_PROVIDER'],
    bizDomain: 'team_join',
    states: REVIEW_ONLY_STATES,
    actions: REVIEW_ONLY_ACTIONS,
    // mirrorOnly：镜像只发 SUBMIT/CLAIM/APPROVE/REJECT/WITHDRAW，均无需附件
    requireAttachmentOn: [],
    slaHours: { PENDING: 24, IN_REVIEW: 48, SUPPLEMENT_REQUIRED: 72 },
    signing: false,
  },

  WITHDRAWAL_REVIEW: {
    defVersion: 1,
    label: '提现审核',
    // 业务真相在 Withdrawal + wallet.service（资金闸门）；流转工单仅作单向镜像，禁止 API 直建。
    // 提现涉资金，绝不反向回写 Withdrawal.status / 余额 / 冻结 —— 资金真理以 Withdrawal.status 为准。
    enabled: true,
    mirrorOnly: true,
    // 发起方：服务商 / 代理商发起提现
    initiatorRole: ['SERVICE_PROVIDER', 'AGENT'],
    // 受理方：一审 AGENT、终审 ADMIN（与 ROLE_UPGRADE 两阶段受理同构）
    counterpartRole: ['AGENT', 'ADMIN'],
    /** §相位4：阶段受理方切换 —— 一审由辖区 AGENT 承接，终审由 ADMIN 承接 */
    stageCounterpart: {
      PENDING: ['AGENT', 'ADMIN'],
      IN_REVIEW: ['ADMIN'],
    },
    bizDomain: 'cashout',
    states: REVIEW_ONLY_STATES,
    actions: REVIEW_ONLY_ACTIONS,
    // mirrorOnly：镜像只发 SUBMIT/CLAIM/APPROVE/REJECT，均无需附件
    requireAttachmentOn: [],
    // 资金冻结敏感，软 SLA 较短；仅用于催办（remind），绝不由超时作业 EXPIRE/CLOSE（见 flow-timeout 排除）
    slaHours: { PENDING: 24, IN_REVIEW: 24 },
    signing: false,
  },
};

/** 当前版本定义查询（引擎须按工单钉住的 defVersion 校验，见 §5.5） */
export function currentDefVersion(kind: FlowKind): number {
  return FLOW_DEFINITIONS[kind].defVersion;
}

/* ── 定义版本化注册表（§5.5 / B2）──
 * 在途工单必须按其创建时钉住的 defVersion 解析定义，本表按 kind 维护全部已发布版本。
 * 演进定义的标准动作：
 *   ① 在 FLOW_DEFINITIONS 上落新版（defVersion +1）；
 *   ② 用 registerFlowDefinitionVersion 把旧版完整定义注册进本表（FLOW_DEFINITIONS 更新后种子循环只会登记新版，旧版须显式注册）；
 *   ③ 跑 §15.4 注册表不变量校验。
 */
type FlowDefinitionVersions = Partial<Record<FlowKind, Map<number, FlowDefinition>>>;
const FLOW_DEFINITION_VERSIONS: FlowDefinitionVersions = {};

/** 注册一个已发布版本（幂等：同 kind+version 重复注册以最后一次为准） */
export function registerFlowDefinitionVersion(kind: FlowKind, def: FlowDefinition): void {
  let versions = FLOW_DEFINITION_VERSIONS[kind];
  if (!versions) {
    versions = new Map<number, FlowDefinition>();
    FLOW_DEFINITION_VERSIONS[kind] = versions;
  }
  versions.set(def.defVersion, def);
}

// 种子：当前定义全部登记为已发布版本，保证 getFlowDef(kind, 钉住版本) 恒可解析
for (const kind of Object.keys(FLOW_DEFINITIONS) as FlowKind[]) {
  registerFlowDefinitionVersion(kind, FLOW_DEFINITIONS[kind]);
}

/** 版本回落告警钩子：flow-core 保持零环境依赖，由宿主（server 等）注入自己的 Logger */
type FlowDefFallbackWarn = (message: string) => void;
let onDefFallback: FlowDefFallbackWarn = () => {};
export function setFlowDefFallbackWarn(fn: FlowDefFallbackWarn): void {
  onDefFallback = fn;
}

/**
 * 按 kind + 工单钉住版本解析定义（§6 流转第①步「载入定义」的权威实现）。
 * - version 为空 → 最新版（建单、detail 展示等非在途校验场景）；
 * - 钉住版本缺失（部署异常，如新版上线时未注册旧版）→ 回落最新版并触发告警钩子：
 *   宁可宽松也不让在途单卡死，但必须留下定位线索。
 */
export function getFlowDef(kind: FlowKind, version?: number | null): FlowDefinition {
  const latest = FLOW_DEFINITIONS[kind];
  if (version == null || version === latest.defVersion) return latest;
  const pinned = FLOW_DEFINITION_VERSIONS[kind]?.get(version);
  if (!pinned) {
    onDefFallback(
      `[flow-core] 工单钉住的定义版本缺失 kind=${kind} version=${version}，回落最新版 v${latest.defVersion}`,
    );
    return latest;
  }
  return pinned;
}

/** 取某状态下的受理方角色（考虑 §6.3 stageCounterpart 切换） */
export function counterpartRolesAt(kind: FlowKind, status: FlowStatus): readonly Role[] {
  const def = FLOW_DEFINITIONS[kind];
  return def.stageCounterpart?.[status] ?? def.counterpartRole;
}
