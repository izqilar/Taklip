/**
 * 采集字段设计单测（纯 Node，无框架依赖）
 * 运行：pnpm --filter @h5design/core run test
 *
 * 覆盖「活动设计」字段选择器的核心契约：控件派生 / 快照构建 / 反推 / 服务端清洗。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  COLLECT_CONTROL_KINDS,
  COLLECT_FIELD_MAX,
  COLLECT_KEY_RE,
  MEMBER_FIELD_BY_COLLECT_KEY,
  MEMBER_FIELD_FALLBACK,
  MEMBER_FIELD_ORDER,
  MEMBER_STRUCTURAL_FIELDS,
  buildCollectDefs,
  buildMemberFormItems,
  buildMemberListColumns,
  collectKindFor,
  collectKeysFromDefs,
  deriveMemberTitle,
  kindNeedsValues,
  memberFieldsFromDefs,
  sanitizeCollectFieldDefs,
  unmappedCollectKeys,
  type CollectRegistryEntry,
  type CollectFieldDef,
  type MemberFormItem,
} from './collect-fields';
import { GUEST_FIELD_DEFS } from './guest-fields';

const entries: CollectRegistryEntry[] = [
  { key: 'guest_name', label: '姓名', type: 'text', scope: 'record', requiredDef: true },
  { key: 'guest_title', label: '称谓', type: 'text', scope: 'record', requiredDef: false },
  { key: 'gender', label: '性别', type: 'text', scope: 'record', requiredDef: false },
  { key: 'unit', label: '单位', type: 'text', scope: 'record' },
  { key: 'table_no', label: '桌号', type: 'text', scope: 'record' },
  { key: 'phone', label: '手机号', type: 'text', scope: 'record', hint: '11 位手机号' },
  { key: 'address', label: '地址', type: 'address', scope: 'record' },
  { key: 'wechat', label: '微信号', type: 'text', scope: 'record' },
  { key: 'remark', label: '备注', type: 'text', scope: 'record' },
];

test('collectKindFor：称谓派生为 auto（不采集，按性别填充）', () => {
  assert.equal(collectKindFor('guest_title', 'text'), 'auto');
});

test('collectKindFor：性别派生为 radio', () => {
  assert.equal(collectKindFor('gender', 'text'), 'radio');
});

test('collectKindFor：图像/日期时间型按 type 归类', () => {
  assert.equal(collectKindFor('photo', 'image'), 'image');
  assert.equal(collectKindFor('when', 'datetime'), 'datetime');
});

test('collectKindFor：地址按 type、备注按 key 归为多行', () => {
  assert.equal(collectKindFor('address', 'address'), 'textarea');
  assert.equal(collectKindFor('home', 'address'), 'textarea');
  assert.equal(collectKindFor('remark', 'text'), 'textarea');
});

test('collectKindFor：其余文本型兜底为单行', () => {
  assert.equal(collectKindFor('guest_name', 'text'), 'text');
  assert.equal(collectKindFor('phone', 'text'), 'text');
  assert.equal(collectKindFor('wechat', 'text'), 'text');
});

test('buildCollectDefs：严格按选中顺序输出（先选在前）', () => {
  // 需求 1：预览与添加成员弹窗的字段顺序必须与用户选择顺序一致
  const defs = buildCollectDefs(entries, ['unit', 'guest_name', 'gender']);
  assert.deepEqual(
    defs.map((d) => d.key),
    ['unit', 'guest_name', 'gender'],
  );
  // 必填标记仍正确保留（只是不再用于排序）
  assert.equal(defs.find((d) => d.key === 'guest_name')?.required, true);
});

test('buildCollectDefs：丢弃注册表中不存在的 key', () => {
  const defs = buildCollectDefs(entries, ['guest_name', 'ghost_key']);
  assert.deepEqual(
    defs.map((d) => d.key),
    ['guest_name'],
  );
});

test('buildCollectDefs：重复 key 去重', () => {
  // 顺序与选中一致：['unit','unit','guest_name'] → ['unit','guest_name']（需求 1）
  const defs = buildCollectDefs(entries, ['unit', 'unit', 'guest_name']);
  assert.deepEqual(
    defs.map((d) => d.key),
    ['unit', 'guest_name'],
  );
});

test('buildCollectDefs：radio 字段带性别选项值', () => {
  const defs = buildCollectDefs(entries, ['gender']);
  assert.equal(defs[0].kind, 'radio');
  assert.deepEqual(defs[0].values, ['M', 'F', 'U']);
});

test('buildCollectDefs：缺 label 回落 key', () => {
  const defs = buildCollectDefs([{ key: 'ext_x', type: 'text' }], ['ext_x']);
  assert.equal(defs[0].label, 'ext_x');
});

test('buildCollectDefs：hint 透传', () => {
  const defs = buildCollectDefs(entries, ['phone']);
  assert.equal(defs[0].hint, '11 位手机号');
});

test('buildCollectDefs：auto 类字段必须带 autoFrom（否则服务端必拒，回归 BUG-1）', () => {
  const defs = buildCollectDefs(entries, ['guest_title', 'gender']);
  const title = defs.find((d) => d.key === 'guest_title');
  assert.ok(title, '称谓应被构建');
  assert.equal(title.kind, 'auto');
  assert.equal(title.autoFrom, 'gender');
  // 该快照必须能通过服务端清洗（前后端口径一致）
  const r = sanitizeCollectFieldDefs(defs);
  assert.equal(r.ok, true);
});

test('buildCollectDefs：整表快照可直接通过服务端清洗', () => {
  const all = entries.map((e) => e.key);
  const defs = buildCollectDefs(entries, all);
  const r = sanitizeCollectFieldDefs(defs);
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.defs.length, entries.length);
});

test('collectKeysFromDefs：从快照取回 key 集合', () => {
  const defs = buildCollectDefs(entries, ['guest_name', 'gender']);
  assert.deepEqual(collectKeysFromDefs(defs).sort(), ['gender', 'guest_name']);
});

test('collectKeysFromDefs：非数组与空值安全回落', () => {
  assert.deepEqual(collectKeysFromDefs(null), []);
  assert.deepEqual(collectKeysFromDefs(undefined), []);
  assert.deepEqual(collectKeysFromDefs('nope' as unknown as never), []);
});

const validSnapshot = [
  { key: 'guest_name', label: '姓名', type: 'text', kind: 'text', required: true },
  { key: 'gender', label: '性别', type: 'text', kind: 'radio', required: false, values: ['M', 'F', 'U'] },
  { key: 'guest_title', label: '称谓', type: 'text', kind: 'auto', required: false, autoFrom: 'gender' },
];

test('sanitizeCollectFieldDefs：接受合法快照', () => {
  const r = sanitizeCollectFieldDefs(validSnapshot);
  assert.equal(r.ok, true);
  if (r.ok) assert.deepEqual(
    r.defs.map((d) => d.key),
    ['guest_name', 'gender', 'guest_title'],
  );
});

test('sanitizeCollectFieldDefs：null/undefined 视为空数组', () => {
  assert.deepEqual(sanitizeCollectFieldDefs(null), { ok: true, defs: [] });
  assert.deepEqual(sanitizeCollectFieldDefs(undefined), { ok: true, defs: [] });
});

test('sanitizeCollectFieldDefs：拒绝非数组', () => {
  assert.equal(sanitizeCollectFieldDefs({ key: 'a' }).ok, false);
});

test('sanitizeCollectFieldDefs：拒绝非法 key', () => {
  assert.equal(sanitizeCollectFieldDefs([{ key: '姓名', label: 'x', type: 'text', kind: 'text' }]).ok, false);
  assert.equal(sanitizeCollectFieldDefs([{ key: '1abc', label: 'x', type: 'text', kind: 'text' }]).ok, false);
  assert.equal(sanitizeCollectFieldDefs([{ key: 'a-b', label: 'x', type: 'text', kind: 'text' }]).ok, false);
});

test('sanitizeCollectFieldDefs：拒绝未知 kind', () => {
  assert.equal(sanitizeCollectFieldDefs([{ key: 'a', label: 'x', type: 'text', kind: 'slider' }]).ok, false);
});

test('sanitizeCollectFieldDefs：拒绝重复 key', () => {
  const r = sanitizeCollectFieldDefs([validSnapshot[0], validSnapshot[0]]);
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.error, /重复/);
});

test('sanitizeCollectFieldDefs：拒绝空标签与超长标签', () => {
  assert.equal(sanitizeCollectFieldDefs([{ key: 'a', label: '', type: 'text', kind: 'text' }]).ok, false);
  assert.equal(sanitizeCollectFieldDefs([{ key: 'a', label: 'x'.repeat(61), type: 'text', kind: 'text' }]).ok, false);
});

test('sanitizeCollectFieldDefs：拒绝超过数量上限', () => {
  const many = Array.from({ length: COLLECT_FIELD_MAX + 1 }, (_, i) => ({
    key: `k${i}`,
    label: `L${i}`,
    type: 'text',
    kind: 'text',
  }));
  assert.equal(sanitizeCollectFieldDefs(many).ok, false);
});

test('sanitizeCollectFieldDefs：auto 必须标合法 autoFrom', () => {
  assert.equal(sanitizeCollectFieldDefs([{ key: 'a', label: 'x', type: 'text', kind: 'auto' }]).ok, false);
  assert.equal(
    sanitizeCollectFieldDefs([{ key: 'a', label: 'x', type: 'text', kind: 'auto', autoFrom: '性别' }]).ok,
    false,
  );
});

test('sanitizeCollectFieldDefs：radio 缺 values 自动补性别选项', () => {
  const r = sanitizeCollectFieldDefs([{ key: 'gender', label: '性别', type: 'text', kind: 'radio' }]);
  assert.equal(r.ok, true);
  if (r.ok) assert.deepEqual(r.defs[0].values, ['M', 'F', 'U']);
});

test('sanitizeCollectFieldDefs：values 须为 1-20 项非空字符串数组', () => {
  assert.equal(
    sanitizeCollectFieldDefs([{ key: 'a', label: 'x', type: 'text', kind: 'radio', values: [] }]).ok,
    false,
  );
  assert.equal(
    sanitizeCollectFieldDefs([{ key: 'a', label: 'x', type: 'text', kind: 'radio', values: ['', 'b'] }]).ok,
    false,
  );
  assert.equal(
    sanitizeCollectFieldDefs([
      {
        key: 'a',
        label: 'x',
        type: 'text',
        kind: 'radio',
        values: Array.from({ length: 21 }, (_, i) => `v${i}`),
      },
    ]).ok,
    false,
  );
});

test('辅助导出稳定', () => {
  assert.ok(COLLECT_CONTROL_KINDS.includes('auto'));
  assert.equal(COLLECT_KEY_RE.test('guest_name'), true);
  assert.equal(COLLECT_KEY_RE.test('ext_custom1'), true);
  assert.equal(kindNeedsValues('radio'), true);
  assert.equal(kindNeedsValues('select'), true);
  assert.equal(kindNeedsValues('text'), false);
  assert.equal(kindNeedsValues('auto'), false);
});

/* ────────────────── 采集字段 ↔ 成员字段 联动（2026-10-20） ────────────────── */

