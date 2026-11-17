/**
 * 「身份认证资料」证件联动规则内核（唯一真源 / 纯 TS、零 React、零宿主依赖）。
 *
 * 适用范围：web 端「账户详情 / 身份认证资料」与运营端四视角
 * （用户视角 / 服务商视角 / 代理商视角 / 管理总台）「账户详情 / 身份认证资料」。
 * 三件事必须只在这里定义，宿主页面不得再各写一份：
 *  ① 身份证号 ⇄ 出生日期联动与一致性校验；
 *  ② 出生日期 → 周岁年龄 → 证件有效期档位 → 有效期至 / 长期有效回填；
 *  ③ 全部提示文案（含校验失败错误文案）。
 *
 * 设计原则：
 *  - 纯函数、可单测；`applyIdentityCert*()` 返回「下一份编辑态 + 提示」，
 *    由 `qualification-ui/useIdentityCertLinkage` 负责写回宿主表单状态；
 *  - 不读取 localStorage / 网络 / 登录态，日期基准由调用方显式传入（默认本地当天）；
 *  - 证件号只做「格式 + 内嵌日期合法性」解析，校验位验真单独走 isValidIdCard，
 *    二者职责分离：输入过程中即便校验位敲错，也能解析出正确的出生年月日。
 */

/* ───────────────── 身份证号 ───────────────── */

const ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const ID_CHECKS = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'];

/** 输入归一：去空白、大写 X、剔除非 [0-9X] 字符、最多 18 位 */
export function normalizeIdCardInput(raw?: string | null): string {
  return (raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^\dX]/g, '')
    .slice(0, 18);
}

/** 大陆二代身份证号：18 位 + GB 11643-1999 mod 11-2 校验位验真 */
export function isValidIdCard(raw?: string | null): boolean {
  const id = normalizeIdCardInput(raw);
  if (!/^\d{17}[\dX]$/.test(id)) return false;
  let sum = 0;
  for (let i = 0; i < 17; i += 1) sum += Number(id[i]) * ID_WEIGHTS[i];
  return ID_CHECKS[sum % 11] === id[17];
}

/* ───────────────── 日期 ───────────────── */

const pad2 = (n: number) => String(n).padStart(2, '0');

export interface Ymd {
  y: number;
  m: number;
  d: number;
}

/** 严格 YYYY-MM-DD 解析（校验真实公历日期，拒绝 2026-02-30 之类） */
export function parseYmd(v?: string | null): Ymd | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((v ?? '').trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return { y, m: mo, d };
}

