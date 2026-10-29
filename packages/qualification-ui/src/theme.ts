import type { ActorRole, PipelinePhase, StepState, RiskLevel } from '@h5design/qualification';

/** 品牌与中性色板（与 web / admin 既有着色口径一致，避免双端三套色） */
export const BRAND = {
  red: '#D24830',
  redDark: '#B23A22',
  ink1: '#2a2118',
  ink2: '#4c4236',
  ink3: '#6e5f4a',
  border: 'rgba(74,60,42,0.14)',
  borderSoft: 'rgba(74,60,42,0.08)',
  bg: '#fffefb',
  bgSoft: '#faf7f1',
  ok: '#0f5a4e',
  okBg: 'rgba(29,122,107,0.12)',
  bad: '#8f1d24',
  badBg: 'rgba(192,43,51,0.12)',
  warn: '#7a4d07',
  warnBg: 'rgba(183,122,22,0.14)',
  info: '#24478f',
  infoBg: 'rgba(43,88,192,0.12)',
  muted: '#6e5f4a',
  mutedBg: 'rgba(110,95,74,0.12)',
} as const;

/** 步骤状态着色 */
export function stepStateColor(state: StepState): { fg: string; bg: string } {
  switch (state) {
    case 'DONE':
      return { fg: BRAND.ok, bg: BRAND.okBg };
    case 'ACTIVE':
      return { fg: BRAND.red, bg: 'rgba(210,72,48,0.12)' };
    case 'FAILED':
      return { fg: BRAND.bad, bg: BRAND.badBg };
    case 'SKIPPED':
      return { fg: BRAND.muted, bg: BRAND.mutedBg };
    default:
      return { fg: BRAND.ink3, bg: BRAND.mutedBg };
  }
}

/** 步骤状态人读文案 */
export function stepStateText(state: StepState): string {
  switch (state) {
    case 'DONE':
      return '已完成';
    case 'ACTIVE':
      return '进行中';
    case 'FAILED':
      return '未通过';
    case 'SKIPPED':
      return '已跳过';
    default:
      return '待处理';
  }
}

/** 链路相位人读文案 */
export function phaseText(phase: PipelinePhase): string {
  switch (phase) {
    case 'SUCCESS':
      return '已通过';
    case 'FAILED':
      return '未通过';
    case 'CANCELLED':
      return '已取消';
    default:
      return '进行中';
  }
}

export const ROLE_LABEL: Record<ActorRole, string> = {
  USER: '申请人',
  AGENT: '代理商',
  ADMIN: '总台',
  SYSTEM: '系统',
  SERVICE_PROVIDER: '服务商',
};

export function responsibleLabel(r?: ActorRole | null): string {
  return r ? ROLE_LABEL[r] : '—';
}

/** 风险级别配色（与审批端 LEVEL_COLOR 同口径） */
export const LEVEL_COLOR: Record<RiskLevel, string> = {
  HIGH: BRAND.bad,
  MID: BRAND.warn,
  LOW: BRAND.ink3,
};
