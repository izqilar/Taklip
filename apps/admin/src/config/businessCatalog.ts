/**
 * 业务申请 · 八大服务域目录（admin 前端真源）。
 * 与 apps/server/src/business/business-catalog.ts 同源（code 一一对应）。
 * 纯常量，无 i18n 依赖；展示层按需用 t() 包裹 label。
 */

export interface BusinessServiceItem {
  code: string;
  label: string;
}

export interface BusinessDomain {
  code: string;
  label: string;
  items: BusinessServiceItem[];
}

export const BUSINESS_DOMAINS: BusinessDomain[] = [
  { code: 'DESIGN', label: '特约设计', items: [
    { code: 'DESIGN_INVITE', label: '请柬设计' }, { code: 'DESIGN_POSTER', label: '海报' },
    { code: 'DESIGN_VI', label: '品牌VI' }, { code: 'DESIGN_ILLUSTRATION', label: '插画' },
  ] },
  { code: 'PHOTO_VIDEO', label: '光影记录', items: [
    { code: 'PHOTO_WEDDING', label: '婚礼跟拍' }, { code: 'PHOTO_EVENT', label: '活动摄影摄像' },
    { code: 'PHOTO_AD', label: '产品广告' }, { code: 'PHOTO_AI', label: 'AI创作' },
  ] },
  { code: 'VENUE', label: '宴会场地布置', items: [
    { code: 'VENUE_WEDDING', label: '婚宴' }, { code: 'VENUE_MEETING', label: '会议' },
    { code: 'VENUE_BIRTHDAY', label: '生日宴' }, { code: 'VENUE_TEAMBUILD', label: '团建' },
    { code: 'VENUE_OTHER', label: '其他' },
  ] },
  { code: 'FLORAL_GIFT', label: '花艺礼赠', items: [
    { code: 'FLORAL_FRESH', label: '鲜花' }, { code: 'FLORAL_WEDDING', label: '婚礼花艺' },
    { code: 'FLORAL_GIFTBOX', label: '礼品礼盒' },
  ] },
  { code: 'CEREMONY', label: '仪式执事', items: [
    { code: 'CEREMONY_WEDDING', label: '婚礼督导' }, { code: 'CEREMONY_FUNERAL', label: '丧礼陪伴' },
    { code: 'CEREMONY_RECEPTION', label: '企业接待' }, { code: 'CEREMONY_MC', label: '活动司仪' },
  ] },
  { code: 'PERFORMANCE', label: '演艺馆', items: [
    { code: 'PERF_BAND', label: '乐队' }, { code: 'PERF_DANCE', label: '舞蹈团' },
    { code: 'PERF_SINGER', label: '歌手' }, { code: 'PERF_HOST', label: '主持人' },
  ] },
  { code: 'CATERING', label: '套餐配送', items: [
    { code: 'CATERING_DRINK', label: '酒水' }, { code: 'CATERING_FRUIT', label: '干果水果' },
    { code: 'CATERING_DESSERT', label: '甜点' },
  ] },
  { code: 'HOME_STYLING', label: '新房布置', items: [
    { code: 'HOME_FURNITURE', label: '家具布置' }, { code: 'HOME_CLEAN', label: '打扫卫生' },
    { code: 'HOME_SOFT', label: '软装' },
  ] },
];

export const BUSINESS_TYPE_OPTIONS = BUSINESS_DOMAINS.map((d) => ({
  label: d.label,
  value: d.code,
  children: d.items.map((i) => ({ label: i.label, value: `${d.code}:${i.code}` })),
}));

/** 业务状态展示文案与色调 */
export const BUSINESS_STATUS: Record<string, { label: string; tone: string }> = {
  DRAFT: { label: '草稿', tone: 'mut' },
  PENDING: { label: '待总台终审', tone: 'warn' },
  APPROVED: { label: '已通过', tone: 'ok' },
  REJECTED: { label: '已驳回', tone: 'bad' },
  WITHDRAWN: { label: '已撤回', tone: 'mut' },
  EXPIRED: { label: '已到期', tone: 'warn' },
};

/** 把 [{domain,code,label}] 渲染为「域/项」短标签 */
export function businessTypeLabels(types: any): string[] {
  if (!Array.isArray(types)) return [];
  return types.map((t) => {
    const domain = BUSINESS_DOMAINS.find((d) => d.code === t.domain);
    const item = domain?.items.find((i) => i.code === t.code);
    return `${domain?.label ?? t.domain} · ${item?.label ?? t.label ?? t.code}`;
  });
}
