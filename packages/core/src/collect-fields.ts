/**
 * 采集字段设计（社交圈「活动设计」· 2026-10-19）
 * ----------------------------------------------------------------------------
 * 背景：社交圈活动需要「组织者勾选要向宾客采集哪些信息字段」。字段清单的唯一真相源是
 * 运营端「占位符管理」的 PlaceholderRegistry（scope='record' = 名单字段型）。
 * 本模块把「注册表条目」转换为「采集字段设计快照」，是 Web 端与运营端共用的唯一逻辑真值。
 *
 * 设计要点：
 *  1. **快照而非引用**：勾选结果以 CollectFieldDef[] 固化（label/kind/required 等），
 *     注册表演进（改标签、下架条目）不会 retroactive 改变已建成社交圈的采集口径。
 *     与 InvitationActivity.collectFieldDefs 同语义。
 *  2. **控件种类派生**：注册表 type 只有 text/image/datetime/address 四类，不足以表达
 *     「单选/多行/自动派生」，故按 key + type 派生更细的 CollectControlKind。
 *  3. **称谓不采集**：guest_title 由 gender 自动派生（语义同 guest-fields.ts 的 inferTitle），
 *     避免让宾客重复填一个可以由性别推导出的字段。
 *
 * 依赖方向：本模块只依赖类型，不依赖 React/DOM，可被 server / web / admin 三方共用。
 */

/** 采集字段的控件种类（比注册表 type 更细，驱动预览渲染） */
export type CollectControlKind =
  | 'text' // 单行文本框（姓名/单位/桌号/手机号/微信号/QQ号…）
  | 'textarea' // 多行文本框（地址/备注）
  | 'radio' // 单选按钮组（性别 M/F/U）
  | 'select' // 下拉列表框（预留：选项 >3 的枚举）
  | 'date' // 日期选择（预留）
  | 'datetime' // 日期时间选择（预留）
  | 'image' // 图片上传（预留）
  | 'auto'; // 不采集，由其它字段派生（称谓 ← 性别）

/** 单个采集字段的设计快照 */
export interface CollectFieldDef {
  /** 占位符 key（稳定 ASCII，与注册表 key 一致） */
  key: string;
  /** 设计期快照的标签（单语言，来自注册表 label；注册表无 label 时回落 key） */
  label: string;
  /** 注册表 type：text | image | datetime | address */
  type: string;
  /** 控件种类（由 collectKindFor 派生后固化） */
  kind: CollectControlKind;
  /** 采集时是否必填（来自注册表 requiredDef） */
  required: boolean;
  /** radio/select 的选项值（如 gender: ['M','F','U']） */
  values?: string[];
  /** auto 类字段的派生来源（guest_title ← gender） */
  autoFrom?: string;
  /** 编辑提示（来自注册表 hint） */
  hint?: string;
  /** string 最大字符数 */
  maxLen?: number;
  /** string 正则校验 */
  pattern?: string;
}

/** 注册表条目（本模块只消费这些字段，多余字段忽略） */
export interface CollectRegistryEntry {
  key: string;
  label?: string | null;
  hint?: string | null;
  type?: string | null;
  scope?: string | null;
  requiredDef?: boolean | null;
}

/** 全部控件种类（服务端清洗白名单） */
export const COLLECT_CONTROL_KINDS: readonly CollectControlKind[] = [
  'text',
  'textarea',
  'radio',
  'select',
  'date',
  'datetime',
  'image',
  'auto',
] as const;

/** 采集字段数量上限（防滥用：一次活动不必采集 30+ 字段） */
export const COLLECT_FIELD_MAX = 30;

/** key 合法性：ASCII、字母开头（与 admin.dto.ts CreatePlaceholderDto 同口径） */
export const COLLECT_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_]*$/;

/** 性别枚举（与 core guest-fields.ts 的 GUEST_FIELD_DEFS gender.values 一致） */
export const GENDER_VALUES = ['M', 'F', 'U'] as const;

/**
 * 自动派生字段的「来源字段」映射（key → autoFrom）。
 * 称谓不采集、按性别推导（语义同 guest-fields.ts 的 inferTitle）。
 * 新增 auto 类占位符时必须在此登记，否则 sanitizeCollectFieldDefs 会因缺 autoFrom 拒收。
 */
