/**
 * 社交圈体系前端共享零件（规范 §7）
 *
 * 两端（web 用户端 / admin 服务商与代客视角）共用同一套类型与展示组件，
 * 保证入口文案、表格列口径、状态徽色一致。API 基址两端不同（web 相对 /api，
 * admin 走同源代理），由调用方各自注入 fetch 实现。
 */
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { CollectFieldDef } from '@h5design/core';

/** 徽章类组件共用：key → 走 i18n（缺失时回落 defaultValue，避免把 key 漏到界面上） */
function useBadgeT() {
  const { t } = useTranslation(['common']);
  return (key: string, fallback: string) => t(`common:userCenter.${key}`, { defaultValue: fallback });
}

/* ─────────────────────────── 类型（与服务端视图一一对应） ─────────────────────────── */

export interface CircleView {
  id: string;
  name: string;
  type: string;
  description: string | null;
  tags: string[];
  visibility: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  ownerId: string;
  myRole: 'CREATOR' | 'MEMBER' | null;
  myStatus: string | null;
  /** INVITE_LINK = 发起人邀请（可接受/拒绝）；REQUEST = 我自助申请（可撤销） */
  myJoinSource: string | null;
  /** 「活动设计」采集字段快照（创建页勾选结果，设计期固化；未设计时为 []） */
  collectFieldDefs: CollectFieldDef[];
  /**
   * 本圈已绑定的活动摘要（2026-10-21「一票一活动」）。
   * 有值 → 入口按钮渲染「活动详情」跳 `/user/social-activities/:id`；null → 渲染「发起活动」。
   */
  activity: { id: string; title: string; status: string } | null;
  memberCount: number;
}

export interface MemberView {
  id: string;
  memberName: string;
  memberTitle: string | null;
  relation: string | null;
  status: string;
  joinSource: string;
  joinedAt: string | null;
  isCreator: boolean;
  userId: string | null;
  gender: string | null;
  phoneMasked: string | null;
  unit: string | null;
  /** 敏列：仅圈主视角下发，成员端恒不存在 */
  wechat?: string | null;
  qq?: string | null;
  address?: string | null;
  remark?: string | null;
  /** 无专属列的采集字段（桌号/丈夫姓名/夫人姓名等）：仅圈主视角下发，成员端恒不存在 */
  extra?: Record<string, string>;
  /** Feature B：是否对宾客共享可见（仅 circle.visibility=SHARED 生效） */
  guestVisible?: boolean;
  /** 成员隐藏（2026-10-24）：勾选后在所有下游场景不可见且不参与选择；仅圈主编辑页可管理 */
  hidden?: boolean;
}

export interface CircleDetail {
  circle: CircleView;
  members: MemberView[];
}

/**
 * 回收站专用结构（用户端「回收站」页）：软删社交圈快照 + 圈主视角成员名单一并下发。
 * members 为圈主视角（phone 已脱敏；敏感列由页面决定不展示，见 Recycle.tsx）。
 */
export interface RecycleCircleItem {
  id: string;
  name: string;
  type: string;
  description: string | null;
  tags: string[];
  visibility: string;
  archivedAt: string | null;
  deletedAt: string;
  createdAt: string;
  memberCount: number;
  members: MemberView[];
}

export interface PartitionedCircles {
  joined: CircleView[];
  pending: CircleView[];
  available: CircleView[];
}

/* ───────────── 社交圈共享（CircleShare）前端视图类型 ─────────────
 * 与服务端 social-circle.service.ts 的 CircleShareView / SharedCircleView /
 * UserSearchView 一一对应，作为 web / admin 两端共享弹窗与代客区的数据契约。 */

export type ShareKind = 'PROVIDER' | 'GUEST';

/** 圈主视角：本圈某条有效共享记录 */
export interface CircleShareView {
  id: string;
  circleId: string;
  shareKind: ShareKind;
  targetId: string;
  targetName: string;
  fieldKeys: string[];
  memberIds: string[];
  sharedAt: string;
  revokedAt: string | null;
}

/** 圈主全局视角：我发起的某条有效共享（含社交圈名称，「社交圈名单共享」详情页用） */
export interface MyShareView {
  id: string;
  circleId: string;
  circleName: string;
  shareKind: ShareKind;
  targetId: string;
  targetName: string;
  fieldKeys: string[];
  memberIds: string[];
  sharedAt: string;
}

/** 接收方视角：共享给我的社交圈（代客 / 宾客共享） */
export interface SharedCircleView {
  shareId: string;
  shareKind: ShareKind;
  sharedAt: string;
  owner: { id: string; realName: string | null; nickname: string | null } | null;
  circle: {
    id: string;
    name: string;
    type: string;
    description: string | null;
    visibility: string;
    collectFieldDefs: CollectFieldDef[];
  };
  members: MemberView[];
  readOnly: boolean;
}

