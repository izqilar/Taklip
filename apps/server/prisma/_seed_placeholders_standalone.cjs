/* 独立固化脚本：仅把「占位符注册表」按 字段架构重构-标准化落地开发规范.md §附录 A 全集 重写为系统默认字段。
 * 不重跑整库 seed，避免误改开发账号。
 * 用法：DATABASE_URL="..." node prisma/_seed_placeholders_standalone.cjs
 */
const { PrismaClient } = require('./prisma-client');
const prisma = new PrismaClient();

const AUTHORITATIVE_PLACEHOLDERS = [
  // —— A1 record 型（记录行字段，GuestRecord.data 映射键）——
  { key: 'guest_name', label: '姓名', scope: 'record', type: 'text', required: true },
  { key: 'guest_title', label: '称谓', scope: 'record', type: 'text', required: false },
  { key: 'husband_name', label: '丈夫姓名', scope: 'record', type: 'text', required: false },
  { key: 'wife_name', label: '夫人姓名', scope: 'record', type: 'text', required: false },
  { key: 'gender', label: '性别', scope: 'record', type: 'text', required: false },
  { key: 'unit', label: '单位', scope: 'record', type: 'text', required: false },
  { key: 'table_no', label: '桌号', scope: 'record', type: 'text', required: false },
  { key: 'phone', label: '手机号', scope: 'record', type: 'text', required: false },
  { key: 'address', label: '地址', scope: 'record', type: 'address', required: false },
  { key: 'wechat', label: '微信号', scope: 'record', type: 'text', required: false },
  { key: 'qq', label: 'QQ号', scope: 'record', type: 'text', required: false },
  { key: 'remark', label: '备注', scope: 'record', type: 'text', required: false },
  // —— A2 batch 型（常量行字段，活动级常量）——
  { key: 'groom_name', label: '新郎姓名', scope: 'batch', type: 'text', required: false },
  { key: 'bride_name', label: '新娘姓名', scope: 'batch', type: 'text', required: false },
  { key: 'activity_title', label: '活动标题', scope: 'batch', type: 'text', required: false },
  { key: 'venue_name', label: '场地名称', scope: 'batch', type: 'text', required: false },
  { key: 'venue_address', label: '场地详址', scope: 'batch', type: 'address', required: false },
  { key: 'activity_date', label: '活动日期', scope: 'batch', type: 'datetime', required: false },
  { key: 'banquet_at', label: '宴席时间', scope: 'batch', type: 'datetime', required: false },
  { key: 'ceremony_at', label: '仪式时间', scope: 'batch', type: 'datetime', required: false },
  { key: 'host_name', label: '主办方署名', scope: 'batch', type: 'text', required: false },
];

async function main() {
  // 旧合并字段 couple_names 已被 groom_name/bride_name 取代；wedding_date 为旧版设计残留（附录 A 不含、无引用）。
  const removed = await prisma.placeholderRegistry.deleteMany({ where: { key: { in: ['couple_names', 'wedding_date'] } } });
  if (removed.count) console.log(`🗑 已移除旧版残留字段 (${removed.count} 行): couple_names / wedding_date`);

  for (const f of AUTHORITATIVE_PLACEHOLDERS) {
    await prisma.placeholderRegistry.upsert({
      where: { key: f.key },
      update: {
        label: f.label,
        type: f.type,
        scope: f.scope,
        requiredDef: f.required,
        status: 'visible',
        legacy: true,
        source: 'SYSTEM',
      },
      create: {
        key: f.key,
        type: f.type,
        label: f.label,
        hint: '',
        defaultValue: '',
        scope: f.scope,
        requiredDef: f.required,
        status: 'visible',
        legacy: true,
        source: 'SYSTEM',
      },
    });
  }
  console.log(`✅ 占位符注册表已按附录 A 固化 ${AUTHORITATIVE_PLACEHOLDERS.length} 个系统默认字段（记录行 12 + 常量行 9）`);
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