export const AUTO_FROM_BY_KEY: Readonly<Record<string, string>> = {
  guest_title: 'gender',
};

/**
 * 由「key + 注册表 type」派生控件种类。
 * 顺序即优先级：先匹配 key 级特例，再按 type 归类，最后兜底 text。
 */
export function collectKindFor(key: string, type?: string | null): CollectControlKind {
  // 称谓：无需采集，按性别自动填充（语义同 guest-fields.ts inferTitle）
  if (key === 'guest_title') return 'auto';
  // 性别：三项枚举，单选最直观
  if (key === 'gender') return 'radio';
  const t = (type ?? '').toLowerCase();
  if (t === 'image') return 'image';
  if (t === 'datetime') return 'datetime';
  // 地址与备注：长文本，多行录入
  if (t === 'address' || key === 'address' || key === 'remark') return 'textarea';
  return 'text';
}

/** 某控件种类是否需要选项值（radio/select） */
export function kindNeedsValues(kind: CollectControlKind): boolean {
  return kind === 'radio' || kind === 'select';
}

/** 选项值 → 显示名（调用方注入 i18n；缺省用原值） */
export type ValueLabelMap = Record<string, string>;

/** buildCollectDefs 的可选项 */
export interface BuildCollectDefsOptions {
  /** 选项显示名注入，如 { M: '男', F: '女', U: '保密' } */
  valueLabels?: ValueLabelMap;
  /** 性别选项值（默认 GENDER_VALUES） */
  genderValues?: readonly string[];
}

/**
 * 把「注册表条目 + 选中 key 集合」构建为采集字段快照。
 *
 * - 排序：**严格按 selectedKeys 顺序**（先选在前、后选在后）；注册表顺序只在「选中了哪些」
 *   上起作用，选中后字段的排列由用户选择顺序决定，保证「活动设计」实时预览与「添加成员」
 *   弹窗的字段顺序与用户选择完全一致（需求 1）；
 * - 去重：重复 key 只保留首次；
 * - 兜底：选中了但注册表已不存在（被下架/删除）的 key 一律丢弃——
 *   快照必须可渲染，不能持有一个没有标签的字段；
 * - 缺 label 时回落 key 本身（保证非空）。
 */
export function buildCollectDefs(
  entries: readonly CollectRegistryEntry[],
  selectedKeys: readonly string[],
  opts: BuildCollectDefsOptions = {},
): CollectFieldDef[] {
  const byKey = new Map<string, CollectRegistryEntry>();
  for (const e of entries) {
    if (e?.key && !byKey.has(e.key)) byKey.set(e.key, e);
  }

  const picked: CollectFieldDef[] = [];
  const seen = new Set<string>();

  // 严格按 selectedKeys 顺序输出（先选在前、后选在后）
  for (const key of selectedKeys) {
    if (!key || seen.has(key)) continue;
    const e = byKey.get(key);
    if (!e) continue; // 选中但注册表已下架/删除 → 丢弃（快照必须可渲染）
    seen.add(key);

    const kind = collectKindFor(e.key, e.type);
    const def: CollectFieldDef = {
      key: e.key,
      label: (e.label ?? '').trim() || e.key,
      type: (e.type ?? 'text').trim() || 'text',
      kind,
      required: e.requiredDef === true,
    };
    if (kind === 'radio') {
      // 目前只有 gender 走 radio；选项值按 gender 特例给，其余 radio 由调用方后续扩展
      def.values = [...(opts.genderValues ?? GENDER_VALUES)];
    }
    if (kind === 'auto') {
      // auto 类必须标注派生来源，否则服务端 sanitizeCollectFieldDefs 会拒收（见 AUTO_FROM_BY_KEY）
      const from = AUTO_FROM_BY_KEY[e.key];
      if (from) def.autoFrom = from;
    }
    const hint = (e.hint ?? '').trim();
    if (hint) def.hint = hint;
    picked.push(def);
  }

  return picked;
}

/** 从快照反推选中的 key 集合（详情页回填 / PATCH 场景） */
export function collectKeysFromDefs(defs: readonly CollectFieldDef[] | null | undefined): string[] {
  if (!Array.isArray(defs)) return [];
  return defs.map((d) => d?.key).filter((k): k is string => typeof k === 'string' && k.length > 0);
}

