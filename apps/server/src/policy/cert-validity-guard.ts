/**
 * 证件有效期「系统推导值」判定（服务端唯一出口）。
 *
 * 背景：2026-11-14 起「身份认证资料」在输入身份证号后会按周岁档位自动回填
 * 「有效期至 / 长期有效」（规则真源 `@h5design/qualification` 的 identity-cert-rules）。
 * 该值由证件号派生，不携带任何新的材料证据；
 * 若仍按「有效期变化 ⇒ 撤销材料校验结论」处理，用户「识别并填充 → 保存」后
 * 会立刻失去 identityMaterialVerified，高风险功能（发布 / 批量渲染 / 提现）随即 403。
 *
 * 因此写入侧统一用本函数区分两种情况：
 *  - 写入的有效期 == 按当前证件号 + 系统当天推导出的值 ⇒ 视为系统回填，**不撤销**；
 *  - 写入的有效期与推导值不一致（用户手工改成别的日期）⇒ 仍按材料变更处理，撤销 VERIFIED。
 *
 * 证件号 / 人像面 / 国徽面影像的变化不受本函数影响，一律撤销。
 */
import { computeCertValidity, parseIdCardBirthDate, systemToday } from '@h5design/qualification';

export interface DerivedCertValidity {
  expire: string;
  longTerm: boolean;
}

/**
 * 按证件号推导「有效期至 / 长期有效」；证件号不可解析时返回 null（无从判定）。
 * @param idCard 生效中的身份证号（写入后的值，未改则传现值）
 * @param today  计算基准日，默认本地当天
 */
export function deriveCertValidity(idCard?: string | null, today?: string): DerivedCertValidity | null {
  const birth = parseIdCardBirthDate(idCard ?? '');
  if (!birth) return null;
  const r = computeCertValidity(birth, today ?? systemToday());
  if (r.kind === 'UNKNOWN') return null;
  return { expire: r.expire, longTerm: r.longTerm };
}

/**
 * 本次写入的有效期 / 长期有效是否为「系统推导值」。
 * 两个字段都未提交时返回 false（调用方本就不会把它算作变化）。
 */
export function isDerivedCertValidityWrite(
  idCard: string | null | undefined,
  expire: string | null | undefined,
  longTerm: boolean | null | undefined,
  today?: string,
): boolean {
  const derived = deriveCertValidity(idCard, today);
  if (!derived) return false;
  const expireOk = expire === undefined || (expire ?? '') === derived.expire;
  const longTermOk = longTerm === undefined || !!longTerm === derived.longTerm;
  return expireOk && longTermOk;
}
