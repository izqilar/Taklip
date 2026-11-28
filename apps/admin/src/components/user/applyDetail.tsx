/**
 * 「资格申请 / 我的申请」行数据结构 + 展开详情（申请内容 / 状态 / 当前阶段要求 / 流转记录）。
 *
 * 被运营端「用户视角」(UserApply) 与「服务商资质中心 · 资格申请」(SpQualificationApply)
 * 共用，确保两端折叠/展开后的三块面板完全一致（字段结构、记录展示、状态操作规则一致）。
 *
 * 状态口径统一取自共享内核 `@h5design/qualification`：
 *   · JOIN 隧道 → joinStatusMeta（PENDING=待接收 …）
 *   · 入驻 / 资格升级 → statusMeta（FIRST_PENDING=待初审 …）
 * 历史缺陷：本文件曾自维护 `APP_STATUS` map，导致 JOIN 的 PENDING 在运营端显示「待接收」、
 * 在 web 端直出原始枚举 `PENDING`——现已删除本地 map，双端同源。
 *
 * 依赖共享组件 @h5design/qualification-ui 的 UpgradeProgressTracker / TransitionTimeline /
 * StageRequirementsPanel（纯渲染、零请求），不引入任何宿主 Tailwind 依赖。
 */
import type { CSSProperties } from 'react';
import { joinStatusMeta, statusMeta, roleLabelMeta, buildApplyContentFields } from '@h5design/qualification';
import { Pill, type PillTone } from '../ui/Pill';
import { Panel } from '../ui/Panel';
import { T } from '../../config/theme';
import { t } from '../../i18n/t';
import { UpgradeProgressTracker, TransitionTimeline, StageRequirementsPanel, ApplyContentPanel } from '@h5design/qualification-ui';

const A = (k: string, zh: string) => t(`common:userCenter.apply.${k}`, zh);
const dt = (v: any) => (v ? new Date(v).toLocaleString('zh-CN', { hour12: false }) : '—');

export type ApplyKind = 'JOIN' | 'SETTLE';
/** CONSOLE = 管理总台（平台自有虚拟团队，orgId 固定 'console'）。
 *  与 web `ApplyForm.tsx` 的 OrgLayer 严格同枚举：仅「加入」隧道可选，无辖区、无归属团队。 */
export type OrgLayer = 'PROVIDER' | 'AGENT' | 'CONSOLE';

/** 「我的申请」行视图模型（两个运营端视角各自把接口数据映射成该形状） */
export interface ApplyRowView {
  id: string;
  code: string;
  kind: ApplyKind;
  /** 加入：目标团队名；入驻：服务商 / 代理商（层标签） */
  orgName: string;
  layer: OrgLayer;
  status: string;
  createdAt: string;
  reviewNote?: string | null;
  /** 完整行政链（新疆维吾尔自治区 / 昌吉回族自治州 / 昌吉市），表格内只展示末级短名 */
  regionLabel?: string | null;
}

/** 兼容旧命名（部分调用点按 ApplyRow 引用） */
export type ApplyRow = ApplyRowView;

/** 内核 tone → 运营端 Pill tone（info 无对应色，归入中性） */
const pillTone = (tone: string): PillTone =>
  tone === 'ok' ? 'ok' : tone === 'warn' ? 'warn' : tone === 'bad' ? 'bad' : 'mut';

/** 状态徽章文案 + 色调（JOIN / SETTLE 各取自共享内核，禁止本地再建 map） */
export function applyStatusView(kind: ApplyKind, status: string): { tone: PillTone; label: string } {
  const meta = kind === 'JOIN' ? joinStatusMeta(status) : statusMeta(status);
  return { tone: pillTone(meta.tone), label: t(meta.i18nKey, meta.label) };
}