const ENTRIES_FULL: CollectRegistryEntry[] = [
  { key: 'guest_name', label: '姓名', type: 'text', requiredDef: true },
  { key: 'guest_title', label: '称谓', type: 'text' },
  { key: 'gender', label: '性别', type: 'text' },
  { key: 'unit', label: '单位', type: 'text' },
  { key: 'table_no', label: '桌号', type: 'text' },
  { key: 'phone', label: '手机号', type: 'text' },
  { key: 'address', label: '地址', type: 'address' },
  { key: 'remark', label: '备注', type: 'text' },
  { key: 'husband_name', label: '丈夫姓名', type: 'text' },
  { key: 'wife_name', label: '夫人姓名', type: 'text' },
  { key: 'wechat', label: '微信号', type: 'text' },
  { key: 'qq', label: 'QQ号', type: 'text' },
  { key: 'relationship', label: '社交关系', type: 'text' },
];

test('memberFieldsFromDefs：空快照回落全字段（上线前建的圈不回归）', () => {
  assert.deepEqual(memberFieldsFromDefs([]), [...MEMBER_FIELD_FALLBACK]);
  assert.deepEqual(memberFieldsFromDefs(null), [...MEMBER_FIELD_FALLBACK]);
  assert.deepEqual(memberFieldsFromDefs(undefined), [...MEMBER_FIELD_FALLBACK]);
});