export const ymdToString = (p: Ymd): string => `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;

/** 系统当前日期（本地时区，非 UTC），用于周岁与有效期计算 */
export function systemToday(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

const isLeapYear = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** 公历年加法：同月同日 +N 年；2 月 29 日在平年回落 2 月 28 日 */
export function addYears(base: string, years: number): string {
  const p = parseYmd(base);
  if (!p) return '';
  const y = p.y + years;
  const maxDay = new Date(y, p.m, 0).getDate();
  return `${y}-${pad2(p.m)}-${pad2(Math.min(p.d, maxDay))}`;
}

/**
 * 身份证号 → 出生日期（第 7—14 位 YYYYMMDD）。
 * 只要求「18 位格式 + 内嵌日期为合法公历日期」，不要求校验位通过。
 * 返回 null 表示尚不足以回填（未输满 / 日期非法），宿主应保持原值不动。
 */
export function parseIdCardBirthDate(raw?: string | null): string | null {
  const id = normalizeIdCardInput(raw);
  if (!/^\d{17}[\dX]$/.test(id)) return null;
  const s = id.slice(6, 14);
  const birth = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  return parseYmd(birth) ? birth : null;
}

/**
 * 周岁（实足年龄）：按「今年生日是否已过」计算完整年数，不做四舍五入、不按年份差直接相减。
 *  - 生日当天即满该周岁；生日前一天仍算上一周岁（差 1 天也不进位，即「不满整年」）；
 *  - 2 月 29 日出生者，平年以 2 月 28 日为周年日。
 * 返回 null 表示日期不可用。
 */
export function ageInFullYears(birth: string, today: string): number | null {
  const b = parseYmd(birth);
  const t = parseYmd(today);
  if (!b || !t) return null;
  let age = t.y - b.y;
  const anniversaryDay = b.m === 2 && b.d === 29 && !isLeapYear(t.y) ? 28 : b.d;
  if (t.m < b.m || (t.m === b.m && t.d < anniversaryDay)) age -= 1;
  return Math.max(0, age);
}

/* ───────────────── 有效期档位 ───────────────── */

/**
 * 《居民身份证法》年龄档位（唯一真源）：
 *  - 未满 16 周岁          → 5 年
 *  - 16 ～ 25 周岁（含 16 / 25）→ 10 年
 *  - 26 ～ 45 周岁（含 26 / 45）→ 20 年
 *  - 46 周岁及以上         → 长期有效（不填日期 + 自动勾选）
 * 边界全部由 ageInFullYears 的「周岁」口径裁定，因此 16 / 26 / 46 周岁生日当天
 * 即进入下一档，生日前一天仍留在上一档（含临界年龄、不满整年）。
 */
export type CertValidityBand = 'UNDER_16' | 'AGE_16_25' | 'AGE_26_45' | 'LONG_TERM' | 'UNKNOWN';

export const IDENTITY_CERT_BANDS: {
  band: Exclude<CertValidityBand, 'UNKNOWN'>;
  minAge: number;
  maxAge: number | null;
  years: number | null;
  label: string;
}[] = [
  { band: 'UNDER_16', minAge: 0, maxAge: 15, years: 5, label: '未满 16 周岁 · 5 年' },
  { band: 'AGE_16_25', minAge: 16, maxAge: 25, years: 10, label: '16～25 周岁 · 10 年' },
  { band: 'AGE_26_45', minAge: 26, maxAge: 45, years: 20, label: '26～45 周岁 · 20 年' },
  { band: 'LONG_TERM', minAge: 46, maxAge: null, years: null, label: '46 周岁及以上 · 长期有效' },
];

export interface CertValidityResult {
  kind: 'DATED' | 'LONG_TERM' | 'UNKNOWN';
  band: CertValidityBand;
  /** 周岁（实足年龄） */
  age: number | null;
  /** 法定有效年限；长期有效为 null */
  years: number | null;
  /** 有效期至（YYYY-MM-DD）；长期有效为 '' */
  expire: string;
  /** 是否长期有效 */
  longTerm: boolean;
  bandLabel: string;
}

/**
 * 依据「身份证号内嵌出生年月日」+「系统当前日期」计算年龄并判断档位。
 * 有效期截止日期 = 计算基准日（系统当前日期，视同发证/计算日）+ 法定年限，
 * 同月同日；基准日或目标年为 2 月 29 日且目标年为平年时取 2 月 28 日。
 */
export function computeCertValidity(birth: string, today: string): CertValidityResult {
  const age = ageInFullYears(birth, today);
  if (age === null) {
    return { kind: 'UNKNOWN', band: 'UNKNOWN', age: null, years: null, expire: '', longTerm: false, bandLabel: '' };
  }
  const hit = IDENTITY_CERT_BANDS.find((b) => age >= b.minAge && (b.maxAge === null || age <= b.maxAge))!;
  if (hit.band === 'LONG_TERM') {
    return {
      kind: 'LONG_TERM', band: hit.band, age, years: null,
      expire: '', longTerm: true, bandLabel: hit.label,
    };
  }
  const years = hit.years!;
  return {
    kind: 'DATED', band: hit.band, age, years,
    expire: addYears(today, years), longTerm: false, bandLabel: hit.label,
  };
}

/* ───────────────── 文案（唯一真源，五视角同文案） ───────────────── */

export const IDENTITY_CERT_TEXT = {
  /** 证件号本身不合法：行内错误 + 保存拦截 */
  invalidIdCard: '身份证号校验失败：应为 18 位，末位可为 X，校验位不正确',
  /** 手动改出生日期与证件号不一致：先出明确错误提示，再按证件号回填 */
  birthMismatch: (input: string, expected: string) =>
    `出生日期与身份证号不一致：填写「${input || '空'}」，证件记载「${expected}」。将按身份证号回填为 ${expected}。`,
  /** 回填完成后的跟进提示（错误提示先出现，随后本条信息提示 + 实际回填） */
  birthMismatchSettled: (birth: string, r: CertValidityResult) =>
    r.kind === 'LONG_TERM'
      ? `已按身份证号回填出生日期 ${birth}；当前 ${r.age} 周岁（46 周岁及以上），证件长期有效，已清空有效期日期并自动勾选「长期有效」。`
      : `已按身份证号回填出生日期 ${birth}；当前 ${r.age} 周岁，按 ${r.years} 年有效期计算完成，已回填「有效期至」${r.expire}。`,
  /** 未填证件号时点「重新计算」 */
  noIdCard: '请先填写 18 位身份证号，再计算出生日期与证件有效期。',
  /** 证件号内嵌日期非法、无法计算 */
  invalidBirth: '身份证号中的出生年月日不是合法日期，无法计算证件有效期。',
  /** 自动回填（有期限档） */
  datedBackfill: (birth: string, age: number, years: number, expire: string) =>
    `已按身份证号回填出生日期 ${birth}；当前 ${age} 周岁，按 ${years} 年有效期计算完成，已回填「有效期至」${expire}。`,
  /** 自动回填（长期有效档） */
  longTermBackfill: (birth: string, age: number) =>
    `已按身份证号回填出生日期 ${birth}；当前 ${age} 周岁（46 周岁及以上），证件长期有效，已清空有效期日期并自动勾选「长期有效」。`,
  /** 手动重新计算（有期限档） */
  recomputeDated: (age: number, years: number, expire: string) =>
    `已重新计算：当前 ${age} 周岁，按 ${years} 年有效期回填「有效期至」${expire}。`,
  /** 手动重新计算（长期有效档） */
  recomputeLongTerm: (age: number) =>
    `已重新计算：当前 ${age} 周岁（46 周岁及以上），证件长期有效，已清空有效期日期并自动勾选「长期有效」。`,
} as const;

/* ───────────────── 编辑态联动（纯 reducer） ───────────────── */

/** 联动涉及的四个字段；字段真源仍是 User 表，宿主表单只是投影 */
export interface IdentityCertState {
  idCard: string;
  idCardBirthDate: string;
  idCardExpire: string;
  idCardLongTerm: boolean;
}

export interface IdentityCertNotice {
  kind: 'error' | 'info';
  text: string;
  /** 单调递增序号：同一文案重复出现时也能让 E2E 观察到「新一次提示」 */
  seq: number;
}

export interface IdentityCertChangeResult {
  state: IdentityCertState;
  notice: IdentityCertNotice | null;
  /** 本次是否真的计算并回填了有效期（供验收断言） */
  backfilled: boolean;
}

let noticeSeq = 0;
const notice = (kind: 'error' | 'info', text: string): IdentityCertNotice => ({
  kind, text, seq: ++noticeSeq,
});

/** 计算 → 回填：唯一出口。先 computeCertValidity，计算完成后再一次性写回三字段。 */
function withValidityBackfill(
  state: IdentityCertState,
  birth: string,
  today: string,
  textOf: (r: CertValidityResult) => string | null,
): IdentityCertChangeResult {
  const r = computeCertValidity(birth, today);
  if (r.kind === 'UNKNOWN') {
    return {
      state,
      notice: notice('error', IDENTITY_CERT_TEXT.invalidBirth),
      backfilled: false,
    };
  }
  const next: IdentityCertState = {
    ...state,
    idCardBirthDate: birth,
    idCardExpire: r.expire,
    idCardLongTerm: r.longTerm,
  };
  const text = textOf(r);
  return { state: next, notice: text ? notice('info', text) : null, backfilled: true };
}

/**
 * 事件一：输入 / 粘贴 / OCR 回填「身份证号」。
 *  - 归一后写回证件号；
 *  - 满 18 位且内嵌日期合法 ⇒ 解析出生日期 → 计算周岁与档位 → 计算完成后回填
 *    出生日期 + 有效期至 + 长期有效（一次 patch）；
 *  - 未满 18 位或日期非法 ⇒ 不动其余字段，仅清除提示，避免打字过程中误清空历史值。
 */
export function applyIdCardChange(
  state: IdentityCertState,
  raw: string,
  today: string,
): IdentityCertChangeResult {
  const idCard = normalizeIdCardInput(raw);
  const base: IdentityCertState = { ...state, idCard };
  const birth = parseIdCardBirthDate(idCard);
  if (!birth) return { state: base, notice: null, backfilled: false };
  return withValidityBackfill(base, birth, today, (r) =>
    r.kind === 'LONG_TERM'
      ? IDENTITY_CERT_TEXT.longTermBackfill(birth, r.age!)
      : IDENTITY_CERT_TEXT.datedBackfill(birth, r.age!, r.years!, r.expire),
  );
}

/**
 * 事件二：手动修改「出生日期」。
 *  - 证件号可解析且完全一致 ⇒ 通过（清除提示、接受手填值，并重算有效期保持一致）；
 *  - 证件号可解析但不一致 ⇒ 先返回「错误提示 + 用户手填值」，
 *    再由 hook 延迟一个节拍按证件号解析结果回填（见 pendingBackfill）；
 *  - 输入尚未成形（空值 / 非完整合法日期）⇒ 不校验、不回填，纯接受手填，避免打断打字；
 *  - 证件号不可解析 ⇒ 不做一致性校验，也不计算有效期（缺少年龄依据），仅接受手填值。
 */
export function applyBirthDateChange(
  state: IdentityCertState,
  raw: string,
  today: string,
): IdentityCertChangeResult & { pendingBackfill?: IdentityCertState; pendingNotice?: IdentityCertNotice } {
  const birthInput = (raw ?? '').trim();
  // 输入未成形（清空、只敲到「1992-08」这类非完整合法日期）时不做一致性校验：
  // 否则每敲一个字符都会先报错、再被强制回填，用户无法把日期打完。
  if (!parseYmd(birthInput)) {
    return { state: { ...state, idCardBirthDate: birthInput }, notice: null, backfilled: false };
  }
  const expected = parseIdCardBirthDate(state.idCard);
  if (!expected) {
    return { state: { ...state, idCardBirthDate: birthInput }, notice: null, backfilled: false };
  }
  if (birthInput === expected) {
    // 完全一致 ⇒ 通过；顺带按同一规则重算有效期，保证「回填与校验行为」在五视角一致。
    return withValidityBackfill({ ...state, idCardBirthDate: birthInput }, expected, today, () => null);
  }
  const err = notice('error', IDENTITY_CERT_TEXT.birthMismatch(birthInput, expected));
  const settled = withValidityBackfill(
    { ...state, idCardBirthDate: expected },
    expected,
    today,
    (r) => IDENTITY_CERT_TEXT.birthMismatchSettled(expected, r),
  );
  return {
    // 阶段 1：保留用户手填值 + 立即展示错误提示
    state: { ...state, idCardBirthDate: birthInput },
    notice: err,
    backfilled: false,
    // 阶段 2（由 hook 延迟一个可观察的节拍）：按证件号解析结果回填 + 跟进信息提示
    pendingBackfill: settled.state,
    pendingNotice: settled.notice ?? undefined,
  };
}

/** 事件三：手动重新计算（不改证件号，按当前证件号重跑一次完整联动） */
export function recomputeIdentityCert(state: IdentityCertState, today: string): IdentityCertChangeResult {
  const birth = parseIdCardBirthDate(state.idCard);
  if (!birth) {
    return {
      state,
      notice: notice('error', state.idCard ? IDENTITY_CERT_TEXT.invalidBirth : IDENTITY_CERT_TEXT.noIdCard),
      backfilled: false,
    };
  }
  return withValidityBackfill(state, birth, today, (r) =>
    r.kind === 'LONG_TERM'
      ? IDENTITY_CERT_TEXT.recomputeLongTerm(r.age!)
      : IDENTITY_CERT_TEXT.recomputeDated(r.age!, r.years!, r.expire),
  );
}

/** 行内证件号错误：仅当本次编辑相对原值真的改动、且校验位不通过时提示（兼容历史脏数据） */
export function idCardInputError(state: IdentityCertState, baselineIdCard: string): string | undefined {
  if (!state.idCard) return undefined;
  if (state.idCard === (baselineIdCard ?? '')) return undefined;
  return isValidIdCard(state.idCard) ? undefined : IDENTITY_CERT_TEXT.invalidIdCard;
}

/* ───────────────── 字段顺序（唯一真源） ───────────────── */

/**
 * 2026-11-14：按需求把「身份证号」与「出生日期」互换位置。
 * 两列网格下即为：人像面 | 国徽面 / 姓名 | 性别 / 民族 | 身份证号 / 出生日期 | 住址 /
 * 有效期至 | 长期有效。web 与运营端四视角均由本数组驱动，禁止再手写顺序。
 */
export type IdentityCertFieldKey =
  | 'idCardFront'
  | 'idCardBack'
  | 'realName'
  | 'gender'
  | 'nation'
  | 'idCard'
  | 'idCardBirthDate'
  | 'idCardAddress'
  | 'idCardExpire'
  | 'idCardLongTerm';

export const IDENTITY_CERT_FIELD_ORDER: IdentityCertFieldKey[] = [
  'idCardFront', 'idCardBack',
  'realName', 'gender',
  'nation', 'idCard',
  'idCardBirthDate', 'idCardAddress',
  'idCardExpire', 'idCardLongTerm',
];

export const IDENTITY_CERT_FIELD_LABELS: Record<IdentityCertFieldKey, string> = {
  idCardFront: '身份证 · 人像面',
  idCardBack: '身份证 · 国徽面',
  realName: '姓名',
  gender: '性别',
  nation: '民族',
  idCard: '身份证号',
  idCardBirthDate: '出生日期',
  idCardAddress: '住址',
  idCardExpire: '有效期至',
  idCardLongTerm: '长期有效',
};

export const IDENTITY_CERT_FIELD_TESTIDS: Record<IdentityCertFieldKey, string> = {
  idCardFront: 'identity-front',
  idCardBack: 'identity-back',
  realName: 'account-realName',
  gender: 'gender-select',
  nation: 'nation-input',
  idCard: 'account-idCard',
  idCardBirthDate: 'birthdate-input',
  idCardAddress: 'account-address',
  idCardExpire: 'account-cert-expire',
  idCardLongTerm: 'account-cert-longterm',
};
