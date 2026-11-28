/**
 * 「我的申请」字段化表格 —— 运营端 **用户视角**（UserApply）与 **服务商视角**
 * （SpQualificationApply）共用同一实现，确保两端字段名称、内容格式、排列顺序、
 * 交互操作与 web 端 `apps/web/src/user/Apply.tsx` 完全一致。
 *
 * 列与内容口径（设计稿 截图_20261105130755）：
 *   ① 申请人   = 姓名 · 用户角色标签（同一行）
 *   ② 申请类型 = 加入 / 入驻（朱砂色标签）
 *   ③ 主体名称 = 主体名 · 角色层 · 区域短名（入驻为「成为<角色层> · 区域短名」）
 *   ④ 业务状态 = 系统状态字典（JOIN 走 joinStatusMeta，SETTLE 走 statusMeta）
 *   ⑤ 申请时间 = yyyy-MM-dd HH:mm:ss（沿用既有 toLocaleString 格式）
 *   ⑥ 操作     = 撤回 / 编辑并重新提交 / 查看进度·收起进度
 *
 * 状态口径**不在此处另建 map**：JOIN 与 SETTLE 分别取自共享内核
 * `@h5design/qualification` 的 joinStatusMeta / statusMeta，与 web 端同源。
 */
import { Fragment } from 'react';
import { Tooltip } from 'antd';
import { regionShortLabel, joinParts } from '@h5design/qualification';
import { Pill } from '../ui/Pill';
import { t } from '../../i18n/t';
import { RowDetail, applyStatusView, type ApplyRowView, type ApplyKind, type OrgLayer } from './applyDetail';

const A = (k: string, zh: string) => t(`common:userCenter.apply.${k}`, zh);

/** 设计稿中性配色（本表专用，不沿用暖石底，避免两端表头色差） */
const HEAD_BG = '#f2f3f5';
const LINE = '#eef0f3';
const INK1 = '#1f2329';
const INK2 = '#4e5969';
const INK3 = '#86909c';
const ROW_H = 46;

/** 7 列宽度比例（百分比，web 端 grid 用同一组比例，保证两端列宽一致） */
export const APPLY_COLS = ['13%', '10%', '9%', '19%', '11%', '16%', '22%'] as const;

const dt = (v: any) => (v ? new Date(v).toLocaleString('zh-CN', { hour12: false }) : '—');

const layerLabel = (layer: OrgLayer) =>
  layer === 'AGENT'
    ? A('layer.agent', '代理商')
    : layer === 'CONSOLE'
      ? A('layer.console', '管理总台')
      : A('layer.provider', '服务商');

/** 主体名称：加入 = 团队 · 角色层 · 区域短名；入驻 = 成为<角色层> · 区域短名 */
export function applySubjectName(row: ApplyRowView): string {
  const region = regionShortLabel(row.regionLabel);
  return row.kind === 'JOIN'
    ? joinParts(row.orgName, layerLabel(row.layer), region)
    : joinParts(`${A('become', '成为')}${layerLabel(row.layer)}`, region);
}

/** 操作按钮：与 web 端同款描边小按钮（默认 / 强调 / 置灰三态） */
const ActionButton = ({
  children,
  onClick,
  variant = 'default',
  title,
}: {
  children: string;
  onClick?: () => void;
  variant?: 'default' | 'accent' | 'disabled';
  title?: string;
}) => {
  const style: React.CSSProperties =
    variant === 'accent'
      ? { borderColor: 'rgba(210,72,48,.4)', color: '#D24830', cursor: 'pointer' }
      : variant === 'disabled'
        ? { borderColor: LINE, color: '#c0c4cc', cursor: 'not-allowed' }
        : { borderColor: '#e5e6eb', color: INK2, cursor: 'pointer' };
  return (
    <button
      type="button"
      title={title}
      disabled={variant === 'disabled'}
      onClick={onClick}
      style={{
        padding: '2px 10px',
        borderRadius: 7,
        border: '1px solid',
        background: '#fff',
        fontSize: 12.5,
        lineHeight: '20px',
        fontFamily: 'inherit',
        ...style,
      }}
    >
      {children}
    </button>
  );
};

export interface ApplyTableProps {
  rows: ApplyRowView[];
  /** 申请人展示名（运营端 = 监督对象 / 档案昵称） */
  applicantName: string;
  /** 申请人角色标签（普通用户 / 服务商 / 代理商） */
  applicantRole: string;
  /** 只读观测视角下禁用写操作 */
  canWrite: boolean;
  expandedId: string | null;
  detail: any;
  detailLoading: boolean;
  onWithdraw: (row: ApplyRowView) => void;
  onEditResubmit: (row: ApplyRowView) => void;
  onToggleDetail: (row: ApplyRowView) => void;
}

/** 可编辑重提的状态集合（与 web 端双隧道同口径：仅「已驳回 / 已撤回」） */
const EDITABLE_STATUSES = ['REJECTED', 'WITHDRAWN'];

