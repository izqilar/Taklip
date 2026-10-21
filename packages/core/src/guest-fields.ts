/**
 * 人员名单字段定义（规范 §9.1）——**前后端共用的单一真值源**。
 *
 * 同时被三处消费，任何字段变更只需改这里：
 *   1. 服务端模板下载（CSV/XLSX 生成 `/api/guest-lists/template`）
 *   2. 服务端字段定义接口（`/api/guest-lists/template/schema`）
 *   3. 导入解析 / 在线编辑保存的双端校验（B15）
 *
 * 铁律：空文本列统一存 `null`（非空串）；未登记列导入时忽略（不报错）。
 */

/** 名单字段类型 */
export type GuestFieldType = 'string' | 'enum';

/** 单个字段定义 */
export interface GuestFieldDef {
  /** 字段 key（模板 CSV 首行 / JSONB 键名），稳定不可随意改 */
  key: string;
  /** 中文表头（XLSX 首行 / 前端表头） */
  label: string;
  type: GuestFieldType;
  required: boolean;
  /** string 类型的最大字符数 */
  maxLen?: number;
  /** enum 类型允许取值 */
  values?: string[];
  /** 建议枚举（string 类型，仅作 UI 提示，不强制校验） */
  enum?: string[];
  /** string 类型的正则校验（来源串以 ^ 开头、$ 结尾） */
  pattern?: string;
  /** 示例值（模板第二行 / schema 接口） */
  example: string;
}

/** 字段定义版本：结构变更时递增，供前端缓存失效判断 */
export const GUEST_FIELDS_VERSION = '1.0';

/** 标准化人员名单模板字段（顺序即模板列顺序，首列必须是 guest_name） */
export const GUEST_FIELD_DEFS: readonly GuestFieldDef[] = [
  { key: 'guest_name', label: '姓名', type: 'string', required: true, maxLen: 20, example: '张三' },
  {
    key: 'guest_title',
    label: '称谓',
    type: 'string',
    required: false,
    maxLen: 10,
    enum: ['先生', '女士', '博士', '教授', '同学', '同仁'],
    example: '',
  },
  { key: 'gender', label: '性别', type: 'enum', required: false, values: ['M', 'F', 'U'], example: 'M' },
  // 2026-10-20 语义清晰化：unit → work_unit（工作单位）；address key 不变、展示名改「家庭住址」
  { key: 'work_unit', label: '工作单位', type: 'string', required: false, maxLen: 50, example: '新疆大学' },
  { key: 'table_no', label: '桌号', type: 'string', required: false, maxLen: 10, example: '8' },
  {
    key: 'phone',
    label: '手机号',
    type: 'string',
    required: false,
    pattern: '^1[3-9]\\d{9}$',
    example: '13900001001',
  },
  { key: 'address', label: '家庭住址', type: 'string', required: false, maxLen: 100, example: '' },
  { key: 'remark', label: '备注', type: 'string', required: false, maxLen: 100, example: '' },
  // —— 扩展联系方式（2026-10-19 社交圈体系）：可选列，默认在名单页关闭 ——
  { key: 'wechat', label: '微信号', type: 'string', required: false, maxLen: 40, example: '' },
  { key: 'qq', label: 'QQ 号', type: 'string', required: false, maxLen: 20, example: '' },
] as const;

/** key → 定义 的索引 */
const DEF_BY_KEY: Record<string, GuestFieldDef> = GUEST_FIELD_DEFS.reduce(
  (acc, d) => {
    acc[d.key] = d;
    return acc;
  },
  {} as Record<string, GuestFieldDef>,
);

/** 已登记字段 key 全集 */
export const GUEST_FIELD_KEYS: readonly string[] = GUEST_FIELD_DEFS.map((d) => d.key);

export const getGuestFieldDef = (key: string): GuestFieldDef | undefined => DEF_BY_KEY[key];