test('memberFieldsFromDefs：按勾选顺序映射（relation 不再结构性恒显）', () => {
  // 优化一：relation 仅靠 relationship 占位符出现，不再自动注入
  const defs = buildCollectDefs(ENTRIES_FULL, ['gender', 'unit', 'phone']);
  assert.deepEqual(memberFieldsFromDefs(defs), ['gender', 'unit', 'phone']);
});

test('memberFieldsFromDefs：顺序严格跟随勾选顺序（需求 1）', () => {
  const a = memberFieldsFromDefs(buildCollectDefs(ENTRIES_FULL, ['qq', 'wechat', 'unit']));
  const b = memberFieldsFromDefs(buildCollectDefs(ENTRIES_FULL, ['unit', 'wechat', 'qq']));
  // 顺序随勾选顺序变化，不再恒为规范序
  assert.notDeepEqual(a, b);
  assert.deepEqual(a, ['qq', 'wechat', 'unit']);
  assert.deepEqual(b, ['unit', 'wechat', 'qq']);
});

test('deriveMemberTitle：丈夫姓名→先生 / 夫人姓名→女士 / 性别派生', () => {
  // 需求 3：夫妻姓名按寓意认定性别，无需性别字段，直接对接先生/女士称谓
  assert.equal(deriveMemberTitle(null, { husband_name: '张三' }), '先生');
  assert.equal(deriveMemberTitle(null, { wife_name: '李四' }), '女士');
  // 夫妻姓名优先于性别
  assert.equal(deriveMemberTitle('F', { husband_name: '张三' }), '先生');
  // 无夫妻姓名则按性别派生
  assert.equal(deriveMemberTitle('M', {}), '先生');
  assert.equal(deriveMemberTitle('F', {}), '女士');
  assert.equal(deriveMemberTitle('U', {}), '');
  assert.equal(deriveMemberTitle(null, {}), '');
});

