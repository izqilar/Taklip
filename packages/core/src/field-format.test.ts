/**
 * 占位符地区格式化单测（改造清单 §5 / §7）
 * 运行：pnpm --filter @h5design/core run test
 *
 * 覆盖：格式串优先、locale 回落、地址模板/纯文本、防御分支、personalize 集成与向后兼容。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { formatFieldValue, type FieldFormatContext } from './field-format';
import { resolveBindingValue, personalizeSchema } from './personalize';
import type { Project, TextElement } from './schema';

const ctx: FieldFormatContext = {
  weddingDate: { type: 'datetime', format: 'YYYY年MM月DD日 HH:mm' },
  weddingDateShort: { type: 'datetime', format: 'YYYY-MM-DD' },
  weddingDateLiteral: { type: 'datetime', format: '吉日' },
  weddingAddr: { type: 'address', format: '{province}{city}{detail}' },
  guest_name: { type: 'text' },
};

/* ───────── datetime ───────── */

test('datetime：格式串优先渲染中文日期时间', () => {
  assert.equal(
    formatFieldValue('weddingDate', '2026-10-01T09:05:00', ctx, 'en'),
    '2026年10月01日 09:05',
  );
});

test('datetime：格式串不含时间 token 时不输出时间', () => {
  assert.equal(
    formatFieldValue('weddingDateShort', '2026/1/2', ctx, 'zh-CN'),
    '2026-01-02',
  );
});

test('datetime：格式串无 token 视作字面量', () => {
  assert.equal(
    formatFieldValue('weddingDateLiteral', '2026-10-01', ctx),
    '吉日',
  );
});

test('datetime：无格式串 → 中文 locale 预设', () => {
  const c: FieldFormatContext = { d: { type: 'datetime', format: null } };
  assert.equal(formatFieldValue('d', '2026-10-01', c, 'zh-CN'), '2026年10月1日');
  assert.equal(formatFieldValue('d', '2026-10-01T18:30:00', c, 'zh'), '2026年10月1日 18:30');
});

test('datetime：无格式串 → 英文 locale 预设', () => {
  const c: FieldFormatContext = { d: { type: 'datetime', format: null } };
  assert.equal(formatFieldValue('d', '2026-10-01', c, 'en'), 'October 1, 2026');
  assert.equal(formatFieldValue('d', '2026-10-01T08:07:00', c, 'en-US'), 'October 1, 2026 08:07');
});

test('datetime：无法解析的源值原样返回（防御，不破坏 D2）', () => {
  assert.equal(formatFieldValue('weddingDate', '待定', ctx, 'zh-CN'), '待定');
});

test('datetime：中文年月日源串可解析', () => {
  assert.equal(
    formatFieldValue('weddingDateShort', '2026年12月25日', ctx),
    '2026-12-25',
  );
});

/* ───────── address ───────── */

test('address：JSON 值按 {token} 模板填充', () => {
  const raw = JSON.stringify({ province: '新疆', city: '乌鲁木齐', detail: '友好南路1号' });
  assert.equal(
    formatFieldValue('weddingAddr', raw, ctx),
    '新疆乌鲁木齐友好南路1号',
  );
});

test('address：模板缺字段时折叠多余空格', () => {
  const raw = JSON.stringify({ province: '北京', detail: '朝阳区' });
  assert.equal(
    formatFieldValue('weddingAddr', raw, ctx),
    '北京朝阳区',
  );
});

test('address：纯文本地址原样透传（JSON 解析失败）', () => {
  assert.equal(
    formatFieldValue('weddingAddr', '新疆乌鲁木齐市友好南路1号', ctx),
    '新疆乌鲁木齐市友好南路1号',
  );
});

test('address：无格式串 → 原样返回', () => {
  const c: FieldFormatContext = { a: { type: 'address', format: null } };
  assert.equal(formatFieldValue('a', '某酒店三楼', c), '某酒店三楼');
});

/* ───────── 防御 / 向后兼容 ───────── */

test('空值 / 无规则 / text 类型 → 原样返回', () => {
  assert.equal(formatFieldValue('weddingDate', '', ctx), '');
  assert.equal(formatFieldValue('weddingDate', null, ctx), null);
  assert.equal(formatFieldValue('notRegistered', '2026-10-01', ctx), '2026-10-01');
  assert.equal(formatFieldValue('guest_name', '张三', ctx), '张三');
});

test('resolveBindingValue：不传 fmt 时行为完全不变（向后兼容）', () => {
  assert.equal(resolveBindingValue('weddingDate', { weddingDate: '2026-10-01' } as never), '2026-10-01');
  assert.equal(resolveBindingValue('guest_name', { guest_name: '张三' } as never), '张三');
});

test('resolveBindingValue：传 fmt 时对 datetime 键套用格式化', () => {
  assert.equal(
    resolveBindingValue('weddingDate', { weddingDate: '2026-10-01' } as never, undefined, undefined, { ctx, locale: 'zh-CN' }),
    '2026年10月01日 00:00',
  );
});

test('resolveBindingValue：fallback 值同样套用格式化', () => {
  assert.equal(
    resolveBindingValue('weddingDate', {} as never, undefined, '2026-10-01', { ctx, locale: 'zh-CN' }),
    '2026年10月01日 00:00',
  );
});

/* ───────── personalizeSchema 集成 ───────── */

function oneVarTemplate(key: string): Project {
  const el: TextElement = {
    id: 'e1',
    type: 'text',
    name: '变量',
    x: 0, y: 0, width: 100, height: 40, rotation: 0, opacity: 1, visible: true,
    text: '初值',
    fill: '#000',
    fontSize: 20,
    binding: { key },
  } as unknown as TextElement;
  return {
    id: 'tpl_ff',
    name: '格式化测试模板',
    pages: [{ id: 'p1', name: '页1', background: '#fff', elements: [el] }],
    width: 375,
    height: 667,
  } as unknown as Project;
}

test('personalizeSchema：fmt 贯穿到元素文本', () => {
  const out = personalizeSchema(
    oneVarTemplate('weddingDate'),
    { data: { weddingDate: '2026-10-01' } as never },
    undefined,
    { ctx, locale: 'zh-CN' },
  );
  assert.equal((out.pages[0].elements[0] as TextElement).text, '2026年10月01日 00:00');
});

test('personalizeSchema：不传 fmt 保持原值', () => {
  const out = personalizeSchema(
    oneVarTemplate('weddingDate'),
    { data: { weddingDate: '2026-10-01' } as never },
  );
  assert.equal((out.pages[0].elements[0] as TextElement).text, '2026-10-01');
});
