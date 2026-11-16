/**
 * 业务申请 · 八大服务域目录（业务类型目录的后端真源）。
 *
 * 与 admin `config/businessCatalog.ts` 同源（编码保持一致）；纯 TS，供授权映射与校验使用。
 * 一级域 domain + 二级服务项 code；授权粒度到二级项（UserFeatureGrant.businessTypeCodes 存 code 数组）。
 *
 * 参考文档：docs/代理商视角资质中心模块规划-开发文档.md §6.5.2
 */

export interface BusinessServiceItem {
  code: string;
  label: string;
}

export interface BusinessDomain {
  code: string;
  label: string;
  items: BusinessServiceItem[];
  /** 该域审批通过后授予的 FEATURE_CATALOG 能力键（可能为空=仅记录不授予系统能力） */
  grantFeatures: string[];
}

/** 八大服务域目录（与 admin businessCatalog.ts 的 code 一一对应） */
export const BUSINESS_DOMAINS: BusinessDomain[] = [
  {
    code: 'DESIGN', label: '特约设计', grantFeatures: ['PROVIDER_LISTING'],
    items: [
      { code: 'DESIGN_INVITE', label: '请柬设计' },
      { code: 'DESIGN_POSTER', label: '海报' },
      { code: 'DESIGN_VI', label: '品牌VI' },
      { code: 'DESIGN_ILLUSTRATION', label: '插画' },
    ],
  },
  {
    code: 'PHOTO_VIDEO', label: '光影记录', grantFeatures: ['PROVIDER_LISTING'],
    items: [
      { code: 'PHOTO_WEDDING', label: '婚礼跟拍' },
      { code: 'PHOTO_EVENT', label: '活动摄影摄像' },
      { code: 'PHOTO_AD', label: '产品广告' },
      { code: 'PHOTO_AI', label: 'AI创作' },
    ],
  },
  {
    code: 'VENUE', label: '宴会场地布置', grantFeatures: ['PROVIDER_LISTING'],
    items: [
      { code: 'VENUE_WEDDING', label: '婚宴' },
      { code: 'VENUE_MEETING', label: '会议' },
      { code: 'VENUE_BIRTHDAY', label: '生日宴' },
      { code: 'VENUE_TEAMBUILD', label: '团建' },
      { code: 'VENUE_OTHER', label: '其他' },
    ],
  },
  {
    code: 'FLORAL_GIFT', label: '花艺礼赠', grantFeatures: ['PROVIDER_LISTING'],
    items: [
      { code: 'FLORAL_FRESH', label: '鲜花' },
      { code: 'FLORAL_WEDDING', label: '婚礼花艺' },
      { code: 'FLORAL_GIFTBOX', label: '礼品礼盒' },
    ],
  },
  {
    code: 'CEREMONY', label: '仪式执事', grantFeatures: ['PROVIDER_LISTING'],
    items: [
      { code: 'CEREMONY_WEDDING', label: '婚礼督导' },
      { code: 'CEREMONY_FUNERAL', label: '丧礼陪伴' },
      { code: 'CEREMONY_RECEPTION', label: '企业接待' },
      { code: 'CEREMONY_MC', label: '活动司仪' },
    ],
  },
  {
    code: 'PERFORMANCE', label: '演艺馆', grantFeatures: ['PROVIDER_LISTING'],
    items: [
      { code: 'PERF_BAND', label: '乐队' },
      { code: 'PERF_DANCE', label: '舞蹈团' },
      { code: 'PERF_SINGER', label: '歌手' },
      { code: 'PERF_HOST', label: '主持人' },
    ],
  },
  {
    code: 'CATERING', label: '套餐配送', grantFeatures: ['PROVIDER_LISTING'],
    items: [
      { code: 'CATERING_DRINK', label: '酒水' },
      { code: 'CATERING_FRUIT', label: '干果水果' },
      { code: 'CATERING_DESSERT', label: '甜点' },
    ],
  },
  {
    code: 'HOME_STYLING', label: '新房布置', grantFeatures: ['PROVIDER_LISTING'],
    items: [
      { code: 'HOME_FURNITURE', label: '家具布置' },
      { code: 'HOME_CLEAN', label: '打扫卫生' },
      { code: 'HOME_SOFT', label: '软装' },
    ],
  },
];

const ALL_ITEMS = BUSINESS_DOMAINS.flatMap((d) => d.items.map((i) => ({ ...i, domain: d.code })));
const ITEM_CODES = new Set(ALL_ITEMS.map((i) => i.code));
const DOMAIN_CODES = new Set(BUSINESS_DOMAINS.map((d) => d.code));

export interface BusinessTypeRef {
  domain: string;
  code: string;
  label?: string;
}

/** 校验业务类型数组：至少 1 项、每项 code 必须在目录内、domain 与 code 必须匹配 */
export function validateBusinessTypes(input: unknown): { ok: boolean; error?: string; normalized?: BusinessTypeRef[] } {
  if (!Array.isArray(input) || input.length === 0) {
    return { ok: false, error: '请至少选择一项业务类型' };
  }
  const normalized: BusinessTypeRef[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    const code = String((raw as any)?.code ?? '').trim();
    const domain = String((raw as any)?.domain ?? '').trim();
    if (!ITEM_CODES.has(code)) return { ok: false, error: `未知的业务项：${code}` };
    if (!DOMAIN_CODES.has(domain)) return { ok: false, error: `未知的服务域：${domain}` };
    const item = ALL_ITEMS.find((i) => i.code === code);
    if (!item || item.domain !== domain) return { ok: false, error: `业务项与服务域不匹配：${domain}/${code}` };
    if (seen.has(code)) continue;
    seen.add(code);
    normalized.push({ domain, code, label: item.label });
  }
  if (normalized.length === 0) return { ok: false, error: '请至少选择一项业务类型' };
  return { ok: true, normalized };
}

/** 由业务类型数组推导应授予的 FEATURE_CATALOG 能力键（去重） */
export function deriveGrantFeatures(types: BusinessTypeRef[]): string[] {
  const domains = new Set(types.map((t) => t.domain));
  const features = new Set<string>();
  for (const d of BUSINESS_DOMAINS) {
    if (domains.has(d.code)) d.grantFeatures.forEach((f) => features.add(f));
  }
  return [...features];
}

/** 作用域收缩校验：scope 必须是 agentRegionPath 自身或其子前缀，不得扩大/跨区 */
export function validateScopeWithin(agentRegionPath: string | null | undefined, scope: string | null | undefined): boolean {
  const own = String(agentRegionPath ?? '').trim();
  const target = String(scope ?? '').trim();
  if (!target) return true; // 未指定作用域=默认自身辖区
  if (!own) return false; // 代理商未配辖区却指定作用域 → 拒绝
  return target === own || target.startsWith(`${own}/`);
}
