/**
 * 变量 ↔ 名单字段「名称级」自动匹配（2026-10-25）。
 *
 * 背景：占位符在作品里既有 ASCII slug（`husband_name`）也有人类可读名（`丈夫姓名`），
 * 而名单列同样有 key（`husband_name`）与 label（`丈夫姓名`）。用户看到的是两侧的名称，
 * 因此自动匹配必须以**名称归一化后相等**为准，而不是要求两侧 key 完全相同。
 *
 * 归一化口径（严格按产品要求，不外扩）：
 *   1. NFKC 兼容分解 —— 全角→半角（`Ａ`→`a`、`１`→`1`）、兼容汉字/字母折叠；
 *   2. 忽略大小写；
 *   3. 抹掉所有空白（含不间断空格 U+00A0、零宽 U+200B–U+200D、BOM）；
 *   4. 抹掉常见分隔/包裹符（`_ - · • . , 、 : ： / \ ( ) （ ） [ ] 【 】 引号`），
 *      使 `husband_name` 与 `husband name`、`丈夫·姓名` 与 `丈夫姓名` 视为同一名称。
 *
 * 为什么不复用 core 的 `normalizeArabicPresentationForms`：那里刻意**只**折叠阿拉伯呈现形式，
 * 避免 NFKC 连带改写全角字符；而本处恰恰需要折叠全半角，语义相反，不能共用。
 */
import type { HealthCandidate, HealthVar } from './types';

/** 名称归一化（纯函数，导出以便单测与 E2E 复用） */
export function normalizeMatchKey(raw: string | null | undefined): string {
  return String(raw ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u00a0\u200b-\u200d\ufeff]+/g, '')
    .replace(/[_\-·•・.,，、:：/\\()（）\[\]【】"'“”‘’]+/g, '');
}

export interface AutoMatchResult {
  /** 自动命中并预填的映射（变量 key → 名单字段 key）；仅含原本**无映射**的变量 */
  matched: Record<string, string>;
  /** 命中变量 key 列表（UI 用于标示「自动匹配」） */
  matchedKeys: string[];
}

/**
 * 自动匹配。
 *
 * 契约：
 * - **已有映射（`existing`）一律不参与、不被覆盖** —— 用户此前的选择（含手动修正）优先级最高；
 * - 一对一：同一名单字段不会被两个变量同时命中（否则 `丈夫姓名`/`夫人姓名` 会同时落到 `姓名`）；
 * - 匹配源优先级：名称（name → label）优先于 key，命中即停。
 *
 * @param vars      作品占位符（health.vars）
 * @param candidates 名单可用列（health.candidates）
 * @param existing  当前已有映射（health.mapping）
 */
export function autoMatchVars(
  vars: HealthVar[],
  candidates: HealthCandidate[],
  existing: Record<string, string> = {},
): AutoMatchResult {
  const matched: Record<string, string> = {};
  const matchedKeys: string[] = [];
  if (!vars?.length || !candidates?.length) return { matched, matchedKeys };

  // 名单字段按归一化名称建索引；label 优先，key 兜底（同名冲突时先出现的胜出）
  const byName = new Map<string, string>();
  for (const c of candidates) {
    for (const alias of [c.label, c.key]) {
      const n = normalizeMatchKey(alias);
      if (n && !byName.has(n)) byName.set(n, c.key);
    }
  }

  const used = new Set<string>(Object.values(existing ?? {}));

  for (const v of vars) {
    if (existing?.[v.key]) continue;
    // 名称优先（name → label），再用 key 兜底
    const aliases = [v.name, v.label, v.key]
      .map((a) => normalizeMatchKey(a))
      .filter((a, i, arr) => !!a && arr.indexOf(a) === i);
    for (const alias of aliases) {
      const hit = byName.get(alias);
      if (hit && !used.has(hit)) {
        matched[v.key] = hit;
        matchedKeys.push(v.key);
        used.add(hit);
        break;
      }
    }
  }
  return { matched, matchedKeys };
}
