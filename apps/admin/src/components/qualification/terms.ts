/**
 * 入驻 / 升级管线术语与色板（审批端单一真源适配器）。
 *
 * 背景：此前 `qualificationDetail.tsx` 与 `agentQualifications.tsx` 各维护一份
 * `STATUS_TEXT` / `RISK_TEXT`，且与申请端 `Apply.tsx` 的第三份口径不一致；
 * `RISK_TEXT` 还只登记了 4 个旧码，其余码被原样透传成英文原始串（如 `CERT_EXPIRED`）。
 *
 * 现在全部收敛到共享内核 `@h5design/qualification` 的注册表：
 *  - `statusLabel` 状态术语；
 *  - `riskLabel` 风险旗标术语（含旧码兼容映射）；
 *  - `statusTone` 状态配色。
 */
import { statusMeta, riskFlagMeta } from '@h5design/qualification';

/** 历史码兼容：后端早期写入的旧键，逐步由统一码表取代，此处保留映射避免显示成裸码 */
const LEGACY_RISK_TEXT: Record<string, string> = {
  DUPLICATE_CERT_NO: '重复证件号（旧码）',
  NO_COVERAGE: '辖区无代理商覆盖（旧码）',
};

export function statusLabel(s?: string | null): string {
  if (!s) return '—';
  const meta = statusMeta(s);
  return meta.raw === s ? meta.label : s;
}

export function riskLabel(code?: string | null): string {
  if (!code) return '—';
  return riskFlagMeta(code)?.label ?? LEGACY_RISK_TEXT[code] ?? code;
}

/** 状态徽章配色（与申请端 tone 同口径，取自共享内核注册表） */
export function statusTone(s?: string | null): { bg: string; fg: string } {
  switch (statusMeta(s ?? '').tone) {
    case 'ok':
      return { bg: 'rgba(29,122,107,0.12)', fg: '#0f5a4e' };
    case 'bad':
      return { bg: 'rgba(192,43,51,0.12)', fg: '#8f1d24' };
    case 'muted':
      return { bg: 'rgba(110,95,74,0.12)', fg: '#6e5f4a' };
    case 'info':
      return { bg: 'rgba(43,88,192,0.12)', fg: '#24478f' };
    default:
      return { bg: 'rgba(183,122,22,0.14)', fg: '#7a4d07' };
  }
}

/** 风险级别配色 */
export const LEVEL_COLOR: Record<string, string> = {
  HIGH: '#8f1d24',
  MID: '#7a4d07',
  LOW: '#6e5f4a',
};