test('memberFieldsFromDefs：姓名可取消（婚礼夫妇分别署名场景）', () => {
  // 不勾 guest_name，改勾 丈夫/夫人姓名 → 成员表单不出现 memberName；二者均为 extra 键，无成员列
  const defs = buildCollectDefs(ENTRIES_FULL, ['husband_name', 'wife_name']);
  const fields = memberFieldsFromDefs(defs);
  assert.equal(fields.includes('memberName'), false);
  assert.deepEqual(fields, []); // 两个 key 均无成员列对应，且没有结构性 relation
});

test('unmappedCollectKeys：无列对应的 key 被显式列出（不静默丢弃）', () => {
  const defs = buildCollectDefs(ENTRIES_FULL, ['guest_name', 'table_no', 'husband_name', 'wife_name', 'gender']);
  assert.deepEqual(unmappedCollectKeys(defs), ['table_no', 'husband_name', 'wife_name']);
  // 全部有列对应时为空
  assert.deepEqual(unmappedCollectKeys(buildCollectDefs(ENTRIES_FULL, ['guest_name', 'gender', 'phone'])), []);
  // 去重
  assert.deepEqual(unmappedCollectKeys([{ key: 'x', label: 'x', type: 'text', kind: 'text', required: false }, { key: 'x', label: 'x', type: 'text', kind: 'text', required: false }]), ['x']);
});

test('MEMBER_FIELD_BY_COLLECT_KEY：标准 key 全部有列对应（含 relationship→relation）', () => {
  for (const k of ['guest_name', 'guest_title', 'gender', 'unit', 'phone', 'address', 'wechat', 'qq', 'remark']) {
    assert.ok(MEMBER_FIELD_BY_COLLECT_KEY[k], `${k} 应有成员列对应`);
  }
  // 优化一：社交关系(relationship)占位符 → 成员列 relation（关系改由「活动设计」选择加入）
  assert.equal(MEMBER_FIELD_BY_COLLECT_KEY['relationship'], 'relation');
  for (const f of Object.values(MEMBER_FIELD_BY_COLLECT_KEY)) {
    assert.ok(MEMBER_FIELD_ORDER.includes(f), `${f} 应在规范序中`);
  }
  // 关系不再结构性恒显（移除系统自动加入）
  assert.equal(MEMBER_STRUCTURAL_FIELDS.length, 0);
});

test('2026-10-20 更名：unit → work_unit（家族列仍为 unit），address 仅改展示名', () => {
  // 新 key 落同一成员列；旧 key 保留映射仅作历史快照兜底
  assert.equal(MEMBER_FIELD_BY_COLLECT_KEY['work_unit'], 'unit');
  assert.equal(MEMBER_FIELD_BY_COLLECT_KEY['unit'], 'unit');

  // 标准字段定义已切换到新 key 与新展示名
  assert.equal(GUEST_FIELD_DEFS.some((d) => d.key === 'work_unit'), true);
  assert.equal(GUEST_FIELD_DEFS.some((d) => d.key === 'unit'), false);
  assert.equal(GUEST_FIELD_DEFS.find((d) => d.key === 'work_unit')?.label, '工作单位');
  assert.equal(GUEST_FIELD_DEFS.find((d) => d.key === 'address')?.label, '家庭住址');

  // 新 key 走成员表单时不重复渲染（work_unit 与 unit 同一列）
  const defs = buildCollectDefs(
    [
      { key: 'guest_name', label: '姓名', type: 'text', requiredDef: true },
      { key: 'work_unit', label: '工作单位', type: 'text' },
    ],
    ['guest_name', 'work_unit'],
  );
  assert.deepEqual(memberFieldsFromDefs(defs), ['memberName', 'unit']);
});

/* ────────────────── buildMemberFormItems（需求 1：统一有序渲染列表） ────────────────── */