/**
 * 婚礼新人姓名「旧键 → 标准键」别名表（2026-10-17 全量迁移后仅作**读时兜底**）。
 *
 * 背景：系统内曾长期存在 12 个互不相通的婚礼新人姓名键（`Gentleman`/`gentleman`/
 * `guest_husband`/`ext_husband`/`d_h`/`Male` 等），已一次性迁移为 `husband_name`/`wife_name`
 * （见 `docs/歧义键名统一-实施文档.md`）。
 *
 * 用途：**只做读时兼容，不做写时拒绝**。写路径一律以新键落库；本表仅防御
 * ① 迁移漏项 ② 外部脚本/历史接口 payload 直接写库 ③ 用户粘贴旧格式数据。
 * 新增字段时**不要**往这里加条目——这里是历史债务清单，不是扩展点。
 */
export const GUEST_FIELD_KEY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  Gentleman: 'husband_name',
  Gentlewoman: 'wife_name',
  gentleman: 'husband_name',
  gentlewoman: 'wife_name',
  guest_husband: 'husband_name',
  guest_wife: 'wife_name',
  ext_husband: 'husband_name',
  ext_wife: 'wife_name',
  d_h: 'husband_name',
  d_w: 'wife_name',
  Male: 'husband_name',
  Female: 'wife_name',
});

/** 旧键 → 标准键；非旧键原样返回 */
export const canonicalGuestFieldKey = (key: string): string => GUEST_FIELD_KEY_ALIASES[key] ?? key;

/** 标准键 → 指向它的旧键列表（由 GUEST_FIELD_KEY_ALIASES 反推，供取值兜底） */
const OLD_KEYS_BY_STANDARD: Record<string, string[]> = (() => {
  const acc: Record<string, string[]> = {};
  for (const [oldKey, stdKey] of Object.entries(GUEST_FIELD_KEY_ALIASES)) {
    (acc[stdKey] ??= []).push(oldKey);
  }
  return acc;
})();

/**
 * 从 input 中取字段值，依次尝试：标准 key → 指向该标准键的旧键别名 → 中文表头。
 * 三级兜底顺序不可调换：标准 key 优先，保证迁移后的数据不被旧键覆盖。
 */
function pickFieldValue(
  input: Record<string, unknown>,
  key: string,
  label: string,
): unknown {
  if (input == null) return undefined;
  const direct = input[key];
  if (direct != null && direct !== '') return direct;
  for (const oldKey of OLD_KEYS_BY_STANDARD[key] ?? []) {
    const v = input[oldKey];
    if (v != null && v !== '') return v;
  }
  return input[label];
}

/**
 * 名单列定义归一化（供批量生成「人员名单」弹窗表头/取数）。
 *
 * 服务端 `listRecords` 响应带回 `columnDefs`（名单创建时快照的模板字段数组，
 * 例如婚礼模板为 `[{key:'husband_name'},{key:'wife_name'}]`）。弹窗必须据此渲染列，
 * 而不能硬编码 `GUEST_FIELD_DEFS` —— 否则像婚礼这类「首列非 guest_name」的模板，
 * 名单数据以 `husband_name`/`wife_name` 为键，而标准前 5 列（姓名/称谓/性别/单位/桌号）全空 → 整列空白。
 *
 * 为空 / 非数组时回落到标准前 5 列，保证历史或异常数据仍有可用表头。
 */
export function toColumnDefs(input: unknown): GuestFieldDef[] {
  if (Array.isArray(input) && input.length) return input as GuestFieldDef[];
  return GUEST_FIELD_DEFS.slice(0, 5) as GuestFieldDef[];
}