/* ────────────────────────────────────────────────────────────────────────────
 * 采集字段 ↔ 圈内成员资料 的字段联动（2026-10-20）
 * ----------------------------------------------------------------------------
 * 「活动设计」勾选的采集字段，决定「添加成员」表单渲染哪些控件——两端共用同一份映射，
 * 避免出现「设计页选了 8 项、添加页只给 3 个输入框」的口径分裂。
 *
 * 分三类：
 *  ① 有成员列对应（含 relation：经「社交关系(relationship)」占位符勾选）→ 渲染对应控件，写对应列；
 *  ② 无名对应（table_no / husband_name / wife_name / 运营端自定义占位符）→ 仍渲染输入框，
 *     值落入 CircleMember.extra JSON，**不静默丢弃**。
 * 注：relation 自 2026-10-20 优化一起不再结构性恒显，仅当「活动设计」勾选 relationship 占位符时出现。
 */

/** 圈内成员资料的字段名（与 CircleMember 列一一对应，remark 为发起人内部备注） */
export type CircleMemberFieldKey =
  | 'memberName'
  | 'memberTitle'
  | 'gender'
  | 'relation'
  | 'phone'
  | 'unit'
  | 'wechat'
  | 'qq'
  | 'address'
  | 'remark';

/**
 * 采集 key → 成员字段 映射。
 * 未登记的 key（桌号 table_no / 丈夫姓名 husband_name / 夫人姓名 wife_name / 运营端自定义占位符）
 * 一律走 CircleMember.extra，见 unmappedCollectKeys。
 */
export const MEMBER_FIELD_BY_COLLECT_KEY: Readonly<Record<string, CircleMemberFieldKey>> = {
  guest_name: 'memberName',
  guest_title: 'memberTitle',
  gender: 'gender',
  // 2026-10-20：采集 key 已由 unit 更名为 work_unit，成员列仍为 unit；
  // 旧 key 保留一条映射，仅为兼容历史 collectFieldDefs 快照（读时兜底，不再写入）。
  work_unit: 'unit',
  unit: 'unit',
  // 2026-10-20 优化一：关系(relation)改为经「活动设计」勾选「社交关系(relationship)」占位符加入，
  // 不再由代码自动注入。relationship 是管理总台「占位符管理」的默认占位符（scope='record'）。
  relationship: 'relation',
  phone: 'phone',
  address: 'address',
  wechat: 'wechat',
  qq: 'qq',
  remark: 'remark',
};

/** 成员字段规范序：表单渲染顺序与详情页列序保持一致 */
export const MEMBER_FIELD_ORDER: readonly CircleMemberFieldKey[] = [
  'memberName',
  'memberTitle',
  'gender',
  'relation',
  'phone',
  'unit',
  'wechat',
  'qq',
  'address',
  'remark',
] as const;

/** 结构性字段：不来自占位符勾选，「添加成员」表单恒显示 */
export const MEMBER_STRUCTURAL_FIELDS: readonly CircleMemberFieldKey[] = [] as const;

/** 本功能上线前建的圈没有 collectFieldDefs，回落全字段表单（保持旧行为不回归） */
export const MEMBER_FIELD_FALLBACK: readonly CircleMemberFieldKey[] = MEMBER_FIELD_ORDER;

/** 无成员列对应的采集 key（值落 CircleMember.extra，用于提示"该字段不走成员列"） */
export function unmappedCollectKeys(
  defs: readonly CollectFieldDef[] | null | undefined,
): string[] {
  if (!Array.isArray(defs)) return [];
  const out: string[] = [];
  for (const d of defs) {
    const key = d?.key;
    if (typeof key !== 'string' || !key) continue;
    if (MEMBER_FIELD_BY_COLLECT_KEY[key]) continue;
    if (!out.includes(key)) out.push(key);
  }
  return out;
}

