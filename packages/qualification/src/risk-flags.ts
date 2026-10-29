import type { RiskLevel } from './types';

export interface RiskFlagMeta {
  code: string;
  level: RiskLevel;
  /** 审批端默认中文说明（无具体数值） */
  label: string;
  /** i18n key */
  i18nKey: string;
}

/**
 * 风险 / 校验旗标统一码表（单一真源）。
 *
 * 修复现状缺陷：① 提交侧与预检侧码不一致；
 * ② admin `RISK_TEXT` 仅覆盖 4 个码，其余码被原样透传为英文原始串。
 * 双端一律从本表解析，未登记码回落 `{ code }` 并由开发期告警发现。
 */
export const RISK_FLAG_REGISTRY: Record<string, RiskFlagMeta> = {
  MATERIAL_MISSING: {
    code: 'MATERIAL_MISSING',
    level: 'HIGH',
    label: '资质材料缺失',
    i18nKey: 'qualification.risk.MATERIAL_MISSING',
  },
  NO_REGION: {
    code: 'NO_REGION',
    level: 'HIGH',
    label: '未填写开展服务区域',
    i18nKey: 'qualification.risk.NO_REGION',
  },
  NO_AGENT_COVERAGE: {
    code: 'NO_AGENT_COVERAGE',
    level: 'MID',
    label: '所选区域暂无代理商覆盖',
    i18nKey: 'qualification.risk.NO_AGENT_COVERAGE',
  },
  DUPLICATE_SUBJECT: {
    code: 'DUPLICATE_SUBJECT',
    level: 'HIGH',
    label: '证件号已存在入驻主体，疑似重复入驻',
    i18nKey: 'qualification.risk.DUPLICATE_SUBJECT',
  },
  DUPLICATE_PENDING: {
    code: 'DUPLICATE_PENDING',
    level: 'MID',
    label: '证件号存在他人在途申请，需人工比对',
    i18nKey: 'qualification.risk.DUPLICATE_PENDING',
  },
  CERT_EXPIRED: {
    code: 'CERT_EXPIRED',
    level: 'HIGH',
    label: '证件已过期',
    i18nKey: 'qualification.risk.CERT_EXPIRED',
  },
  ACCOUNT_ABNORMAL: {
    code: 'ACCOUNT_ABNORMAL',
    level: 'HIGH',
    label: '申请人账户状态异常',
    i18nKey: 'qualification.risk.ACCOUNT_ABNORMAL',
  },
  RESUBMIT_HISTORY: {
    code: 'RESUBMIT_HISTORY',
    level: 'LOW',
    label: '申请人存在历史驳回 / 撤回记录',
    i18nKey: 'qualification.risk.RESUBMIT_HISTORY',
  },
  REGION_CONFLICT: {
    code: 'REGION_CONFLICT',
    level: 'HIGH',
    label: '代理辖区与既有代理商重叠',
    i18nKey: 'qualification.risk.REGION_CONFLICT',
  },
};

export const RISK_FLAG_CODES = Object.keys(RISK_FLAG_REGISTRY);

export function riskFlagMeta(code: string): RiskFlagMeta | null {
  return RISK_FLAG_REGISTRY[code] ?? null;
}

/** 预检结论（人工裁定提示） */
export type PrecheckSuggestion = 'MANUAL_REQUIRED' | 'REVIEW_CAREFULLY' | 'CLEAN';

export function suggestByFlags(items: { level: RiskLevel }[]): PrecheckSuggestion {
  if (items.some((i) => i.level === 'HIGH')) return 'MANUAL_REQUIRED';
  return items.length ? 'REVIEW_CAREFULLY' : 'CLEAN';
}