/**
 * 从名单记录的实际数据键推导列定义（供 `columnDefs` 缺失/为空时兜底）。
 *
 * 场景：名单创建时未带模板（或模板无字段），`listRecords` 返回的 `columnDefs` 为空对象，
 * 此时不能再硬编码 `GUEST_FIELD_DEFS` —— 否则像婚礼这类以 `husband_name`/`wife_name` 为键的名单
 * 会被渲染成「姓名/称谓/性别/单位/桌号」全空白列。
 *
 * 取值规则：取所有记录 data 键的并集；标准 key 用中文表头，自定义 `ext_*` key 用 key 本身作表头，
 * 保证名单内容真实可见（必要时再结合模板字段设计补全友好表头）。
 */
export function deriveColumnsFromRecords(
  rows: { data?: Record<string, string | null> | null }[] | null | undefined,
): GuestFieldDef[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const r of rows ?? []) {
    const data = r?.data;
    if (!data || typeof data !== 'object') continue;
    for (const k of Object.keys(data)) {
      if (!seen.has(k)) {
        seen.add(k);
        keys.push(k);
      }
    }
  }
  return keys.map(
    (k) => getGuestFieldDef(k) ?? { key: k, label: k, type: 'string', required: false, example: '' },
  );
}

/** 名单行数据（JSONB 形状）：key → string|null */
export type GuestData = Record<string, string | null>;

/** 字段级校验错误 */
export interface GuestFieldError {
  field: string;
  message: string;
}

/**
 * 归一化名单行数据：
 *  - 去首尾空格
 *  - 空串 → null（铁律：空值统一 null）
 *  - 丢弃未登记字段（导入多余列不报错、不落库）
 *  - `gender` 归一化为大写 M/F/U
 */
export function normalizeGuestData(
  input: Record<string, unknown>,
  defs: readonly GuestFieldDef[] = GUEST_FIELD_DEFS,
): GuestData {
  const out: GuestData = {};
  for (const def of defs) {
    // 取值三级兜底：标准 key → 旧键别名（GUEST_FIELD_KEY_ALIASES）→ 中文表头
    const rawVal: unknown = pickFieldValue(input, def.key, def.label);
    let v = typeof rawVal === 'string' ? rawVal : rawVal == null ? '' : String(rawVal);
    v = v.trim();
    if (def.key === 'gender' && v) v = v.toUpperCase();
    out[def.key] = v === '' ? null : v;
  }
  return out;
}

/**
 * 校验名单行（须先经 `normalizeGuestData`）。
 * @returns 字段级错误数组；空数组表示合法。
 */
export function validateGuestData(
  data: GuestData,
  defs: readonly GuestFieldDef[] = GUEST_FIELD_DEFS,
): GuestFieldError[] {
  const errors: GuestFieldError[] = [];
  for (const def of defs) {
    const v = data?.[def.key];
    if (def.required) {
      if (v == null || v === '') {
        errors.push({ field: def.key, message: `${def.label}必填` });
        continue;
      }
    }
    if (v == null || v === '') continue; // 选填且为空 → 合法

    if (def.maxLen != null && [...v].length > def.maxLen) {
      errors.push({ field: def.key, message: `${def.label}不得超过 ${def.maxLen} 个字符` });
      continue;
    }
    if (def.type === 'enum' && def.values && !def.values.includes(v)) {
      errors.push({ field: def.key, message: `${def.label}取值必须为 ${def.values.join('/')}` });
      continue;
    }
    if (def.pattern && !new RegExp(def.pattern).test(v)) {
      errors.push({ field: def.key, message: `${def.label}格式不正确` });
    }
  }
  return errors;
}

/** 归一化 + 校验一步到位 */
export function normalizeAndValidateGuestData(
  input: Record<string, unknown>,
  defs: readonly GuestFieldDef[] = GUEST_FIELD_DEFS,
) {
  const data = normalizeGuestData(input, defs);
  return { data, errors: validateGuestData(data, defs) };
}

/**
 * 按性别推断称谓（名单未填 `guest_title` 时兜底，规范 §9.1）。
 * @returns '先生' | '女士' | ''（未知/未填时返回空串，调用方决定如何拼接）
 */
