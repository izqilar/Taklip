#!/usr/bin/env node
/**
 * 招商 → 流转中心镜像（BUSINESS_DEVELOPMENT, mirrorOnly）端到端验证（Phase 4）
 * ─────────────────────────────────────────────────────────────
 * 直接驱动真实服务栈（Nest ApplicationContext 引导 FlowMirrorModule），
 * 走与线上一致的投影路径：RecruitLeadFlowMirrorService.mirror()（同事务）。
 *
 * 验证点：
 *   ① NEW 首次投影建出 BUSINESS_DEVELOPMENT 镜像单，状态 DRAFT；
 *   ② CONTACTED → PENDING；WON → APPROVED；
 *   ③ 回退 WON→LOST 时忠实投影为 APPROVED→REJECTED，并追加留痕；
 *   ④ kind / bizDomain / bizId 关联正确；flow_ticket_id 回写。
 *
 * 防泄漏：夹具全程 try/finally 幂等清理；SIGINT/SIGTERM 亦清理。
 *
 * 用法：node scripts/_recruit_flow_mirror_e2e.mjs
 */
import { createRequire } from 'module';
import { randomBytes } from 'crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(path.resolve(ROOT, 'apps/server/package.json'));
const BASE = path.resolve(ROOT, 'apps/server/dist');
const { NestFactory } = require('@nestjs/core');
const { FlowMirrorModule } = require(path.resolve(BASE, 'mirror/flow-mirror.module.js'));
const { PrismaService } = require(path.resolve(BASE, 'prisma/prisma.service.js'));
const { RecruitLeadFlowMirrorService } = require(
  path.resolve(BASE, 'console/recruit-flow-mirror.service.js'),
);
const { FLOW_DEFINITIONS } = require('@h5design/flow-core');

let pass = 0;
let fail = 0;
const failures = [];
function ok(cond, label, extra) {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${label}`);
  } else {
    fail += 1;
    failures.push(label + (extra ? ` — ${extra}` : ''));
    console.log(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`);
  }
}

let ctx;
let prisma;
let mirror;
const fixture = { userIds: [], leadIds: [], ticketIds: [] };
let cleaned = false;

async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try {
    if (fixture.ticketIds.length) {
      await prisma.flowParticipant
        .deleteMany({ where: { ticketId: { in: fixture.ticketIds } } })
        .catch(() => undefined);
      await prisma.flowTransition
        .deleteMany({ where: { ticketId: { in: fixture.ticketIds } } })
        .catch(() => undefined);
      await prisma.flowTicket
        .deleteMany({ where: { id: { in: fixture.ticketIds } } })
        .catch(() => undefined);
    }
    if (fixture.leadIds.length) {
      await prisma.recruitLead
        .deleteMany({ where: { id: { in: fixture.leadIds } } })
        .catch(() => undefined);
    }
    if (fixture.userIds.length) {
      await prisma.user.deleteMany({ where: { id: { in: fixture.userIds } } }).catch(() => undefined);
    }
    console.log('\n[cleanup] 夹具已清理');
  } catch (e) {
    console.error('[cleanup] 清理失败：', e?.message);
  }
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    await cleanup();
    if (ctx) await ctx.close().catch(() => undefined);
    process.exit(130);
  });
}

const OPERATOR = { id: '000000000000000000000000', role: 'ADMIN', regionPath: null };

function snapshotOf(lead) {
  return {
    id: lead.id,
    ownerAgentId: lead.ownerAgentId,
    stage: lead.stage,
    regionPath: lead.regionPath,
    initiatorRole: 'AGENT',
    // 模拟控制器调用口径：subject = 姓名 + 电话（多语言标题的插值参数，纯业务数据）
    subject: [lead.name, lead.phone].filter(Boolean).join(' ') || lead.id,
    // 刻意不传 titleHint：让镜像服务走自身的中文兜底
  };
}

async function project(lead) {
  await prisma.$transaction(async (tx) => {
    await mirror.mirror(tx, snapshotOf(lead), OPERATOR);
  });
}

async function ticketOf(leadId) {
  const row = await prisma.recruitLead.findUnique({
    where: { id: leadId },
    select: { flowTicketId: true },
  });
  if (!row?.flowTicketId) return null;
  if (!fixture.ticketIds.includes(row.flowTicketId)) fixture.ticketIds.push(row.flowTicketId);
  return prisma.flowTicket.findUnique({
    where: { id: row.flowTicketId },
    select: { id: true, kind: true, status: true, bizDomain: true, bizId: true, title: true, titleKey: true, titleParams: true },
  });
}