const items = (defs: ReturnType<typeof buildCollectDefs>, extra: string[] = []): MemberFormItem[] =>
  buildMemberFormItems(defs, extra);

test('buildMemberFormItems：成员字段与 extra 键按选择顺序交错（需求 1 核心）', () => {
  // 选 姓名→丈夫姓名→性别→单位：husband_name 是无列 extra 键，必须插在「姓名」之后、「性别」之前
  const defs = buildCollectDefs(ENTRIES_FULL, ['guest_name', 'husband_name', 'gender', 'unit']);
  assert.deepEqual(
    items(defs).map((i) => (i.kind === 'field' ? `f:${i.key}` : `x:${i.key}`)),
    ['f:memberName', 'x:husband_name', 'f:gender', 'f:unit'],
  );
});

test('buildMemberFormItems：无性别时按勾选顺序（不再自动注入 relation）', () => {
  const defs = buildCollectDefs(ENTRIES_FULL, ['guest_name', 'unit']);
  assert.deepEqual(
    items(defs).map((i) => (i.kind === 'field' ? `f:${i.key}` : `x:${i.key}`)),
    ['f:memberName', 'f:unit'],
  );
});

test('buildMemberFormItems：无姓名无性别时仅按勾选顺序（unit 居首）', () => {
  const defs = buildCollectDefs(ENTRIES_FULL, ['unit']);
  const all = items(defs);
  assert.equal(all[0].kind, 'field');
  assert.equal((all[0] as { key: string }).key, 'unit');
  assert.equal(all.length, 1); // 仅 unit 一项（relation 不再自动注入）
});

test('buildMemberFormItems：空快照回落全成员字段 + draftExtraKeys 追加到末尾', () => {
  const all = items([], ['husband_name']);
  // 首项为全字段回落（含 relation 在 memberName 后）
  assert.deepEqual(
    all.filter((i) => i.kind === 'field').map((i) => i.key),
    [...MEMBER_FIELD_FALLBACK],
  );
  // draftExtra 的丈夫姓名追加在末尾
  assert.equal(all[all.length - 1].kind, 'extra');
  assert.equal((all[all.length - 1] as { key: string }).key, 'husband_name');
});

test('buildMemberFormItems：去重 + 不静默丢弃无列 key', () => {
  const defs = buildCollectDefs(ENTRIES_FULL, ['guest_name', 'table_no', 'husband_name', 'wife_name', 'gender']);
  const out = items(defs);
  const keys = out.map((i) => (i.kind === 'field' ? `f:${i.key}` : `x:${i.key}`));
  // 无重复
  assert.equal(new Set(keys).size, keys.length);
  // 两个夫妻姓名都保留且为 extra
  assert.ok(keys.includes('x:husband_name'));
  assert.ok(keys.includes('x:wife_name'));
  // 无重复；relation 不再自动注入（仅当勾选 relationship 占位符才出现）
  assert.deepEqual(keys, ['f:memberName', 'x:table_no', 'x:husband_name', 'x:wife_name', 'f:gender']);
});

test('buildMemberFormItems：relation 经 relationship 占位符加入（优化一）', () => {
  const relDef: CollectFieldDef = { key: 'relationship', label: '社交关系', type: 'text', kind: 'text', required: false };
  const out = items([relDef]);
  assert.ok(out.some((i) => i.kind === 'field' && i.key === 'relation' && i.collectKey === 'relationship'));
});

test('buildMemberListColumns：剔除称谓/性别/名称，按 collectFieldDefs 顺序与种类', () => {
  const defs = buildCollectDefs(ENTRIES_FULL, ['guest_title', 'gender', 'guest_name', 'unit', 'relationship', 'husband_name', 'phone']);
  const cols = buildMemberListColumns(defs);
  // 剔除 guest_title / gender / guest_name（名称列由调用方恒显承载），其余按勾选顺序
  assert.deepEqual(cols.map((c) => c.id), ['unit', 'relation', 'extra:husband_name', 'phone']);
  assert.equal(cols.find((c) => c.id === 'relation')?.kind, 'relation');
  assert.equal(cols.find((c) => c.id === 'extra:husband_name')?.kind, 'extra');
  // 敏感列标记（wechat/qq/address）
  const sens = buildMemberListColumns(buildCollectDefs(ENTRIES_FULL, ['wechat', 'qq', 'address']));
  assert.deepEqual(sens.map((c) => c.sensitive), [true, true, true]);
  // 空快照返回空（仅恒显列由调用方补）
  assert.deepEqual(buildMemberListColumns([]), []);
  assert.deepEqual(buildMemberListColumns(null), []);
});