/**
 * 角色徽章文案 —— 两个视角共用的唯一实现。
 * 历史缺陷：① 用户视角硬编码「普通用户」，服务商视角另写一份 roleLabelOf；
 *          ② 服务商视角的 profile 不带 role 时回落「普通用户」，把服务商显示成普通用户。
 * 现统一由内核 roleLabelMeta 提供键 + 兜底文案（与 web 端同源），运营端只负责翻译。
 */
export const roleLabelOf = (role?: string | null): string => {
  const meta = roleLabelMeta(role);
  return A(meta.key, meta.label);
};

/**
 * 视察对象的「姓名」段 —— 对象检索条回填的 label 形如「Matao（普通用户·13900009988）」，
 * 直接把它当姓名展示会让运营端申请人列变成 `Matao（普通用户·13900009988）· 普通用户`，
 * 与 web 端的 `Matao · 普通用户` 不一致。
 *
 * 历史缺陷：UserApply / SpQualificationApply 曾直接用 `objectScope.label` 作 displayName
 * （顶栏 LayerHeader 已做 `split('（')[0]` 处理，两处口径不一）。此处抽成唯一实现，全端复用。
 */
export function scopeDisplayName(scope?: { label?: string } | null): string {
  const raw = scope?.label ?? '';
  return raw.split('（')[0].split('(')[0].trim();
}

/**
 * 无 progress 时的轻量状态链（JOIN 隧道等），与 web 端 StatusChain **逐像素对齐**：
 * 图标化节点（圆形徽标 + 下方文案 / 时间）→ 短横线连接，已完成=青底对勾、当前=朱砂实心、
 * 未到=米色描边。历史缺陷：此前是「✓ 已提交 · 时间 → 状态胶囊」的线性文字流，与 web 不一致。
 */
export const StatusChainAdmin = ({ detail, kind }: { detail: any; kind: ApplyKind }) => {
  const meta = kind === 'JOIN' ? joinStatusMeta(detail.status) : statusMeta(detail.status);
  const resultState =
    detail.status === 'APPROVED' ? 'DONE' : detail.status === 'REJECTED' ? 'FAILED' : 'MUTED';
  const nodes = [
    {
      key: 'submit',
      label: A('chainSubmitted', '已提交'),
      state: 'DONE',
      at: detail.createdAt ?? null,
    },
    {
      key: 'waiting',
      label: A('chainWaiting', '待受理'),
      state: detail.reviewedAt ? 'DONE' : detail.status === 'PENDING' ? 'ACTIVE' : 'MUTED',
      at: detail.reviewedAt ?? null,
    },
    ...(meta.terminal
      ? [
          {
            key: 'result',
            label: applyStatusView(kind, detail.status).label,
            state: resultState,
            at: detail.reviewedAt ?? null,
          },
        ]
      : []),
  ];
  const currentKey = meta.terminal ? 'result' : 'waiting';

  const DOT: Record<string, CSSProperties> = {
    DONE: { borderColor: '#14676b', background: '#14676b', color: '#fff' },
    ACTIVE: { borderColor: '#D24830', background: '#D24830', color: '#fff' },
    FAILED: { borderColor: '#c02b33', background: '#c02b33', color: '#fff' },
    MUTED: { borderColor: '#c9bda8', background: '#e6ded0', color: '#6e5f4a' },
  };
  const dtShort = (v: any) =>
    v
      ? new Date(v).toLocaleString('zh-CN', {
          hour12: false,
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
        })
      : null;

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start' }}>
      {nodes.map((n, i) => (
        <div key={n.key} style={{ display: 'flex', alignItems: 'flex-start' }}>
          <div style={{ width: 66, flex: 'none', textAlign: 'center' }}>
            <div
              style={{
                margin: '0 auto',
                width: 26,
                height: 26,
                borderRadius: '50%',
                border: '2px solid',
                display: 'grid',
                placeItems: 'center',
                fontSize: 12,
                fontWeight: 700,
                ...(DOT[n.state] ?? DOT.MUTED),
                ...(n.key === currentKey ? { boxShadow: '0 0 0 2px rgba(210,72,48,0.25)' } : null),
              }}
            >
              {n.state === 'DONE' ? '✓' : n.state === 'FAILED' ? '✕' : i + 1}
            </div>
            <div
              style={{
                marginTop: 4,
                fontSize: 12,
                fontWeight: 600,
                color: n.key === currentKey ? '#2a2118' : '#4c4236',
              }}
            >
              {n.label}
            </div>
            {dtShort(n.at) ? (
              <div style={{ marginTop: 2, fontSize: 10.5, color: '#8b7c68' }}>{dtShort(n.at)}</div>
            ) : null}
          </div>
          {i < nodes.length - 1 && (
            <div
              style={{ marginTop: 12, width: 26, height: 2, background: 'rgba(74,60,42,0.18)', flex: 'none' }}
            />
          )}
        </div>
      ))}
    </div>
  );
};