/** 服务商 / 宾客检索结果 */
export interface UserSearchView {
  id: string;
  realName: string | null;
  nickname: string | null;
  phoneMasked: string | null;
  role: string;
  providerStatus: string | null;
}

/** 共享弹窗字段下拉选项（本圈已使用字段 + 标签） */
export interface ShareFieldOption {
  key: string;
  label: string;
}

const STD_FIELD_LABELS: Record<string, string> = {
  memberName: '姓名',
  memberTitle: '称谓',
  gender: '性别',
  relation: '关系',
  phone: '联系电话',
  unit: '工作单位',
  wechat: '微信号',
  qq: 'QQ 号',
  address: '家庭住址',
  remark: '备注',
};

const STD_FIELD_ORDER = [
  'memberName',
  'memberTitle',
  'gender',
  'relation',
  'phone',
  'unit',
  'wechat',
  'qq',
  'address',
  'remark',
];

/**
 * 本圈「已使用」字段集合（共享弹窗字段下拉数据源；与后端 usedCircleFieldKeys 同口径）：
 * 有真实数据的成员字段 + 非空 extra 键；仅圈主视角（member 含敏列），故与后端 isCreator=true 分支一致。
 */
export function usedCircleFieldKeys(members: MemberView[], collectDefs: CollectFieldDef[]): ShareFieldOption[] {
  const used = new Set<string>();
  for (const m of members) {
    if ((m.memberName ?? '').trim()) used.add('memberName');
    if ((m.memberTitle ?? '').trim()) used.add('memberTitle');
    if (m.gender) used.add('gender');
    if (m.relation) used.add('relation');
    if (m.phoneMasked) used.add('phone');
    if ((m.unit ?? '').trim()) used.add('unit');
    if ((m.wechat ?? '').trim()) used.add('wechat');
    if ((m.qq ?? '').trim()) used.add('qq');
    if ((m.address ?? '').trim()) used.add('address');
    if ((m.remark ?? '').trim()) used.add('remark');
    for (const [k, v] of Object.entries(m.extra ?? {})) if ((v ?? '').trim()) used.add(k);
  }
  const labelOf = (key: string): string => {
    if (STD_FIELD_LABELS[key]) return STD_FIELD_LABELS[key];
    const def = collectDefs.find((d) => d.key === key);
    if (def?.label) return def.label;
    const fb: Record<string, string> = { husband_name: '丈夫姓名', wife_name: '夫人姓名', table_no: '桌号' };
    return fb[key] ?? key;
  };
  const std = STD_FIELD_ORDER.filter((k) => used.has(k));
  const extras = [...used].filter((k) => !STD_FIELD_LABELS[k]).sort();
  return [...std, ...extras].map((key) => ({ key, label: labelOf(key) }));
}

export const CIRCLE_TYPES = ['WEDDING', 'CLASSMATE', 'COLLEAGUE', 'FAMILY', 'OTHER'] as const;
export const MEMBER_RELATIONS = ['KIN', 'COLLEAGUE', 'CLASSMATE', 'FRIEND', 'OTHER'] as const;
export const MEMBER_GENDERS = ['M', 'F', 'U'] as const;

/* ─────────────────────────── 展示零件 ─────────────────────────── */

/** 类型徽色：婚礼红 / 同学蓝 / 同事青 / 家族金 / 其他灰 */
const TYPE_TONE: Record<string, string> = {
  WEDDING: 'bg-[#fdecea] text-[#c0392b]',
  CLASSMATE: 'bg-[#e8f1fb] text-[#1f6fb2]',
  COLLEAGUE: 'bg-[#e6f5f1] text-[#0f7b63]',
  FAMILY: 'bg-[#fdf3e0] text-[#a9701a]',
  OTHER: 'bg-gray-100 text-gray-600',
};

/** 类型徽章中文回落值（key 缺失时保证界面不出现裸 key） */
const TYPE_FALLBACK: Record<string, string> = {
  WEDDING: '婚礼',
  CLASSMATE: '同学',
  COLLEAGUE: '同事',
  FAMILY: '家族',
  OTHER: '其他',
};

export function CircleTypeBadge({ type }: { type: string }) {
  const tt = useBadgeT();
  return (
    <span className={`inline-block rounded px-2 py-0.5 text-xs ${TYPE_TONE[type] ?? TYPE_TONE.OTHER}`}>
      {tt(`circle.type.${type}`, TYPE_FALLBACK[type] ?? type)}
    </span>
  );
}

/** 可见范围徽色：PRIVATE 灰 / SHARED 绿 */
export function VisibilityBadge({ visibility }: { visibility: string }) {
  const tt = useBadgeT();
  const shared = visibility === 'SHARED';
  return (
    <span
      className={`inline-block rounded px-2 py-0.5 text-xs ${
        shared ? 'bg-green-50 text-green-700' : 'bg-gray-100 text-gray-600'
      }`}
    >
      {tt(`circle.visibility.${visibility}`, shared ? '共享给他人' : '仅本人可见')}
    </span>
  );
}

