/* eslint-disable */
// 一次性脚本：把系统默认占位符登记进注册表（v2 占位符管理 §8）。
// 真值源：apps/server/prisma/seed.ts 的 AUTHORITATIVE_PLACEHOLDERS（此处按稳定值登记）。
// 2026-10-20：全量固化为 23 条系统默认（记录行 12 + 常量行 11，含 activity_photo / relationship）；
//             unit 已更名为 work_unit，address 展示名改「家庭住址」。
// 运行：node scripts/seed_placeholders.cjs（需 DATABASE_URL 环境变量）。
const path = require('path');
const { PrismaClient } = require(path.resolve(
  __dirname,
  '../apps/server/prisma/prisma-client',
));

const prisma = new PrismaClient();

// 顺序即新库初始序号（1..N）；已存在的记录不覆盖运营端调整过的 sortOrder
const placeholders = [
  // —— A1 record 型（记录行字段，GuestRecord.data 映射键）——
  { key: 'guest_name', label: '姓名', scope: 'record', type: 'text', required: true },
  { key: 'guest_title', label: '称谓', scope: 'record', type: 'text', required: false },
  { key: 'gender', label: '性别', scope: 'record', type: 'text', required: false },
  { key: 'work_unit', label: '工作单位', scope: 'record', type: 'text', required: false },
  { key: 'table_no', label: '桌号', scope: 'record', type: 'text', required: false },
  { key: 'phone', label: '手机号', scope: 'record', type: 'text', required: false },
  { key: 'address', label: '家庭住址', scope: 'record', type: 'address', required: false },
  { key: 'remark', label: '备注', scope: 'record', type: 'text', required: false },
  { key: 'husband_name', label: '丈夫姓名', scope: 'record', type: 'text', required: false },
  { key: 'wife_name', label: '夫人姓名', scope: 'record', type: 'text', required: false },
  { key: 'wechat', label: '微信号', scope: 'record', type: 'text', required: false },
  { key: 'qq', label: 'QQ号', scope: 'record', type: 'text', required: false },
  // —— A2 batch 型（常量行字段，活动级常量）——
  { key: 'bride_name', label: '新娘姓名', scope: 'batch', type: 'text', required: false },
  { key: 'groom_name', label: '新郎姓名', scope: 'batch', type: 'text', required: false },
  { key: 'activity_title', label: '活动标题', scope: 'batch', type: 'text', required: false },
  { key: 'venue_name', label: '场地名称', scope: 'batch', type: 'text', required: false },
  { key: 'venue_address', label: '场地详址', scope: 'batch', type: 'address', required: false },
  { key: 'activity_date', label: '活动日期', scope: 'batch', type: 'datetime', required: false },
  { key: 'banquet_at', label: '宴席时间', scope: 'batch', type: 'datetime', required: false },
  { key: 'ceremony_at', label: '仪式时间', scope: 'batch', type: 'datetime', required: false },
  { key: 'host_name', label: '主办方署名', scope: 'batch', type: 'text', required: false },
  { key: 'activity_photo', label: '活动图片', scope: 'batch', type: 'image', required: false },
  { key: 'relationship', label: '关系', scope: 'batch', type: 'text', required: false },
];

(async () => {
  for (const [idx, f] of placeholders.entries()) {
    await prisma.placeholderRegistry.upsert({
      where: { key: f.key },
      update: {
        label: f.label,
        type: f.type,
        scope: f.scope,
        requiredDef: f.required,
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
        sortOrder: idx + 1,
      },
    });
    console.log('upserted system-default placeholder:', f.key);
  }
  console.log('✅ 占位符注册表系统默认字段登记完成（共 ' + placeholders.length + ' 条）');
  await prisma.$disconnect();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