/**
 * 「申请内容」板块字段 —— 与 web 端 `Apply.tsx` 共用同一共享真源 `buildApplyContentFields()`。
 * 值优先取详情响应（申请单落库值），行模型作兜底；运营端用户视角与服务商视角同款。
 */
const applyContentFieldsOf = (row: ApplyRowView, detail: any) =>
  buildApplyContentFields({
    kind: row.kind,
    layer: row.layer,
    orgName: detail?.orgName ?? row.orgName ?? null,
    regionLabel: detail?.regionLabel ?? row.regionLabel ?? null,
    reason: detail?.reason ?? null,
    serviceScopes: detail?.serviceScopes ?? null,
    tr: (k, fb) => A(k, fb),
    scopeLabel: (v) => t(`common:userCenter.svc.${v.toLowerCase()}`, v),
  });

/** 展开详情：申请内容 / 状态 / 当前阶段要求 / 流转记录 四块 */
export const RowDetail = ({ row, detail, loading }: { row: ApplyRowView; detail: any; loading: boolean }) => {
  if (loading)
    return <div style={{ padding: 16, color: T.ink3, fontSize: 13 }}>{A('loading', '加载中…')}</div>;
  if (!detail)
    return <div style={{ padding: 16, color: T.down, fontSize: 13 }}>{A('loadFailed', '进度加载失败')}</div>;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '4px 4px 8px' }}>
      {/* 申请内容：位于「状态」板块上方，字段按「业务申请表单」填写内容动态生成 */}
      <ApplyContentPanel
        title={A('contentTitle', '申请内容')}
        fields={applyContentFieldsOf(row, detail)}
      />
      <Panel title={A('progressStatusTitle', '状态')} titleBg="#d4f5ff">
        <div style={{ padding: '10px 14px' }}>
          {detail.progress ? (
            <UpgradeProgressTracker progress={detail.progress} />
          ) : (
            <StatusChainAdmin detail={detail} kind={row.kind} />
          )}
        </div>
      </Panel>
      <Panel title={A('progressStageReq', '当前阶段要求')} titleBg="#fff3dc">
        <div style={{ padding: '10px 14px' }}>
          {detail.progress ? (
            <StageRequirementsPanel
              stage={detail.progress.steps?.[detail.progress.currentStep - 1]?.stage}
              kind={row.layer === 'AGENT' ? 'agent' : 'provider'}
              stageChecks={detail.stageChecks ?? []}
            />
          ) : (
            <div style={{ fontSize: 12.5, color: T.ink3 }}>{A('stageReqEmpty', '该类型申请无阶段校验要求，等待受理方处理即可')}</div>
          )}
        </div>
      </Panel>
      <Panel title={A('progressTimeline', '流转记录')} titleBg="#ffedfb">
        <div style={{ padding: '10px 14px' }}>
          {(detail.transitions ?? []).length ? (
            <TransitionTimeline transitions={detail.transitions ?? []} />
          ) : (
            <div style={{ fontSize: 12.5, color: T.ink3 }}>{A('transitionEmpty', '暂无流转记录')}</div>
          )}
        </div>
      </Panel>
    </div>
  );
};