export function inferTitle(data: GuestData | null | undefined): string {
  if (!data) return '';
  const explicit = (data.guest_title ?? '').trim();
  if (explicit) return explicit;
  const g = (data.gender ?? '').toUpperCase();
  if (g === 'M') return '先生';
  if (g === 'F') return '女士';
  return '';
}

/* ───────────────────────────────────────────────────────────────
 * 名称字段三层约定（2026-10-19，按活动 type 分层）
 *
 *   活动级（batch 常量）      groom_name / bride_name   新人（结婚当事人）名义，仅婚礼活动
 *   记录级（GuestRecord.data）guest_name                非婚礼嘉宾姓名，必填
 *   记录级（GuestRecord.data）husband_name / wife_name  婚礼嘉宾夫妻/伴侣，婚礼专用
 *
 * 婚礼模板的 columnDefs 首列可以是 husband_name / wife_name
 * （`toColumnDefs` / `deriveColumnsFromRecords` 已支持「首列非 guest_name」）。
 * ─────────────────────────────────────────────────────────────── */

/** 非婚礼嘉宾（记录级）标准键 */
export const GUEST_NAME_KEY = 'guest_name';
/** 婚礼嘉宾（记录级）夫妻/伴侣标准键 */
export const HUSBAND_NAME_KEY = 'husband_name';
export const WIFE_NAME_KEY = 'wife_name';
/** 新人（活动级 batch 常量）键，仅婚礼活动出现 */
export const GROOM_NAME_KEY = 'groom_name';
export const BRIDE_NAME_KEY = 'bride_name';

/** 是否为婚礼活动（大小写不敏感；缺省按非婚礼处理） */
export function isWeddingActivity(type: string | null | undefined): boolean {
  return (type ?? '').toUpperCase() === 'WEDDING';
}

const nonEmptyField = (data: GuestData | null | undefined, key: string): boolean =>
  typeof data?.[key] === 'string' && (data[key] as string).trim() !== '';

/**
 * 按活动类型校验「记录级嘉宾姓名」。
 * - 非婚礼：`guest_name` 必须非空（姓名必填）；
 * - 婚礼：`guest_name` 可空，但 `husband_name` / `wife_name` 至少其一非空。
 *
 * 放 `packages/core` 供服务端导入校验 / 在线编辑保存 / 前端表单三端共用，
 * 避免各写一版导致口径漂移。
 */
export function validateGuestNameByType(
  data: GuestData | null | undefined,
  activityType: string | null | undefined,
): GuestFieldError[] {
  if (isWeddingActivity(activityType)) {
    if (!nonEmptyField(data, HUSBAND_NAME_KEY) && !nonEmptyField(data, WIFE_NAME_KEY)) {
      return [
        { field: HUSBAND_NAME_KEY, message: '婚礼请柬须填写丈夫或夫人姓名至少一项（husband_name / wife_name）' },
      ];
    }
    return [];
  }
  if (!nonEmptyField(data, GUEST_NAME_KEY)) {
    return [{ field: GUEST_NAME_KEY, message: '姓名必填' }];
  }
  return [];
}

/**
 * 汇总展示用宾客姓名（无 record 时的冗余展示 / 检索）：
 * - 非婚礼取 `guest_name`；
 * - 婚礼取 `husband_name` / `wife_name` 以 ❤️ 拼接（单填一方取该方，两者皆空回落 `guest_name`）。
 */
export function displayGuestName(
  data: GuestData | null | undefined,
  activityType: string | null | undefined,
): string {
  if (!data) return '';
  const v = (k: string): string => {
    const raw = data[k];
    return typeof raw === 'string' ? raw.trim() : '';
  };
  if (isWeddingActivity(activityType)) {
    const h = v(HUSBAND_NAME_KEY);
    const w = v(WIFE_NAME_KEY);
    if (h && w) return `${h} ❤️ ${w}`;
    if (h || w) return h || w;
    return v(GUEST_NAME_KEY);
  }
  return v(GUEST_NAME_KEY);
}
