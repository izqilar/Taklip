/**
 * 运营端（用户 / 服务商视角）· 社交圈体系共享零件
 *
 * 与 web 端 `apps/web/src/user/socialCircleParts.tsx` 的类型、徽色、键名一一对应，
 * 仅渲染方式改为运营端既有约定：内联样式（C 色板）+ web-common 命名空间。
 * 作用域：`useLayer()` 取 subject（ADMIN 视察他人时透传）；readonly 闸门由页面消费。
 */
import type { ReactNode } from 'react';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type { CollectFieldDef } from '@h5design/core';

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
  wechat?: string | null;
  qq?: string | null;
  address?: string | null;
  remark?: string | null;
  /** 无专属列的采集字段（桌号/丈夫姓名/夫人姓名等）：仅圈主视角下发，成员端恒不存在 */
  extra?: Record<string, string>;
  /** Feature B：该成员是否对宾客「共享给他人」可见（仅 SHARED 圈生效，圈主可勾选） */
  guestVisible?: boolean;
  /** 成员隐藏（2026-10-24）：勾选后在所有下游场景不可见且不参与选择；仅圈主编辑页可管理 */
  hidden?: boolean;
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

/** 成员社交关系枚举 → 中文标签（与服务端 MEMBER_RELATIONS 同口径；运营端无 i18n 语言包，直接映射） */
const RELATION_LABELS: Record<string, string> = {
  KIN: '亲戚',
  COLLEAGUE: '同事',
  CLASSMATE: '同学',
  FRIEND: '朋友',
  OTHER: '其他',
};

/** 成员关系标签：未知值原样回显（兼容历史数据） */
export function relationLabel(relation?: string | null): string {
  if (!relation) return '—';
  return RELATION_LABELS[relation] ?? relation;
}

/** 成员状态枚举 → 中文标签 */
const MEMBER_STATUS_LABELS: Record<string, string> = {
  PENDING: '待加入',
  JOINED: '已加入',
  LEFT: '已退出',
  REJECTED: '已拒绝',
};

