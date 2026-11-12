/**
 * 区域短名（「我的申请」主体名称后缀用）—— web 端与运营端共用同一口径。
 *
 * 申请记录里的区域是完整行政链（`regionLabel` = 「新疆维吾尔自治区 / 昌吉回族自治州 / 昌吉市」），
 * 表格里展示完整链会把一行撑满，故取「末级行政区去后缀」的短名（→「昌吉」）。
 * 该规则只做展示，不参与任何权限或业务判定（区域治理仍以 `regionPath` 为准）。
 */

/** 行政区后缀，按「长的优先」排列，避免「自治区」先被「区」截断 */
const REGION_SUFFIXES = [
  '维吾尔自治区',
  '回族自治区',
  '壮族自治区',
  '特别行政区',
  '自治州',
  '自治县',
  '自治旗',
  '自治区',
  '省',
  '市',
  '旗',
  '盟',
  '区',
  '县',
];

/**
 * 取区域短名：
 *   「新疆维吾尔自治区 / 昌吉回族自治州 / 昌吉市」→「昌吉」
 *   「北京市 / 北京市 / 朝阳区」→「朝阳」
 * 空值返回空串（调用方用 filter(Boolean) 拼接，不产生悬空分隔符）。
 */
export function regionShortLabel(raw?: string | null): string {
  if (!raw) return '';
  const parts = String(raw)
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);
  let name = parts[parts.length - 1] ?? '';
  if (!name) return '';
  const hit = REGION_SUFFIXES.find((suf) => name.length > suf.length && name.endsWith(suf));
  if (hit) name = name.slice(0, -hit.length);
  // 「昌吉回族」这类残留的民族前缀：仅当剩余长度足够时才继续裁剪，避免把「回族」本身裁空
  if (name.length >= 3 && name.endsWith('族')) name = name.slice(0, -1);
  return name;
}

/** 以「 · 」拼接非空片段（主体名称：主体名 · 角色层 · 区域短名） */
export function joinParts(...parts: (string | null | undefined)[]): string {
  return parts
    .map((p) => (p ?? '').toString().trim())
    .filter(Boolean)
    .join(' · ');
}
