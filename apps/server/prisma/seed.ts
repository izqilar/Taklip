import { PrismaClient } from './prisma-client';
import * as bcrypt from 'bcrypt';
import { seedGuestTemplates } from './seed-guest-templates';

const prisma = new PrismaClient();

async function main() {
  // 开发阶段固定用户，便于联调（后续接入 JWT 鉴权后移除）
  await prisma.user.upsert({
    where: { id: 'dev_user_001' },
    update: {},
    create: {
      id: 'dev_user_001',
      nickname: '开发者',
    },
  });

  // 三角色联调用账号：服务商 / 管理员（带手机号 + 密码，可登录）
  const devPassword = await bcrypt.hash('dev123456', 10);
  await prisma.user.upsert({
    where: { id: 'dev_provider_001' },
    update: { role: 'SERVICE_PROVIDER', phone: '13800000001', password: devPassword, nickname: '开发服务商', serviceRoles: ['DESIGN'], providerStatus: 'APPROVED' },
    create: {
      id: 'dev_provider_001',
      nickname: '开发服务商',
      phone: '13800000001',
      password: devPassword,
      role: 'SERVICE_PROVIDER',
      serviceRoles: ['DESIGN'],
      providerStatus: 'APPROVED',
      locale: 'zh-CN',
    },
  });
  // 服务商钱包（收益账户）
  await prisma.providerWallet.upsert({
    where: { providerId: 'dev_provider_001' },
    update: {},
    create: { providerId: 'dev_provider_001' },
  });
  await prisma.user.upsert({
    where: { id: 'dev_admin_001' },
    update: { role: 'ADMIN', phone: '13800000002', password: devPassword, nickname: '开发管理员' },
    create: {
      id: 'dev_admin_001',
      nickname: '开发管理员',
      phone: '13800000002',
      password: devPassword,
      role: 'ADMIN',
      locale: 'zh-CN',
    },
  });

  // 普通用户联调账号（登录页演示账号：用户 13800000004 / dev123456）
  const district = await prisma.region.findFirst({ where: { code: '650102' }, select: { id: true, regionPath: true } });
  await prisma.user.upsert({
    where: { id: 'dev_user_004' },
    update: {
      role: 'USER',
      phone: '13800000004',
      password: devPassword,
      nickname: '阿依古丽',
      realName: '阿依古丽·买买提',
      ...(district ? { regionId: district.id, regionPath: district.regionPath } : {}),
    },
    create: {
      id: 'dev_user_004',
      nickname: '阿依古丽',
      realName: '阿依古丽·买买提',
      phone: '13800000004',
      password: devPassword,
      role: 'USER',
      locale: 'zh-CN',
      ...(district ? { regionId: district.id, regionPath: district.regionPath } : {}),
    },
  });

  // ── 占位符注册表种子（字段架构重构 · 附录 A 权威字段全量表）──
  // 唯一权威来源：docs/字段架构重构-标准化落地开发规范.md §附录 A（2026-10-20 已把运营端补录的
  // activity_photo / relationship 一并固化，全库 23 条均为系统默认）。
  // 两类（A1 record 名单字段型 / A2 batch 活动常量型）；ext_* 为自定义字段通配前缀，不登记为具体行。
  // 全部固化为系统默认（legacy=true, source=SYSTEM，不可删）。
  // 旧合并字段 couple_names（由 groom_bride 改名）已被 附录 A 的 groom_name/bride_name 取代，移出系统默认集。
  // 序号（sortOrder）：仅在新库 create 时按下列顺序授予 1..N；已存在的记录**不覆盖**运营端调整过的序号。
  const AUTHORITATIVE_PLACEHOLDERS: {
    key: string;
    label: string;
    scope: 'record' | 'batch';
    type: string;
    required: boolean;
  }[] = [
    // —— A1 record 型（记录行字段，GuestRecord.data 映射键）——
    { key: 'guest_name', label: '姓名', scope: 'record', type: 'text', required: true },
    { key: 'guest_title', label: '称谓', scope: 'record', type: 'text', required: false },
    { key: 'gender', label: '性别', scope: 'record', type: 'text', required: false },
    // 2026-10-20 语义清晰化：unit → work_unit；address 仅展示名改「家庭住址」，key 不变
    { key: 'work_unit', label: '工作单位', scope: 'record', type: 'text', required: false },
    { key: 'table_no', label: '桌号', scope: 'record', type: 'text', required: false },
    { key: 'phone', label: '手机号', scope: 'record', type: 'text', required: false },
    { key: 'address', label: '家庭住址', scope: 'record', type: 'address', required: false },
    { key: 'remark', label: '备注', scope: 'record', type: 'text', required: false },
    { key: 'husband_name', label: '丈夫姓名', scope: 'record', type: 'text', required: false },
    { key: 'wife_name', label: '夫人姓名', scope: 'record', type: 'text', required: false },
    { key: 'wechat', label: '微信号', scope: 'record', type: 'text', required: false },
    { key: 'qq', label: 'QQ号', scope: 'record', type: 'text', required: false },
    // —— A2 batch 型（常量行字段，活动级常量，生成期合并进 record.data）——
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

  // 旧合并字段 couple_names（groom_bride 改名而来）已被 附录 A 的 groom_name/bride_name 取代。
  // wedding_date 为旧版设计残留（附录 A 不含，未被任何代码引用），一并移除以完成"完整替换"。
  await prisma.placeholderRegistry.deleteMany({ where: { key: { in: ['couple_names', 'wedding_date'] } } });

  for (const [idx, f] of AUTHORITATIVE_PLACEHOLDERS.entries()) {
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
        // 注意：不覆盖 sortOrder —— 序号是运营端可维护的展示序，重跑 seed 不应打乱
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
  }

  // 系统默认诚邀名单模板（婚礼 / 通用），幂等 upsert by id（ownerType=SYSTEM, isSystem=true）
  await seedGuestTemplates(prisma);

  console.log('✅ Seed 完成：dev_user_001 / dev_provider_001 / dev_admin_001 / dev_user_004 已就绪；占位符注册表已按附录 A 固化 23 个系统默认字段（记录行 12 + 常量行 11，含 activity_photo / relationship；unit 已更名为 work_unit，couple_names 已移除）；系统默认模板已播种');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