/** 成员状态标签：未知值原样回显 */
export function memberStatusLabel(status?: string | null): string {
  if (!status) return '—';
  return MEMBER_STATUS_LABELS[status] ?? status;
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

export interface CircleDetail {
  circle: CircleView;
  members: MemberView[];
}

export interface PartitionedCircles {
  joined: CircleView[];
  pending: CircleView[];
  available: CircleView[];
}

export const CIRCLE_TYPES = ['WEDDING', 'CLASSMATE', 'COLLEAGUE', 'FAMILY', 'OTHER'] as const;
export const MEMBER_RELATIONS = ['KIN', 'COLLEAGUE', 'CLASSMATE', 'FRIEND', 'OTHER'] as const;
export const MEMBER_GENDERS = ['M', 'F', 'U'] as const;
export const ACTIVITY_TYPES = ['WEDDING', 'BIRTHDAY', 'FULLMOON', 'PARTY', 'OTHER'] as const;
export const STATUS_FLOW = ['DRAFT', 'COLLECTING', 'RENDERING', 'READY', 'PUSHING', 'DONE'] as const;

/** 运营端用户视角页统一色板（与 UserGuestLists.tsx 同源） */
export const C = {
  brand: '#c81e42',
  ink1: '#1f2937',
  ink2: '#4b5563',
  ink3: '#6b7280',
  ink4: '#9ca3af',
  line: '#e5e7eb',
  lineSoft: '#f3f4f6',
  head: '#f9fafb',
  box: '#f9fafb',
  err: '#dc2626',
  errBg: '#fef2f2',
  okBg: '#f0fdf4',
  ok: '#15803d',
  warnBg: '#fffbeb',
  warn: '#b45309',
  infoBg: '#eff6ff',
  info: '#1d4ed8',
};

export const inputStyle: React.CSSProperties = {
  borderRadius: 4,
  border: `1px solid ${C.line}`,
  padding: '6px 10px',
  fontSize: 14,
  outline: 'none',
  background: '#fff',
  width: '100%',
  // 🔴 运营端关闭了 Tailwind preflight（避免覆盖 antd），原生 input/textarea 默认是
  //   content-box：width:100% + padding + border 会外溢 22px，在 2 列栅格里与相邻列控件
  //   重叠（2026-10-23「共建社交名单」弹窗错位根因）。这里显式声明 border-box，
  //   与 web 端 preflight 口径一致。select 由 UA 默认为 border-box，故之前只有 input/
  //   textarea 错位、select 正常。
  boxSizing: 'border-box',
};
export const btnGhost: React.CSSProperties = {
  borderRadius: 4,
  border: `1px solid #d1d5db`,
  background: '#fff',
  padding: '6px 14px',
  fontSize: 14,
  cursor: 'pointer',
  color: C.ink2,
};
/** 危险语义按钮（移除宾客等不可逆操作），与 web 端 GhostButton tone="danger" 对齐 */
export const btnDanger: React.CSSProperties = {
  borderRadius: 4,
  border: `1px solid ${C.err}`,
  background: '#fff',
  padding: '6px 14px',
  fontSize: 14,
  cursor: 'pointer',
  color: C.err,
};
export const btnPrimary: React.CSSProperties = {
  borderRadius: 4,
  border: 'none',
  background: C.brand,
  color: '#fff',
  padding: '6px 16px',
  fontSize: 14,
  cursor: 'pointer',
};

/* ─────────────────────────── i18n 助手 ─────────────────────────── */

/** 统一走 web-common 命名空间（与 web 端 common.json 同构）。
 *  ⚠️ 必须返回稳定引用：返回内联箭头函数会让每个渲染都拿到新的 `tt`，
 *  而页面 `load = useCallback(..., [tt])` + `useEffect(() => load(), [load])` 会因此
 *  陷入「渲染→新 tt→新 load→effect 重跑→setState→再渲染」的无限请求循环，
 *  表现为详情/列表页数据永远 loading、控制台刷 ERR_INSUFFICIENT_RESOURCES。 */
export function useWcT() {
  const { t } = useTranslation(['web-common']);
  return useCallback(
    (key: string, fallback: string, opts?: Record<string, unknown>) =>
      t(`common:userCenter.${key}`, { defaultValue: fallback, ...(opts ?? {}) }),
    [t],
  );
}

const TYPE_TONE: Record<string, { bg: string; fg: string }> = {
  WEDDING: { bg: '#fdecea', fg: '#c0392b' },
  CLASSMATE: { bg: '#e8f1fb', fg: '#1f6fb2' },
  COLLEAGUE: { bg: '#e6f5f1', fg: '#0f7b63' },
  FAMILY: { bg: '#fdf3e0', fg: '#a9701a' },
  OTHER: { bg: '#f3f4f6', fg: '#6b7280' },
};
const TYPE_FALLBACK: Record<string, string> = {
  WEDDING: '婚礼', CLASSMATE: '同学', COLLEAGUE: '同事', FAMILY: '家族', OTHER: '其他',
};
const MEMBER_STATUS_TONE: Record<string, { bg: string; fg: string }> = {
  JOINED: { bg: '#f0fdf4', fg: '#15803d' },
  PENDING: { bg: '#fffbeb', fg: '#b45309' },
  LEFT: { bg: '#f3f4f6', fg: '#6b7280' },
  REJECTED: { bg: '#fef2f2', fg: '#dc2626' },
};
const MEMBER_STATUS_FALLBACK: Record<string, string> = {
  JOINED: '已加入', PENDING: '待加入', LEFT: '已退出', REJECTED: '已拒绝',
};

function Badge({ tone, children }: { tone: { bg: string; fg: string }; children: ReactNode }) {
  return (
    <span style={{ background: tone.bg, color: tone.fg, borderRadius: 4, padding: '1px 8px', fontSize: 12 }}>
      {children}
    </span>
  );
}

export function CircleTypeBadge({ type }: { type: string }) {
  const tt = useWcT();
  return <Badge tone={TYPE_TONE[type] ?? TYPE_TONE.OTHER}>{tt(`circle.type.${type}`, TYPE_FALLBACK[type] ?? type)}</Badge>;
}

export function VisibilityBadge({ visibility }: { visibility: string }) {
  const tt = useWcT();
  const shared = visibility === 'SHARED';
  return (
    <Badge tone={shared ? { bg: '#f0fdf4', fg: '#15803d' } : { bg: '#f3f4f6', fg: '#6b7280' }}>
      {tt(`circle.visibility.${visibility}`, shared ? '共享给他人' : '仅本人可见')}
    </Badge>
  );
}

export function MemberStatusBadge({ status }: { status: string }) {
  const tt = useWcT();
  return (
    <Badge tone={MEMBER_STATUS_TONE[status] ?? { bg: '#f3f4f6', fg: '#6b7280' }}>
      {tt(`member.status.${status}`, MEMBER_STATUS_FALLBACK[status] ?? status)}
    </Badge>
  );
}

/* ─────────────────────────── 通用小部件 ─────────────────────────── */

export function FeedbackBar({ tone, children }: { tone: 'error' | 'warn' | 'ok' | 'info'; children: ReactNode }) {
  const map = {
    error: { bg: C.errBg, fg: C.err },
    warn: { bg: C.warnBg, fg: C.warn },
    ok: { bg: C.okBg, fg: C.ok },
    info: { bg: C.infoBg, fg: C.info },
  } as const;
  const s = map[tone];
  return (
    <div style={{ background: s.bg, color: s.fg, borderRadius: 4, padding: '8px 12px', fontSize: 13, marginBottom: 12 }}>
      {children}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, marginBottom: 16 }}>
      <div>
        <h2 style={{ fontSize: 16, fontWeight: 600, color: C.ink1, margin: 0 }}>{title}</h2>
        {subtitle && <p style={{ margin: '4px 0 0', fontSize: 13, color: C.ink3 }}>{subtitle}</p>}
      </div>
      {actions && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>{actions}</div>}
    </div>
  );
}

