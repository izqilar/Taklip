/**
 * 客户端占位符引擎（对齐 packages/core/src/personalize.ts 的纯函数语义）。
 *
 * H5 / 小程序无法直接 import React + Konva 的 @h5design/render，
 * 但 binding 收集与替换是纯数据操作，这里按同一契约实现：
 * - 唯一真源：元素 binding.key（迁移后存量 bind 已转换为 binding）
 * - sample 取元素原 text，fallback 取 binding.fallback ?? 原 text
 * - 替换只改 text / src，不改版式、颜色、坐标
 */
import type { Binding, ProjectSchema, SchemaElement } from './api';

export interface VariableField {
  key: string;
  label: string;
  sample: string;
  fallback: string;
  elementIds: string[];
  type: 'text' | 'image';
  required: boolean;
  fit: 'clip' | 'shrink' | 'wrap';
}

/** 收集模板中所有占位符，按出现顺序去重（首元素决定样例）。 */
export function collectFields(schema: ProjectSchema | null | undefined): VariableField[] {
  const out: VariableField[] = [];
  const index = new Map<string, VariableField>();
  for (const page of schema?.pages ?? []) {
    for (const el of page.elements ?? []) {
      const key = el.binding?.key;
      if (!key) continue;
      let f = index.get(key);
      if (!f) {
        const isImage = el.type === 'image' || (!!el.src && !el.text);
        const sample = resolveDesignValue(el);
        f = {
          key,
          label: el.binding?.name || key,
          sample,
          fallback: el.binding?.fallback ?? sample,
          elementIds: [],
          type: isImage ? 'image' : 'text',
          required: !!el.binding?.required,
          fit: el.binding?.fit ?? 'shrink',
        };
        index.set(key, f);
        out.push(f);
      }
      if (!f.sample) f.sample = resolveDesignValue(el);
      f.elementIds.push(el.id);
    }
  }
  return out;
}

/** 设计态值：文本取 text，图片取 src。 */
function resolveDesignValue(el: SchemaElement): string {
  if (el.type === 'text' && typeof el.text === 'string') return el.text;
  if (typeof el.src === 'string') return el.src;
  return '';
}

/**
 * 把用户填写的值注入 schema，返回新 schema（不改原对象）。
 * values: binding.key → 用户输入值
 */
export function personalize(
  schema: ProjectSchema,
  values: Record<string, string>,
): ProjectSchema {
  const next = JSON.parse(JSON.stringify(schema)) as ProjectSchema;
  for (const page of next.pages ?? []) {
    for (const el of page.elements ?? []) {
      const key = el.binding?.key;
      if (!key) continue;
      const val = values[key];
      if (val === undefined || val === '') continue;
      if (el.type === 'text') {
        el.text = val;
      } else if (el.type === 'image' || el.src !== undefined) {
        el.src = val;
      }
    }
  }
  return next;
}

/** 是否有可用占位符（模板准入）。 */
export function hasBindings(schema: ProjectSchema | null | undefined): boolean {
  return collectFields(schema).length > 0;
}