/**
 * 由采集快照推导「添加成员」表单应渲染的成员字段（去重 + 选择顺序）。
 *
 * - defs 为空（上线前建的圈）→ 回落全字段，避免老圈的添加表单变空；
 * - 否则 = 严格按勾选快照顺序映射出的成员字段（与「活动设计」选择顺序一致，先选在前）；
 * - **关系(relation)不再结构性恒显**：2026-10-20 优化一后，relation 仅当「活动设计」勾选了
 *   「社交关系(relationship)」占位符时才出现，移除系统自动注入逻辑。
 */
export function memberFieldsFromDefs(
  defs: readonly CollectFieldDef[] | null | undefined,
): CircleMemberFieldKey[] {
  const list = Array.isArray(defs) ? defs : [];
  if (list.length === 0) return [...MEMBER_FIELD_FALLBACK];
  const ordered: CircleMemberFieldKey[] = [];
  const seen = new Set<CircleMemberFieldKey>();
  // ① 按勾选快照顺序映射出成员字段（与「活动设计」选择顺序一致）
  for (const d of list) {
    const f = d?.key ? MEMBER_FIELD_BY_COLLECT_KEY[d.key] : undefined;
    if (f && !seen.has(f)) {
      ordered.push(f);
      seen.add(f);
    }
  }
  return ordered;
}

/**
 * 成员表单渲染项（统一有序列表，需求 1：把成员字段与 extra 键按「活动设计」选择顺序交错排列）
 */
export type MemberFormItem =
  | { kind: 'field'; key: CircleMemberFieldKey; collectKey?: string }
  | { kind: 'extra'; key: string };

/**
 * 由采集快照推导「添加成员」表单的**统一有序渲染列表**（需求 1）。
 * 直接遍历 collectDefs（已是「活动设计」选择顺序），把每个 key 解析为成员字段或 extra 键，
 * 二者按同一顺序交错。关系(relation)不再结构性恒显——仅当 collectDefs 含「社交关系(relationship)」
 * 占位符时才出现（2026-10-20 优化一），其余字段严格按「活动设计」选择顺序。
 * @param defs           采集快照；为空 → 回落全成员字段表单（保持旧圈行为）。
 * @param draftExtraKeys 编辑态成员已有数据的 extra 键（防丢数据，追加到末尾）。
 */
export function buildMemberFormItems(
  defs: readonly CollectFieldDef[] | null | undefined,
  draftExtraKeys: readonly string[] = [],
): MemberFormItem[] {
  const list = Array.isArray(defs) ? defs : [];
  const items: MemberFormItem[] = [];
  const seenField = new Set<CircleMemberFieldKey>();
  const seenExtra = new Set<string>();

  if (list.length === 0) {
    for (const f of MEMBER_FIELD_FALLBACK) {
      items.push({ kind: 'field', key: f });
      seenField.add(f);
    }
    for (const k of draftExtraKeys) {
      if (!seenExtra.has(k)) { items.push({ kind: 'extra', key: k }); seenExtra.add(k); }
    }
    return items;
  }

  for (const d of list) {
    const collectKey = d?.key;
    if (!collectKey) continue;
    const f = MEMBER_FIELD_BY_COLLECT_KEY[collectKey];
    if (f) {
      if (!seenField.has(f)) {
        items.push({ kind: 'field', key: f, collectKey });
        seenField.add(f);
      }
    } else {
      if (!seenExtra.has(collectKey)) {
        items.push({ kind: 'extra', key: collectKey });
        seenExtra.add(collectKey);
      }
    }
  }

  for (const k of draftExtraKeys) {
    if (!seenExtra.has(k)) { items.push({ kind: 'extra', key: k }); seenExtra.add(k); }
  }
  return items;
}

/**
 * 由「性别 + 夫妻姓名」推导成员称谓（添加成员弹窗 / 列表回显共用）。
 *
 * 优先级（规范 §9.1 + 需求 3）：
 *   ① 丈夫姓名（husband_name）非空 → 先生；
 *   ② 夫人姓名（wife_name）非空 → 女士；
 *   ③ 否则按性别派生（男→先生 / 女→女士 / 未知→空）。
 * 语义：丈夫姓名/夫人姓名按寓意认定性别，无需性别字段，直接在字段后对接「先生/女士」称谓。
 */