export function SectionCard({ title, desc, actions, children }: { title: string; desc?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section style={{ border: `1px solid ${C.line}`, borderRadius: 6, background: '#fff', marginBottom: 16 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, borderBottom: `1px solid ${C.lineSoft}`, padding: '10px 14px' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 14, fontWeight: 600, color: C.ink1 }}>{title}</h3>
          {desc && <p style={{ margin: '2px 0 0', fontSize: 12, color: C.ink3 }}>{desc}</p>}
        </div>
        {actions && <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>{actions}</div>}
      </div>
      <div style={{ padding: 14 }}>{children}</div>
    </section>
  );
}

export function TableShell({ head, children }: { head: ReactNode; children: ReactNode }) {
  return (
    <div style={{ overflowX: 'auto', border: `1px solid ${C.line}`, borderRadius: 6 }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead style={{ background: C.head }}>{head}</thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function Th({ children, style }: { children?: ReactNode; style?: React.CSSProperties }) {
  return <th style={{ borderBottom: `1px solid ${C.line}`, padding: '8px 10px', textAlign: 'left', fontWeight: 500, color: C.ink3, ...(style ?? {}) }}>{children}</th>;
}

export function Td({ children, style }: { children?: ReactNode; style?: React.CSSProperties }) {
  return <td style={{ borderBottom: `1px solid ${C.lineSoft}`, padding: '8px 10px', color: C.ink2, ...(style ?? {}) }}>{children}</td>;
}

export function EmptyRow({ colSpan, text }: { colSpan: number; text: string }) {
  return (
    <tr>
      <td colSpan={colSpan} style={{ padding: '32px 10px', textAlign: 'center', color: C.ink4, fontSize: 13 }}>
        {text}
      </td>
    </tr>
  );
}

export function Field({ label, children, hint, required = false }: { label: string; children: ReactNode; hint?: string; required?: boolean }) {
  return (
    <label style={{ display: 'block' }}>
      <span style={{ display: 'block', marginBottom: 4, fontSize: 12, color: C.ink3 }}>
        {label}
        {required && <span style={{ color: C.err, marginLeft: 2 }}>*</span>}
      </span>
      {children}
      {hint && <span style={{ display: 'block', marginTop: 4, fontSize: 12, color: C.ink4 }}>{hint}</span>}
    </label>
  );
}

export function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 50, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,.4)', padding: 16 }} onClick={onClose}>
      <div style={{ background: '#fff', borderRadius: 8, width: '100%', maxWidth: 640, maxHeight: '86vh', overflowY: 'auto', padding: 20 }} onClick={(e) => e.stopPropagation()}>
        <h3 style={{ margin: '0 0 16px', fontSize: 15, fontWeight: 600, color: C.ink1 }}>{title}</h3>
        {children}
      </div>
    </div>
  );
}

/** 服务端错误体还原成人话 */
export function errText(e: unknown, fallback: string): string {
  const anyErr = e as { body?: { message?: string }; message?: string };
  return anyErr?.body?.message || anyErr?.message || fallback;
}

export function fmtDateTime(v: string | Date | null | undefined): string {
  if (!v) return '—';
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
