/**
 * 「业务申请表单 / 主体资质材料」↔「账户详情 / 身份认证资料」字段映射唯一真源。
 *
 * 🔴 单一数据源铁律：这两个板块是**同一份 User 表资料的两个视图**。
 *  - 字段名恒等于 User 模型字段（realName / gender / nation / idCard / idCardAddress /
 *    idCardExpire / idCardLongTerm / idCardFront / idCardBack）；
 *  - 禁止在 QualificationApplication 里另建资料表，也禁止前端再传一份「申请人姓名 / 证件号码」
 *    之类的副本字段；服务端在同一事务内只写 User 表，申请单材料列仅作提交时刻审计快照；
 *  - 表单回填走 readIdentityMaterial(profile)，提交走 toIdentityMaterialInput(fields)，
 *    两端（web / 运营端用户视角）共用本文件，杜绝命名漂移。
 */
export interface IdentityMaterialFields {
  /** 申请人姓名 ↔ User.realName */
  realName: string;
  /** 性别 ↔ User.gender（M / F / U） */
  gender: string;
  /** 民族 ↔ User.nation */
  nation: string;
  /** 证件号码 ↔ User.idCard */
  idCard: string;
  /** 住址 ↔ User.idCardAddress */
  idCardAddress: string;
  /** 证件有效期 ↔ User.idCardExpire（YYYY-MM-DD；长期有效时为空） */
  idCardExpire: string;
  /** 证件长期有效 ↔ User.idCardLongTerm */
  idCardLongTerm: boolean;
  /** 身份证 · 人像面 ↔ User.idCardFront */
  idCardFront: string;
  /** 身份证 · 国徽面 ↔ User.idCardBack */
  idCardBack: string;
}

export const EMPTY_IDENTITY_MATERIAL: IdentityMaterialFields = {
  realName: '',
  gender: '',
  nation: '',
  idCard: '',
  idCardAddress: '',
  idCardExpire: '',
  idCardLongTerm: false,
  idCardFront: '',
  idCardBack: '',
};

/** 性别下拉选项（编码与 User.gender 同枚举；标签仅用于展示） */
export const GENDER_OPTIONS: { value: string; label: string }[] = [
  { value: 'M', label: '男' },
  { value: 'F', label: '女' },
  { value: 'U', label: '未知' },
];

/** 我国 56 个民族（固定顺序，含「汉族」首项）——账户详情与业务申请表单共用 */
export const NATIONS_56: string[] = [
  '汉族', '蒙古族', '回族', '藏族', '维吾尔族', '苗族', '彝族', '壮族', '布依族', '朝鲜族',
  '满族', '侗族', '瑶族', '白族', '土家族', '哈尼族', '哈萨克族', '傣族', '黎族', '傈僳族',
  '佤族', '畲族', '高山族', '拉祜族', '水族', '东乡族', '纳西族', '景颇族', '柯尔克孜族', '土族',
  '达斡尔族', '仫佬族', '羌族', '布朗族', '撒拉族', '毛南族', '仡佬族', '锡伯族', '阿昌族', '普米族',
  '塔吉克族', '怒族', '乌孜别克族', '俄罗斯族', '鄂温克族', '德昂族', '保安族', '裕固族', '京族', '塔塔尔族',
  '独龙族', '鄂伦春族', '赫哲族', '门巴族', '珞巴族', '基诺族',
];

/** 把身份证 OCR / 任意输入归一为 56 民族之一的全称；未知则保留原输入 */
export function matchNation(raw?: string | null): string {
  const s = (raw ?? '').trim();
  if (!s) return '';
  const exact = NATIONS_56.find((n) => n === s);
  if (exact) return exact;
  const short = s.replace(/族$/, '');
  const byShort = NATIONS_56.find((n) => n.replace(/族$/, '') === short);
  return byShort ?? s;
}

/**
 * 从「身份认证资料」（User 表 profile / 登录态 user）读出表单所需字段。
 * 资料不全时对应字段为空串，由用户自行填写；绝不猜测或用其他字段顶替。
 */
export function readIdentityMaterial(profile: Record<string, any> | null | undefined): IdentityMaterialFields {
  const p = profile ?? {};
  const s = (v: unknown) => (v == null ? '' : String(v));
  return {
    realName: s(p.realName),
    gender: s(p.gender),
    nation: s(p.nation),
    idCard: s(p.idCard),
    idCardAddress: s(p.idCardAddress),
    idCardExpire: s(p.idCardExpire),
    idCardLongTerm: !!p.idCardLongTerm,
    idCardFront: s(p.idCardFront),
    idCardBack: s(p.idCardBack),
  };
}

/** 提交契约：把表单值原样映射为服务端 IdentityMaterialInput（字段名与 User 表一一对应） */
export function toIdentityMaterialInput(f: IdentityMaterialFields): IdentityMaterialFields {
  return { ...f };
}

/**
 * 多来源回填合并（2026-11-12 修复「只回填姓名」的唯一真源）。
 *
 * 🔴 登录响应 `res.user`（validateUser）曾只带 realName，其余 8 个身份字段缺失；
 *    若表单先写入这份残缺快照，再用 `hasAny ? prev : next` 判断，会因 realName 非空
 *    直接跳过 dashboard 补全 ⇒ 表现为「只回填姓名」。
 *
 * 正解：逐个字段合并 —— 只填补**当前为空**的字段，绝不覆盖
 *  ① 用户手动输入 / 修改的值；② 注册即入驻预填值；③ 重提模式从原单载入的值。
 * boolean 字段（idCardLongTerm）没有「空」语义，仅当 incoming 为 true 且当前为 false 时补 true。
 *
 * @param current 当前表单值（用户输入优先）
 * @param incoming 新数据源（登录态 / dashboard.profile / 详情投影）
 */
export function mergeIdentityMaterial(
  current: IdentityMaterialFields,
  incoming: IdentityMaterialFields,
): IdentityMaterialFields {
  const out = { ...current };
  (Object.keys(EMPTY_IDENTITY_MATERIAL) as (keyof IdentityMaterialFields)[]).forEach((k) => {
    if (k === 'idCardLongTerm') {
      if (!out.idCardLongTerm && incoming.idCardLongTerm) out.idCardLongTerm = true;
      return;
    }
    const cur = (out[k] as string) ?? '';
    const next = (incoming[k] as string) ?? '';
    if (!cur.trim() && next.trim()) (out[k] as string) = next;
  });
  return out;
}

/** 哪些字段在「身份认证资料」中缺失（用于「资料中缺失的字段请手动填写」提示，不阻断交互） */
export function identityMaterialMissing(f: IdentityMaterialFields): string[] {
  const miss: string[] = [];
  if (!f.realName.trim()) miss.push('申请人姓名');
  if (!f.gender.trim()) miss.push('性别');
  if (!f.nation.trim()) miss.push('民族');
  if (!f.idCard.trim()) miss.push('证件号码');
  if (!f.idCardAddress.trim()) miss.push('住址');
  if (!f.idCardLongTerm && !f.idCardExpire.trim()) miss.push('证件有效期');
  if (!f.idCardFront.trim()) miss.push('身份证 · 人像面');
  if (!f.idCardBack.trim()) miss.push('身份证 · 国徽面');
  return miss;
}