export function deriveMemberTitle(
  gender: string | null | undefined,
  extra: Record<string, string> | null | undefined,
): string {
  const ex = extra ?? {};
  if ((ex.husband_name ?? '').trim()) return '先生';
  if ((ex.wife_name ?? '').trim()) return '女士';
  const g = (gender ?? '').toUpperCase();
  if (g === 'M') return '先生';
  if (g === 'F') return '女士';
  return '';
}

/* ────────────────────────────────────────────────────────────────────────────
 * 圈内名单（成员列表表格）列定义（2026-10-20 优化二）
 * ----------------------------------------------------------------------------
 * 表格展示字段须**严格按「活动设计」勾选的 collectFieldDefs 顺序与字段名**组织，
 * 剔除请柬设计阶段的无关字段（称谓 guest_title / 性别 gender / 姓名 guest_name 由「名称」列承载）。
 * 本函数是 Web 端与运营端共用的唯一列真值，保证两端列序与口径一致。
 */

/** 圈内名单表格列的种类（决定单元格取值与渲染方式） */
export type MemberListColumnKind =
  | 'relation' // member.relation → i18n 枚举值
  | 'phone' // 脱敏电话
  | 'unit' // 工作单位
  | 'wechat'
  | 'qq'
  | 'address'
  | 'remark'
  | 'extra'; // 无列对应键（桌号/丈夫姓名/夫人姓名/运营端自定义占位符）→ 取 member.extra[key]

/** 圈内名单表格的一列描述（纯数据，不含 JSX，web/admin 各自映射渲染） */
export interface MemberListColumn {
  /** 稳定 id（用于 key 与去重） */
  id: string;
  /** 成员列键（member 字段）或 extra 键（collect key） */
  key: string;
  /** 列种类 */
  kind: MemberListColumnKind;
  /** 设计期快照标签（来自 collectFieldDefs，单语言 zh），作为表头与单元格来源 */
  designLabel: string;
  /** 是否为敏感列（微信号/QQ/家庭住址）——仅圈主且开启「显示敏字段」时可见 */
  sensitive?: boolean;
}

/**
 * 由「活动设计」采集快照推导圈内名单表格的有序列。
 *
 * 规则（优化二）：
 *  - 恒显列（# / 名称 / 状态 / 加入时间 / 操作）由调用方在表格两端补，本函数只返回
 *    「按 collectFieldDefs 顺序展开的数据列」；
 *  - 剔除 guest_name（由「名称」列承载）、guest_title（称谓，请柬设计阶段字段）、gender（性别，请柬设计阶段字段）；
 *  - relationship → 关系列（与添加成员弹窗共用同一成员列 relation）；
 *  - wechat / qq / address 标记为敏感列（sensitive），由调用方按权限与开关过滤；
 *  - 其余无列对应键（table_no / husband_name / wife_name / 自定义占位符）归入 extra，取 member.extra[key]。
 *
 * @param defs 本圈 collectFieldDefs 快照；为空 → 返回空（无数据列，仅恒显列）。
 */
export function buildMemberListColumns(
  defs: readonly CollectFieldDef[] | null | undefined,
): MemberListColumn[] {
  const list = Array.isArray(defs) ? defs : [];
  const cols: MemberListColumn[] = [];
  const seen = new Set<string>();

  for (const d of list) {
    const key = d?.key;
    if (!key || seen.has(key)) continue;
    if (key === 'guest_name' || key === 'guest_title' || key === 'gender') continue; // 剔除无关列
    const f = MEMBER_FIELD_BY_COLLECT_KEY[key];
    if (f === 'relation') {
      cols.push({ id: 'relation', key: 'relation', kind: 'relation', designLabel: d.label || '关系' });
    } else if (f === 'phone') {
      cols.push({ id: 'phone', key: 'phone', kind: 'phone', designLabel: d.label || '联系电话' });
    } else if (f === 'unit') {
      cols.push({ id: 'unit', key: 'unit', kind: 'unit', designLabel: d.label || '工作单位' });
    } else if (f === 'wechat') {
      cols.push({ id: 'wechat', key: 'wechat', kind: 'wechat', designLabel: d.label || '微信号', sensitive: true });
    } else if (f === 'qq') {
      cols.push({ id: 'qq', key: 'qq', kind: 'qq', designLabel: d.label || 'QQ 号', sensitive: true });
    } else if (f === 'address') {
      cols.push({ id: 'address', key: 'address', kind: 'address', designLabel: d.label || '家庭住址', sensitive: true });
    } else if (f === 'remark') {
      cols.push({ id: 'remark', key: 'remark', kind: 'remark', designLabel: d.label || '备注' });
    } else {
      // 无成员列对应（table_no / husband_name / wife_name / 运营端自定义占位符）→ extra
      cols.push({ id: `extra:${key}`, key, kind: 'extra', designLabel: d.label || key });
    }
    seen.add(key);
  }

  return cols;
}

