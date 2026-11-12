import { useState } from 'react';
import { Typography } from 'antd';
import { GenericListPage } from '../components/GenericListPage';
import { ReviewModal } from '../components/ui/ReviewModal';
import { T } from '../config/theme';
import { t } from '../i18n/t';

const { Text } = Typography;

/** 动作码 → 中文标签（审计留痕的全部动作，避免详情弹窗显示原始机器码） */
const ACTION_TEXT: Record<string, string> = {
  // 服务商 / 用户 治理
  PROVIDER_APPROVE: '通过服务商',
  PROVIDER_REJECT: '驳回服务商',
  PROVIDER_EDIT: '编辑服务商资料',
  PROVIDER_DELETE: '删除服务商',
  USER_SOFT_DELETE: '软删除用户',
  USER_RESTORE: '恢复用户',
  USER_PURGE: '彻底清除用户',
  // 提现审核
  WITHDRAWAL_APPROVE: '批准提现',
  WITHDRAWAL_REJECT: '驳回提现',
  // 平台配置
  FEE_CONFIG_UPDATE: '更新分账费率',
  // 资质 / 入队申请流转
  QUALIFICATION_WITHDRAWN: '撤回资格申请',
  ADMIN_QUALIFICATION_FIRST_REVIEW: '总台初审资质',
  ADMIN_QUALIFICATION_FINAL_REVIEW: '总台终审资质',
  AGENT_QUALIFICATION_FIRST_REVIEW: '代理商初审资质',
  JOIN_APPLICATION_RESUBMIT: '重新提交入队申请',
  JOIN_ACCEPT: '通过入队申请',
  JOIN_REJECT: '驳回入队申请',
  // 招募
  RECRUIT_CONVERT_TO_INVITE: '招募线索转邀请',
  // 机构员工
  STAFF_CREATE: '新增员工',
  STAFF_UPDATE: '编辑员工',
  STAFF_REMOVE: '移除员工',
  STAFF_BIND: '绑定员工',
  // 贡献 / 等级
  TIER_CHANGE: '等级变更',
};

/** 目标类型 → 中文标签 */
const TARGET_TEXT: Record<string, string> = {
  USER: '用户 / 服务商',
  WITHDRAWAL: '提现单',
  QUALIFICATION_APPLICATION: '资质申请',
  TEAM_JOIN_APPLICATION: '入队申请',
  ORG_STAFF: '机构员工',
  PLATFORM_FEE_CONFIG: '平台分账费率',
  RECRUIT_LEAD: '招募线索',
};

const actionLabel = (a?: string) => (a ? ACTION_TEXT[a] ?? a : '—');
const targetLabel = (tt?: string) => (tt ? TARGET_TEXT[tt] ?? tt : '—');

/** 快照字段名 → 中文标签（变更前 / 变更后 结构化展示用） */
const FIELD_LABEL: Record<string, string> = {
  nickname: '昵称',
  regionId: '区域ID',
  regionPath: '区域路径',
  providerStatus: '服务商状态',
  status: '状态',
  from: '原状态',
  to: '新状态',
  orgType: '机构类型',
  reason: '理由',
  reviewNote: '审批意见',
  reviewerId: '审批人',
  reviewedAt: '审批时间',
  isZombie: '是否僵尸',
  serviceRoles: '服务角色',
};

const humanizeKey = (k: string) =>
  FIELD_LABEL[k] ?? k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()).trim();

const formatScalar = (v: unknown): string => {
  if (v == null) return '—';
  if (typeof v === 'boolean') return v ? '是' : '否';
  return String(v);
};

/**
 * 兼容「对象」与「JSON 字符串」两种形态：接口可能把 Json 列序列化为字符串，
 * 故先尝试 JSON.parse，失败则回退为原文（避免再次渲染出裸 JSON）。
 */
const parseSnapshot = (raw: unknown): Record<string, unknown> | null => {
  if (raw == null) return null;
  if (typeof raw === 'object') return raw as Record<string, unknown>;
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (!s) return null;
    try {
      const p = JSON.parse(s);
      return p && typeof p === 'object' ? (p as Record<string, unknown>) : { _raw: raw };
    } catch {
      return { _raw: raw };
    }
  }
  return { _raw: String(raw) };
};

/** 把操作前后快照渲染为「字段名 → 值」的可读结构（替代原 <pre> 原始 JSON 文本） */
const JsonObjectView = ({ raw }: { raw: unknown }) => {
  const obj = parseSnapshot(raw);
  if (!obj || Object.keys(obj).length === 0) {
    return <span style={{ color: T.ink3 }}>—</span>;
  }
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        fontSize: 12,
        maxHeight: 200,
        overflow: 'auto',
      }}
    >
      {Object.entries(obj).map(([k, v]) => (
        <div key={k} style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
          <span style={{ color: T.ink3, minWidth: 84, flexShrink: 0 }}>{humanizeKey(k)}</span>
          <span style={{ color: T.ink1, wordBreak: 'break-all' }}>
            {Array.isArray(v)
              ? v.map((it) => formatScalar(it)).join('、')
              : typeof v === 'object' && v !== null
                ? <JsonObjectView raw={v} />
                : formatScalar(v)}
          </span>
        </div>
      ))}
    </div>
  );
};

