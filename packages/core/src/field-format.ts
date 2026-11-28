/**
 * 占位符字段值 · 地区格式化（文档《占位符管理-改造清单》§5 可选增强 / §7 多语言）
 *
 * 设计要点（已拍板：格式串优先 + locale 回落）：
 *  - **格式串优先**：注册表单语言 `defaultValue` 即格式串，形如 `YYYY年MM月DD日 HH:mm`
 *    或 `{province}{city}{detail}`。它本身带语言（管理员按当前语言录入），按串解析即可，
 *    不做运行时语言切换——与「UI 框架走 i18n、内容单语言录入」策略一致。
 *  - **locale 回落**：格式串为空 / 无有效 token 时，按当前 locale 用内置预设输出本地化值。
 *  - **纯函数、零依赖**：服务端批量渲染与浏览器实时预览共用，保证「预览所见 == 导出所得」。
 *  - **防御铁律**：无规则 / 无法解析 / 空值一律原样返回，绝不抛错、绝不改变既有取值行为。
 *
 * 值形态约束：`GuestData` 的值恒为 `string | null`，故 address 的结构化值以 JSON 字符串
 * 承载；纯文本地址直接透传（已是可显示文本，无需二次拼装）。
 */

/** 占位符值类型（与 PlaceholderRegistry.type 一致；仅 datetime/address 参与格式化） */
export type FieldValueType = 'text' | 'image' | 'datetime' | 'address';

/** 单字段格式化规则（来自注册表 key → { type, defaultValue }） */
export interface FieldFormatRule {
  type: FieldValueType;
  /** 格式串：datetime 用 YYYY/MM/DD/HH/mm token；address 用 {province}{city}{detail} 占位 */
  format?: string | null;
}

/** 格式化上下文：key → 规则。缺省 / 未命中 key 即视为"不格式化"。 */
export type FieldFormatContext = Record<string, FieldFormatRule>;

const LOCALE_TOKEN_RE = /YYYY|MM|DD|HH|mm/g;
const ADDRESS_TOKEN_RE = /\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g;

/** 是否为 zh 系 locale（zh-CN / zh / ug / kk-CN 等中文语境按中文预设回落） */
function isChineseLocale(locale?: string): boolean {
  if (!locale) return true;
  const l = locale.toLowerCase();
  // 只有明确的英文 / 拉丁语种走英文预设；其余（含中亚语言）回落中文日期习惯
  return !(l.startsWith('en') || l.startsWith('uz'));
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

const MONTHS_EN = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/**
 * 解析日期字符串为 Date。
 * 支持：ISO（含 T / Z）、YYYY-MM-DD、YYYY/MM/DD、YYYY年M月D日、纯时间戳。
 * 🔴 YYYY-MM-DD 手动拆解为本地日历日，避免 `new Date('2026-10-01')` 被当 UTC 引发跨日。
 */
function parseDate(raw: string): Date | null {
  const s = raw.trim();
  if (!s) return null;
  // YYYY-MM-DD / YYYY/MM/DD / YYYY.MM.DD（可带时间）
  const m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/);
  if (m) {
    const [, y, mo, d, hh, mi] = m;
    const date = new Date(Number(y), Number(mo) - 1, Number(d), Number(hh ?? 0), Number(mi ?? 0));
    if (
      date.getFullYear() === Number(y) &&
      date.getMonth() === Number(mo) - 1 &&
      date.getDate() === Number(d)
    ) return date;
    return null;
  }
  // YYYY年M月D日
  const cn = s.match(/^(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?/);
  if (cn) {
    const date = new Date(Number(cn[1]), Number(cn[2]) - 1, Number(cn[3]));
    if (!Number.isNaN(date.getTime())) return date;
    return null;
  }
  // 纯时间戳
  if (/^\d{10,13}$/.test(s)) {
    const n = Number(s);
    const date = new Date(s.length === 10 ? n * 1000 : n);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  // ISO 兜底（含时区）
  const iso = new Date(s);
  return Number.isNaN(iso.getTime()) ? null : iso;
}

/** 按格式串渲染日期；格式串无 token 时按 locale 预设 */
function formatDatetime(raw: string, format: string | null | undefined, locale?: string): string {
  const date = parseDate(raw);
  if (!date) return raw; // 防御：无法解析 → 原样（不破坏 D2 空值隐藏）

  const y = date.getFullYear();
  const mo = date.getMonth() + 1;
  const d = date.getDate();
  const hh = date.getHours();
  const mi = date.getMinutes();
  const hasTime = hh !== 0 || mi !== 0;

  if (format && format.trim()) {
    const tokens = format.match(LOCALE_TOKEN_RE);
    if (tokens && tokens.length) {
      return format.replace(LOCALE_TOKEN_RE, (t) => {
        switch (t) {
          case 'YYYY': return String(y);
          case 'MM': return pad(mo);
          case 'DD': return pad(d);
          case 'HH': return pad(hh);
          case 'mm': return pad(mi);
          default: return t;
        }
      });
    }
    // 格式串有内容但无 token（如「吉日」）→ 视作字面量，直接返回
    return format;
  }

  // locale 预设回落
  if (isChineseLocale(locale)) {
    return `${y}年${mo}月${d}日${hasTime ? ` ${pad(hh)}:${pad(mi)}` : ''}`;
  }
  const month = MONTHS_EN[date.getMonth()] ?? String(mo);
  return `${month} ${d}, ${y}${hasTime ? ` ${pad(hh)}:${pad(mi)}` : ''}`;
}

/**
 * 地址格式化：
 *  - 格式串为 {xxx} 模板且值是 JSON 对象字符串 → 按模板填充，缺失字段留空并折叠多余空格；
 *  - 否则（纯文本地址 / 无法解析）→ 原样透传。
 */
function formatAddress(raw: string, format: string | null | undefined): string {
  if (!format || !format.trim()) return raw;
  const tokens = format.match(ADDRESS_TOKEN_RE);
  if (!tokens || !tokens.length) return raw;

  let obj: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      obj = parsed as Record<string, unknown>;
    }
  } catch {
    return raw; // 纯文本地址已可显示，直接透传
  }
  if (!obj) return raw;

  const out = format.replace(ADDRESS_TOKEN_RE, (_m, key: string) => {
    const v = obj![key];
    return v == null ? '' : String(v);
  });
  // 折叠占位缺失留下的连续空格，trim 首尾
  return out.replace(/\s{2,}/g, ' ').trim();
}

/**
 * 按格式化上下文渲染单个字段值。
 *
 * @param key 占位符 key（用于查 rule）
 * @param raw 取值链拿到的原始值（string | null | undefined）
 * @param ctx 格式化上下文；缺省 / 未命中 / 非 datetime|address → 原样返回
 * @param locale 当前语言（仅格式串缺失时用于预设回落）
 */
export function formatFieldValue(
  key: string,
  raw: string | null | undefined,
  ctx?: FieldFormatContext | null,
  locale?: string,
): string | null | undefined {
  if (raw == null || raw === '') return raw;
  const rule = ctx?.[key];
  if (!rule || (rule.type !== 'datetime' && rule.type !== 'address')) return raw;
  const text = String(raw);
  if (rule.type === 'datetime') return formatDatetime(text, rule.format, locale);
  return formatAddress(text, rule.format);
}