/**
 * 服务端清洗：把前端提交的 collectFieldDefs 收敛为合法快照。
 *
 * 任何一项不合法都**整体拒绝**（返回错误信息），不做静默丢弃——设计数据必须显式正确，
 * 否则用户以为选了 5 项、实际只存了 3 项，是最难排查的一类缺陷。
 */
export function sanitizeCollectFieldDefs(raw: unknown): { ok: true; defs: CollectFieldDef[] } | { ok: false; error: string } {
  if (raw == null) return { ok: true, defs: [] };
  if (!Array.isArray(raw)) return { ok: false, error: 'collectFieldDefs 必须是数组' };
  if (raw.length > COLLECT_FIELD_MAX) {
    return { ok: false, error: `采集字段最多 ${COLLECT_FIELD_MAX} 项` };
  }

  const out: CollectFieldDef[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: '采集字段条目必须是对象' };
    }
    const r = item as Record<string, unknown>;
    const key = typeof r.key === 'string' ? r.key.trim() : '';
    if (!COLLECT_KEY_RE.test(key)) {
      return { ok: false, error: `采集字段 key 非法：${String(r.key).slice(0, 40)}` };
    }
    if (seen.has(key)) return { ok: false, error: `采集字段 key 重复：${key}` };
    seen.add(key);

    const label = typeof r.label === 'string' ? r.label.trim() : '';
    if (!label || label.length > 60) {
      return { ok: false, error: `采集字段 ${key} 标签为空或超过 60 字符` };
    }
    const kind = r.kind as CollectControlKind;
    if (!COLLECT_CONTROL_KINDS.includes(kind)) {
      return { ok: false, error: `采集字段 ${key} 控件类型非法：${String(r.kind).slice(0, 40)}` };
    }
    const type = typeof r.type === 'string' && r.type.trim() ? r.type.trim() : 'text';
    const required = r.required === true;

    const def: CollectFieldDef = { key, label, type, kind, required };

    if (r.values !== undefined) {
      if (!Array.isArray(r.values) || r.values.length === 0 || r.values.length > 20) {
        return { ok: false, error: `采集字段 ${key} 选项值必须是 1-20 项的数组` };
      }
      const values: string[] = [];
      for (const v of r.values) {
        if (typeof v !== 'string' || !v.trim() || v.length > 40) {
          return { ok: false, error: `采集字段 ${key} 选项值含非法项` };
        }
        values.push(v.trim());
      }
      def.values = values;
    } else if (kind === 'radio') {
      // radio 必须带选项，否则渲染不出控件
      def.values = [...GENDER_VALUES];
    }

    if (r.autoFrom !== undefined) {
      if (typeof r.autoFrom !== 'string' || !COLLECT_KEY_RE.test(r.autoFrom)) {
        return { ok: false, error: `采集字段 ${key} 派生来源非法` };
      }
      def.autoFrom = r.autoFrom;
    } else if (kind === 'auto') {
      return { ok: false, error: `采集字段 ${key} 为自动派生字段，必须标注 autoFrom` };
    }

    const hint = typeof r.hint === 'string' ? r.hint.trim() : '';
    if (hint) def.hint = hint.slice(0, 200);
    if (typeof r.maxLen === 'number' && Number.isFinite(r.maxLen) && r.maxLen > 0 && r.maxLen <= 10000) {
      def.maxLen = Math.floor(r.maxLen);
    }
    if (typeof r.pattern === 'string' && r.pattern && r.pattern.length <= 200) {
      def.pattern = r.pattern;
    }
    out.push(def);
  }

  return { ok: true, defs: out };
}