/** 角色胶囊（原型 .pill 风格，复刻 StatusTag 的浅底深字双角色） */
const RolePill = ({ role }: { role?: string }) => (
  <span
    style={{
      fontSize: 12,
      padding: '1px 8px',
      borderRadius: 999,
      background: T.accent2Soft,
      color: T.accent2,
      whiteSpace: 'nowrap',
    }}
  >
    {role || '—'}
  </span>
);

interface AuditRow {
  id: string;
  actorId?: string;
  actorRole?: string;
  action?: string;
  targetType?: string;
  targetId?: string;
  reason?: string | null;
  before?: any;
  after?: any;
  createdAt?: string;
}

/** 操作日志（运营端 · 系统设置）：全平台审核与关键操作留痕，只读查看 */
export const AuditLogList = () => {
  const [view, setView] = useState<AuditRow | null>(null);

  return (
    <>
      <GenericListPage
        title={t('menu.admin.auditLogs', { defaultValue: '操作日志' })}
        sub="全平台审核与关键操作留痕"
        chip="总台 · 系统"
        resource="admin/audit-logs"
        rowKey="id"
        pageSize={15}
        chipFilters={[
          { label: '全部', value: 'all' },
          {
            label: '服务商审核',
            value: 'provider',
            test: (r: AuditRow) => !!r.action && r.action.startsWith('PROVIDER_'),
          },
          {
            label: '提现审核',
            value: 'withdrawal',
            test: (r: AuditRow) => !!r.action && r.action.startsWith('WITHDRAWAL_'),
          },
          {
            label: '资料编辑',
            value: 'edit',
            test: (r: AuditRow) => r.action === 'PROVIDER_EDIT',
          },
        ]}
        searchable
        searchField={['reason', 'targetId', 'actorId']}
        searchPlaceholder="搜索理由 / 目标ID / 操作人…"
        columns={[
          {
            title: '操作时间',
            dataIndex: 'createdAt',
            width: 168,
            render: (v: string) =>
              v ? (
                new Date(v).toLocaleString('zh-CN', { hour12: false })
              ) : (
                '—'
              ),
          },
          {
            title: '操作人',
            dataIndex: 'actorId',
            width: 180,
            render: (_: any, r: AuditRow) => (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <Text style={{ fontFamily: T.fontNum }}>{r.actorId || '—'}</Text>
                <RolePill role={r.actorRole} />
              </span>
            ),
          },
          {
            title: '动作',
            dataIndex: 'action',
            width: 132,
            render: (v: string) => (
              <span style={{ color: T.ink1, fontWeight: 600 }}>{actionLabel(v)}</span>
            ),
          },
          {
            title: '目标',
            dataIndex: 'targetType',
            width: 160,
            render: (_: any, r: AuditRow) => (
              <span style={{ color: T.ink2 }}>
                {targetLabel(r.targetType)}
                <Text type="secondary" style={{ fontFamily: T.fontNum, marginLeft: 6 }}>
                  {r.targetId || ''}
                </Text>
              </span>
            ),
          },
          {
            title: '理由',
            dataIndex: 'reason',
            ellipsis: true,
            render: (v: string | null) =>
              v ? (
                <span style={{ color: T.ink2 }}>{v}</span>
              ) : (
                <span style={{ color: T.ink3 }}>—</span>
              ),
          },
        ]}
        rowActions={(r: AuditRow) => (
          <span
            onClick={() => setView(r)}
            style={{
              color: T.accent,
              cursor: 'pointer',
              fontSize: 13,
              whiteSpace: 'nowrap',
            }}
          >
            详情
          </span>
        )}
      />

      <ReviewModal
        open={!!view}
        tag="日志"
        title="操作详情"
        onClose={() => setView(null)}
        fields={
          view
            ? [
                { label: '操作时间', value: view.createdAt ? new Date(view.createdAt).toLocaleString('zh-CN', { hour12: false }) : '—' },
                { label: '操作人', value: view.actorId || '—' },
                { label: '操作人角色', value: <RolePill role={view.actorRole} /> },
                { label: '动作', value: actionLabel(view.action) },
                { label: '目标类型', value: targetLabel(view.targetType) },
                { label: '目标ID', value: view.targetId || '—' },
                { label: '理由', value: view.reason || '—' },
                {
                  label: '变更前',
                  value: <JsonObjectView raw={view.before} />,
                },
                {
                  label: '变更后',
                  value: <JsonObjectView raw={view.after} />,
                },
              ]
            : []
        }
      />
    </>
  );
};

export default AuditLogList;