async function main() {
  console.log('招商镜像实时链路验证');
  ctx = await NestFactory.createApplicationContext(FlowMirrorModule, { logger: false });
  prisma = ctx.get(PrismaService);
  mirror = ctx.get(RecruitLeadFlowMirrorService);

  ok(
    FLOW_DEFINITIONS.BUSINESS_DEVELOPMENT?.mirrorOnly === true,
    'BUSINESS_DEVELOPMENT 定义 mirrorOnly=true',
  );

  const phone = '136' + randomBytes(4).toString('hex').slice(0, 8);
  const agent = await prisma.user.create({
    data: {
      phone,
      nickname: 'recruit-mirror-e2e',
      role: 'AGENT',
      status: 'ACTIVE',
      regionPath: '新疆/乌鲁木齐/天山区',
    },
  });
  fixture.userIds.push(agent.id);

  const lead = await prisma.recruitLead.create({
    data: {
      name: 'E2E 意向主体',
      phone: '13900001234',
      regionPath: '新疆/乌鲁木齐/天山区',
      regionLabel: '天山区',
      stage: 'NEW',
      ownerAgentId: agent.id,
    },
  });
  fixture.leadIds.push(lead.id);

  // ① NEW → DRAFT
  await project(lead);
  const t1 = await ticketOf(lead.id);
  ok(!!t1, '首次投影建出镜像工单并回写 flow_ticket_id');
  ok(t1?.kind === 'BUSINESS_DEVELOPMENT', '镜像工单 kind=BUSINESS_DEVELOPMENT', JSON.stringify(t1));
  ok(t1?.status === 'DRAFT', 'NEW 投影为 DRAFT', `status=${t1?.status}`);
  ok(t1?.bizDomain === 'recruit_lead', '镜像工单 bizDomain=recruit_lead');
  ok(t1?.bizId === lead.id, '镜像工单 bizId 关联 lead');
  // 标题多语言（Phase 6）：骨架走 i18n 模板键，参数只放主体展示串
  ok(
    t1?.titleKey === 'flow.mirror.title.recruit',
    '招商镜像单 titleKey=flow.mirror.title.recruit',
    `titleKey=${t1?.titleKey}`,
  );
  ok(
    !!t1?.titleParams?.who && t1.titleParams.who !== lead.id,
    '镜像单 titleParams.who 为姓名+电话（非 id 兜底）',
    JSON.stringify(t1?.titleParams),
  );
  ok(!!t1?.title && t1.title.startsWith('招商意向'), '中文兜底 title 同时保留（搜索/通知用）', t1?.title);

  // ② CONTACTED → PENDING
  const l2 = await prisma.recruitLead.update({ where: { id: lead.id }, data: { stage: 'CONTACTED' } });
  await project(l2);
  ok((await ticketOf(lead.id))?.status === 'PENDING', 'CONTACTED 投影为 PENDING');

  // ③ WON → APPROVED
  const l3 = await prisma.recruitLead.update({ where: { id: lead.id }, data: { stage: 'WON' } });
  await project(l3);
  ok((await ticketOf(lead.id))?.status === 'APPROVED', 'WON 投影为 APPROVED');

  // ④ 回退 WON→LOST（APPROVED→REJECTED）
  const before = await prisma.flowTransition.count({ where: { ticketId: t1.id } });
  const l4 = await prisma.recruitLead.update({ where: { id: lead.id }, data: { stage: 'LOST' } });
  await project(l4);
  const tEnd = await ticketOf(lead.id);
  ok(tEnd?.status === 'REJECTED', 'LOST 投影为 REJECTED（回退忠实投影）', `status=${tEnd?.status}`);
  const after = await prisma.flowTransition.count({ where: { ticketId: t1.id } });
  ok(after === before + 1, '回退追加一条留痕', `before=${before} after=${after}`);
  const last = await prisma.flowTransition.findFirst({
    where: { ticketId: t1.id },
    orderBy: { seq: 'desc' },
    select: { fromStatus: true, toStatus: true, snapshot: true },
  });
  ok(
    last?.fromStatus === 'APPROVED' && last?.toStatus === 'REJECTED',
    '回退留痕 APPROVED→REJECTED',
    JSON.stringify(last),
  );

  console.log(`\n招商镜像结果：通过 ${pass}，失败 ${fail}`);
  if (failures.length) {
    console.log('失败项：');
    failures.forEach((f) => console.log('  - ' + f));
  }
}

main()
  .then(async () => {
    await cleanup();
    if (ctx) await ctx.close().catch(() => undefined);
    process.exit(fail === 0 ? 0 : 1);
  })
  .catch(async (e) => {
    console.error('招商镜像 E2E 执行异常：', e);
    await cleanup();
    if (ctx) await ctx.close().catch(() => undefined);
    process.exit(1);
  });