/** 成员状态徽色：JOINED 绿 / PENDING 琥珀 / LEFT 灰 / REJECTED 红 */
const MEMBER_STATUS_TONE: Record<string, string> = {
  JOINED: 'bg-green-50 text-green-700',
  PENDING: 'bg-amber-50 text-amber-700',
  LEFT: 'bg-gray-100 text-gray-500',
  REJECTED: 'bg-red-50 text-red-700',
};

const MEMBER_STATUS_FALLBACK: Record<string, string> = {
  JOINED: '已加入',
  PENDING: '待加入',
  LEFT: '已退出',
  REJECTED: '已拒绝',
};

export function MemberStatusBadge({ status }: { status: string }) {
  const tt = useBadgeT();
  return (
    <span
      className={`inline-block rounded px-2 py-0.5 text-xs ${MEMBER_STATUS_TONE[status] ?? 'bg-gray-100 text-gray-600'}`}
    >
      {tt(`member.status.${status}`, MEMBER_STATUS_FALLBACK[status] ?? status)}
    </span>
  );
}

/* ─────────────────────────── 通用小部件 ─────────────────────────── */

export function FeedbackBar({ tone, children }: { tone: 'error' | 'warn' | 'ok' | 'info'; children: ReactNode }) {
  const cls =
    tone === 'error'
      ? 'border-red-200 bg-red-50 text-red-700'
      : tone === 'warn'
        ? 'border-amber-200 bg-amber-50 text-amber-700'
        : tone === 'ok'
          ? 'border-green-200 bg-green-50 text-green-700'
          : 'border-blue-200 bg-blue-50 text-blue-700';
  return <div className={`mb-4 rounded border px-3 py-2 text-sm ${cls}`}>{children}</div>;
}

export function PrimaryButton({
  children,
  onClick,
  disabled,
  type = 'button',
  testId,
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  type?: 'button' | 'submit';
  /** 可选测试锚点（E2E/UI 脚本用；不传不渲染该属性） */
  testId?: string;
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
      className="rounded bg-[#0089e6] px-3 py-1.5 text-sm text-white transition hover:bg-[#0074c2] disabled:cursor-not-allowed disabled:opacity-50"
    >
      {children}
    </button>
  );
}

export function GhostButton({
  children,
  onClick,
  disabled,
  tone = 'default',
  testId,
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  tone?: 'default' | 'danger';
  /** 可选测试锚点（E2E/UI 脚本用；不传不渲染该属性） */
  testId?: string;
}) {
  const cls =
    tone === 'danger'
      ? 'border border-red-200 bg-white text-red-600 hover:bg-red-50'
      : 'border border-gray-300 bg-white text-gray-700 hover:bg-gray-50';
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
      className={`rounded px-3 py-1.5 text-sm transition disabled:cursor-not-allowed disabled:opacity-50 ${cls}`}
    >
      {children}
    </button>
  );
}

/** 页面主标题（与请柬事务中心各页一致） */
export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="text-lg font-semibold text-gray-800">{title}</h2>
        {subtitle && <p className="mt-1 text-sm text-gray-500">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** 表格外壳（与既有列表页一致：细边框 + 灰底表头） */
export function TableShell({ head, children }: { head: ReactNode; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded border border-gray-200">
      <table className="w-full border-collapse text-sm">{head ? <thead className="bg-gray-50">{head}</thead> : null}
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function Th({ children, className = '' }: { children?: ReactNode; className?: string }) {
  return (
    <th className={`border-b border-gray-200 px-3 py-2 text-left font-medium text-gray-600 ${className}`}>{children}</th>
  );
}

export function Td({ children, className = '' }: { children?: ReactNode; className?: string }) {
  return <td className={`border-b border-gray-100 px-3 py-2 text-gray-700 ${className}`}>{children}</td>;
}

export function EmptyRow({ colSpan, text }: { colSpan: number; text: string }) {
  return (
    <tr>
      <td colSpan={colSpan} className="px-3 py-8 text-center text-sm text-gray-400">
        {text}
      </td>
    </tr>
  );
}

export function SectionCard({ title, desc, actions, children }: { title: string; desc?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="mb-6 rounded border border-gray-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 px-4 py-3">
        <div>
          <h3 className="text-sm font-semibold text-gray-800">{title}</h3>
          {desc && <p className="mt-0.5 text-xs text-gray-500">{desc}</p>}
        </div>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>
      <div className="p-4">{children}</div>
    </section>
  );
}

/** 把服务端错误体还原成人话（与既有页面的 ApiError.body 口径一致） */
export function errText(e: unknown, fallback: string): string {
  const anyErr = e as { body?: { message?: string }; message?: string };
  return anyErr?.body?.message || anyErr?.message || fallback;
}

/** 格式化时间：服务端 ISO → 本地 YYYY-MM-DD HH:mm */
export function fmtDateTime(v: string | Date | null | undefined): string {
  if (!v) return '—';
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