export const ApplyTable = ({
  rows,
  applicantName,
  applicantRole,
  canWrite,
  expandedId,
  detail,
  detailLoading,
  onWithdraw,
  onEditResubmit,
  onToggleDetail,
}: ApplyTableProps) => (
  <>
    <div style={{ border: `1px solid ${LINE}`, borderRadius: 10, overflow: 'hidden' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
        <colgroup>
          {APPLY_COLS.map((w, i) => (
            <col key={i} style={{ width: w }} />
          ))}
        </colgroup>
        <thead>
          <tr style={{ background: HEAD_BG }}>
            {[
              A('col.code', '单号'),
              A('col.applicant', '申请人'),
              A('col.type', '申请类型'),
              A('col.subject', '主体名称'),
              A('col.status', '业务状态'),
              A('col.createdAt', '申请时间'),
              A('col.action', '操作'),
            ].map((label, i) => (
              <th
                key={label}
                style={{
                  height: 40,
                  padding: '0 14px',
                  textAlign: i === 6 ? 'right' : 'left',
                  background: HEAD_BG,
                  color: INK1,
                  fontSize: 12.5,
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                }}
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const st = applyStatusView(r.kind, r.status);
            const canWithdraw = (r.kind === 'JOIN' ? r.status === 'PENDING' : r.status === 'FIRST_PENDING') && canWrite;
            const canEdit = EDITABLE_STATUSES.includes(r.status) && canWrite;
            const expanded = expandedId === r.id;
            return (
              <Fragment key={r.id}>
                <tr style={{ borderTop: `1px solid ${LINE}`, background: '#fff' }}>
                  <td style={{ height: ROW_H, padding: '0 14px', fontSize: 12, color: INK2, fontFamily: 'monospace' }}>
                    <span
                      title={r.code}
                      style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', display: 'block' }}
                    >
                      {r.code}
                    </span>
                  </td>
                  <td style={{ height: ROW_H, padding: '0 14px', fontSize: 13, color: INK1 }}>
                    {/* 列宽有限：长主体名会被省略号截断，故用 title 保留全名（web 端同款处理） */}
                    <span
                      title={`${applicantName} · ${applicantRole}`}
                      style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', display: 'block' }}
                    >
                      {applicantName}
                      <span style={{ color: INK3, marginLeft: 6, fontSize: 12 }}>· {applicantRole}</span>
                    </span>
                  </td>
                  <td style={{ height: ROW_H, padding: '0 14px' }}>
                    <Pill tone={r.kind === 'JOIN' ? 'ac' : 'warn'}>
                      {r.kind === 'JOIN' ? A('mode.join', '加入') : A('mode.settle', '入驻')}
                    </Pill>
                  </td>
                  <td style={{ height: ROW_H, padding: '0 14px', fontSize: 13, color: INK1 }}>
                    <span
                      title={applySubjectName(r)}
                      style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', display: 'block' }}
                    >
                      {applySubjectName(r)}
                    </span>
                  </td>
                  <td style={{ height: ROW_H, padding: '0 14px' }}>
                    {r.reviewNote ? (
                      <Tooltip title={`${A('reviewNote', '审批反馈')}：${r.reviewNote}`}>
                        <span style={{ cursor: 'help' }}>
                          <Pill tone={st.tone}>{st.label}</Pill>
                        </span>
                      </Tooltip>
                    ) : (
                      <Pill tone={st.tone}>{st.label}</Pill>
                    )}
                  </td>
                  <td style={{ height: ROW_H, padding: '0 14px', fontSize: 12.5, color: INK2 }}>{dt(r.createdAt)}</td>
                  <td style={{ height: ROW_H, padding: '0 14px' }}>
                    <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 6 }}>
                      <ActionButton
                        variant={canWithdraw ? 'default' : 'disabled'}
                        onClick={() => canWithdraw && onWithdraw(r)}
                        title={
                          canWithdraw
                            ? A('withdrawTip', '撤回后本单不再进入上层审批，可编辑后沿用原单号重提')
                            : A('withdrawDisabled', '当前状态不可撤回')
                        }
                      >
                        {A('withdraw', '撤回')}
                      </ActionButton>
                      <ActionButton
                        variant={canEdit ? 'accent' : 'disabled'}
                        onClick={() => canEdit && onEditResubmit(r)}
                        title={
                          canEdit
                            ? A('editResubmitTipWithdrawn', '修改内容后重新提交，沿用原单号与审批流')
                            : A('editResubmitDisabled', '仅被驳回 / 已撤回的申请可编辑并重新提交')
                        }
                      >
                        {A('editResubmit', '编辑并重新提交')}
                      </ActionButton>
                      <ActionButton variant={expanded ? 'accent' : 'default'} onClick={() => onToggleDetail(r)}>
                        {expanded ? A('progressCollapse', '收起进度') : A('progressView', '查看进度')}
                      </ActionButton>
                    </div>
                  </td>
                </tr>
                {expanded && (
                  <tr>
                    <td
                      colSpan={APPLY_COLS.length}
                      style={{ background: '#fff', borderTop: `1px solid ${LINE}`, padding: '12px 14px' }}
                    >
                      <RowDetail row={r} detail={detail} loading={detailLoading} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  </>
);

export default ApplyTable;
