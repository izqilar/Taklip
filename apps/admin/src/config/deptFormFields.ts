/**
 * 部门管理 · 表单字段单一真源（标准化开发文档 v1.1）
 * 三端（总台/代理/服务商）共用，杜绝配置漂移。
 * 关联：apps/admin/src/pages/orgGovernance.tsx::OrgDeptsPage
 */
import { t } from '../i18n/t';

/**
 * 固定虚拟根节点「庆柬云」（平台根，与全平台部门树一级节点同名）。
 * 🔴 三端统一：不读取入口组织信息，任何入口树顶都是同一节点。
 * 🔴 不落库：仅前端树顶常量；服务端以 parentId=null 识别"直属根"（二级部门）。
 * 无前驱（不可编辑/删除/作为子部门），仅有后继（承载 parentId=null 的部门）。
 */
export const DEPT_ROOT = {
  id: '__platform_root__',
  get name() { return t('pages.dept.rootName', '庆柬云'); },
} as const;

/**
 * 服务商视角上级树的虚拟顶层节点 id（代理商品，不落库）——历史兼容保留。
 * 🔴 v2.8 起表单上级树统一为三层（庆柬云 → 组织昵称 → 部门），此前缀仅用于兼容存量值回显。
 */
export const PROVIDER_AGENT_NODE_PREFIX = '__provider_agent__';
export const providerAgentNodeId = (agentId: string): string => `${PROVIDER_AGENT_NODE_PREFIX}${agentId}`;

/**
 * 表单上级树二级「组织昵称」虚拟节点 id（不落库，2026-11-26 v2.8）。
 * 三视角统一三层：庆柬云（固定根 / disabled / 默认值）→ 组织昵称（本节点，可选）→ 真实部门（可选）。
 *  - 管理总台：orgName = 「庆柬云」；代理商：代理商昵称；服务商：服务商自己的昵称。
 *  - 选中本节点 = 直属顶层部门 → 提交折算 null（与 DEPT_ROOT 同口径）。
 */
export const ORG_NODE_PREFIX = '__org_node__';
export const orgNodeId = (orgType?: string | null, orgId?: string | null): string =>
  `${ORG_NODE_PREFIX}${orgType ?? 'CONSOLE'}:${orgId ?? 'console'}`;

/** 上级部门选中任一虚拟节点（平台根 / 历史代理商品 / 组织昵称）→ 提交 null（直属顶层 = 二级部门） */
export const parentValueOf = (v: string | undefined | null): string | null =>
  !v || v === DEPT_ROOT.id || String(v).startsWith(PROVIDER_AGENT_NODE_PREFIX) || String(v).startsWith(ORG_NODE_PREFIX) ? null : v;

/** 表单字段标签（单一真源，i18n + 中文兜底） */
export const DEPT_LABELS = {
  parentId: () => t('pages.dept.parent', '上级部门'),
  name: () => t('pages.dept.name', '部门名称'),
  createdAt: () => t('pages.dept.createdAt', '创建时间'),
  leader: () => t('pages.dept.leader', '负责人'),
  phone: () => t('pages.dept.phone', '联系电话'),
  email: () => t('pages.dept.email', '部门邮箱'),
  status: () => t('pages.dept.status', '状态'),
  remark: () => t('pages.dept.remark', '备注'),
};

/** 校验规则（与后端 normalizeDeptProfile 同口径，文档 §8） */
export const DEPT_RULES = {
  name: [{ required: true, message: '请输入部门名称' }, { max: 50, message: '部门名称不超过 50 个字符' }],
  leader: [{ max: 50, message: '负责人不超过 50 个字符' }],
  phone: [{ max: 20, message: '联系电话不超过 20 个字符' }],
  email: [
    { type: 'email' as const, message: '邮箱格式不正确' },
    { max: 100, message: '部门邮箱不超过 100 个字符' },
  ],
  remark: [{ max: 500, message: '备注不超过 500 个字符' }],
};

/** 员工候选端点（负责人下拉 + 邮箱联动共用，按视角收窄） */
export const STAFF_CANDIDATES_PATH = '/depts/staff-candidates';

/** 部门同级拖拽排序端点（批量更新 orderNum，后端强制同级+同组织校验） */
export const DEPT_REORDER_PATH = '/depts/reorder';

/**
 * 负责人候选范围提示（v1.3 UI 细化，单一真源）。
 * 🔴 v2.3 与前端视角收窄口径严格一致：
 *    - 总台（lockedOrgType=null）：候选仅覆盖管理总台入团用户（CONSOLE/console）→ 固定提示文案；
 *    - 下层（lockedOrgType 有值）：可见范围按 JWT 锁本组织 → 提示仅本组织。
 * @param lockedOrgType 嵌入层的锁定组织层（总台为 null）
 * @param orgLabel 下层展示用的组织显示名（可选）
 */
export const staffScopeHint = (lockedOrgType: string | null, orgLabel?: string): string =>
  lockedOrgType
    ? t('pages.dept.hintScopeOrg', `候选仅限本组织${orgLabel ? `（${orgLabel}）` : ''}员工，也可直接输入新姓名`)
    : t('pages.dept.hintScopeAll', '候选人只覆盖管理总台的员工');

export interface StaffCandidate {
  name: string;
  userId: string | null;
  email: string | null;
  /** 员工手机号（OrgStaff.phone）：部门表单「负责人 / 联系电话」组合框下拉候选真源 */
  phone: string;
  orgType: string;
  orgId: string;
}
