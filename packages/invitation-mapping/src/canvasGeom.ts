/**
 * 画布视图的几何工具（纯函数，无 React 依赖）。
 *
 * 服务端 `getProjectElements` 返回的 `previewSchema` 就是「已注入项目级 elementBindings 的作品 schema」，
 * 与批量生成导出用的 effectiveBase 同源 —— 因此对话框里直接渲染它即可像素级对齐预览链路，
 * 不需要另建一套画布数据。
 */

/** schema 里参与画布渲染/命中的最小元素形状 */
export interface SchemaElementLike {
  id: string;
  type: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  visible?: boolean;
  text?: string;
  binding?: { key?: string; name?: string };
}

export interface SchemaPageLike {
  id?: string;
  name?: string;
  elements?: SchemaElementLike[];
}

/** 取作品页面列表（防御：schema 缺失 / pages 非数组时一律空数组） */
export function getProjectPages(previewSchema: unknown): SchemaPageLike[] {
  const pages = (previewSchema as { pages?: unknown } | null | undefined)?.pages;
  return Array.isArray(pages) ? (pages as SchemaPageLike[]) : [];
}

/** 取设计稿尺寸（缺省 375×667，与 SchemaRenderer 默认值一致） */
export function getProjectSize(previewSchema: unknown): { width: number; height: number } {
  const s = previewSchema as { width?: number; height?: number } | null | undefined;
  const width = typeof s?.width === 'number' && s.width > 0 ? s.width : 375;
  const height = typeof s?.height === 'number' && s.height > 0 ? s.height : 667;
  return { width, height };
}

/**
 * 等比适配缩放：铺满可用区但不放大超过 1（放大只会让描边/文字变粗，与编辑器视角不一致）。
 */
export function fitStageScale(width: number, height: number, maxW: number, maxH: number): number {
  if (!(width > 0) || !(height > 0)) return 1;
  return Math.min(maxW / width, maxH / height, 1);
}

/**
 * 是否为「可绑定对象」。
 *
 * 判定口径：文本元素（字段值最终替换的是文案）恒定可绑定；非文本元素仅在**历史上已带 C 绑定**时
 * 继续可点选（灰度兼容旧模板，避免存量绑定改不了）。图片/矩形等纯装饰点击视为空白 → 取消选中。
 */
export function isBindableElement(el: SchemaElementLike | null | undefined): boolean {
  if (!el || typeof el !== 'object' || !el.id) return false;
  if (el.visible === false) return false;
  return el.type === 'text' || !!el.binding?.key;
}

/**
 * 从 `previewSchema` 回填「画布视图」既有元素绑定。
 *
 * 服务端 `getProjectElements` 返回两组数据：
 * - `elements`：**模板基准 schema** 的元素快照（`bindingKey` = 模板自带 C 绑定）；
 * - `previewSchema`：已注入项目级 `elementBindings` 的同款 schema（`applyElementBindings`）。
 *
 * 因此「项目级 D 绑定」的判定是**两者之差**：`previewSchema` 元素上带着 binding，
 * 且与 `elements` 里的 `bindingKey` 不同（或基准根本没有该绑定）→ 就是用户手绑的。
 * 不能用「binding.key 是否出现在 health.vars 里」来判断：D 绑定直接落到名单字段 key，
 * 而 `guest_name` 这类标准字段同时又是模板变量 key，会被误判成模板绑定而漏回填
 * （2026-10-25 首次实现即踩此坑，B18 断言暴露）。
 *
 * @param baseElements 模板基准元素快照（`getProjectElements().elements`）；
 *   缺省时退化为「binding.key 不是模板变量 key」的保守判定。
 */
export function seedElementBindings(
  previewSchema: unknown,
  baseElements: Array<{ id: string; bindingKey?: string }> | null | undefined,
  vars?: Array<{ key: string }> | null,
): Record<string, { key: string; name?: string; listField?: string }> {
  const hasBase = Array.isArray(baseElements) && baseElements.length > 0;
  const baseKeyById = new Map((baseElements ?? []).map((e) => [e.id, e.bindingKey]));
  const varKeys = new Set((vars ?? []).map((v) => v.key));
  const out: Record<string, { key: string; name?: string; listField?: string }> = {};

  for (const page of getProjectPages(previewSchema)) {
    for (const el of page.elements ?? []) {
      const key = el.binding?.key;
      if (!key || !isBindableElement(el)) continue;
      if (hasBase) {
        // 与基准一致 = 模板自带绑定，不算项目级绑定
        if (baseKeyById.get(el.id) === key) continue;
      } else if (varKeys.has(key)) {
        continue;
      }
      out[el.id] = { key, name: el.binding?.name ?? key, listField: key };
    }
  }
  return out;
}
