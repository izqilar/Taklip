#!/usr/bin/env node
/**
 * S18 —— 流转中心镜像「实时链路」端到端验证（Phase 2）
 * ─────────────────────────────────────────────────────────────
 * 直接驱动真实服务栈（Nest ApplicationContext 引导 QualificationModule），
 * 走与线上完全一致的路径：
 *   QualificationPipelineService.transition() → 内部调用 QualificationFlowMirrorService.mirror()
 *   → FlowPipelineService.createTicket()/update + FlowTransition.create（同事务）
 *
 * 验证点：
 *   ① 首次流转自动建出 ROLE_UPGRADE 镜像工单并回写 flow_ticket_id；
 *   ② 第二次流转把镜像工单从 PENDING 推进到 IN_REVIEW，并追加一条留痕；
 *   ③ 镜像失败隔离：领域事务不因镜像异常而回滚（本脚本不模拟失败，仅验证成功路径）。
 *
 * 防泄漏：夹具（测试用户 + 申请 + 镜像工单）全程 try/finally 幂等清理。
 *
 * 用法：node scripts/_flow_mirror_e2e.mjs
 */
import { createRequire } from 'module';
import { randomBytes } from 'crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
// 以 apps/server 为 require 基，确保 @nestjs/core 等依赖可被解析
const require = createRequire(path.resolve(ROOT, 'apps/server/package.json'));
const BASE = path.resolve(ROOT, 'apps/server/dist');
const { NestFactory } = require('@nestjs/core');
const { QualificationModule } = require(path.resolve(BASE, 'qualification/qualification.module.js'));

const DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';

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
const fixture = { userId: null, appId: null, ticketId: null };
let cleaned = false;

async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try {
    if (fixture.ticketId) {
      await prisma.flowTransition.deleteMany({ where: { ticketId: fixture.ticketId } }).catch(() => undefined);
      await prisma.flowTicket.deleteMany({ where: { id: fixture.ticketId } }).catch(() => undefined);
    }
    if (fixture.appId) {
      await prisma.qualificationTransition.deleteMany({ where: { applicationId: fixture.appId } }).catch(() => undefined);
      await prisma.qualificationApplication.delete({ where: { id: fixture.appId } }).catch(() => undefined);
    }
    if (fixture.userId) {
      await prisma.user.delete({ where: { id: fixture.userId } }).catch(() => undefined);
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

async function main() {
  console.log('S18 流转中心镜像实时链路验证');
  ctx = await NestFactory.createApplicationContext(QualificationModule, { logger: false });
  prisma = ctx.get(require(path.resolve(BASE, 'prisma/prisma.service.js')).PrismaService);

  // 夹具：独立测试用户（手机号用随机后缀避免唯一冲突）
  const phone = '139' + randomBytes(4).toString('hex').slice(0, 8);
  const user = await prisma.user.create({
    data: {
      phone,
      nickname: 'mirror-e2e',
      role: 'USER',
      status: 'ACTIVE',
      providerStatus: 'PENDING',
    },
  });
  fixture.userId = user.id;

  // 夹具：一条服务商资格申请（首审待审）
  const app = await prisma.qualificationApplication.create({
    data: {
      userId: user.id,
      kind: 'provider',
      status: 'FIRST_PENDING',
      reason: 'S18 镜像链路测试',
      serviceScopes: ['design'],
      regionPath: '新疆/乌鲁木齐/天山区',
      regionLabel: '新疆乌鲁木齐天山区',
      stageEnteredAt: new Date(),
    },
  });
  fixture.appId = app.id;

  const pipeline = ctx.get(
    require(path.resolve(BASE, 'qualification/qualification-pipeline.service.js'))
      .QualificationPipelineService,
  );

  // —— ① 首次流转：首审通过（FIRST_PENDING → FIRST_PASSED），镜像应自动建单 ——
  const actor = { id: '000000000000000000000000', role: 'ADMIN', name: 'S18-admin' };
  const r1 = await pipeline.transition({
    applicationId: app.id,
    action: 'FIRST_REVIEW_PASS',
    actor,
    reason: 'S18 首审通过',
    toStatus: 'FIRST_PASSED',
    expectStatus: ['FIRST_PENDING'],
  });
  ok(r1 && r1.toStatus === 'FIRST_PASSED', '领域流转成功 FIRST_PENDING→FIRST_PASSED', `outcome=${JSON.stringify(r1)}`);

  const after1 = await prisma.qualificationApplication.findUnique({
    where: { id: app.id },
    select: { status: true, flowTicketId: true },
  });
  ok(!!after1.flowTicketId, '首次流转回写 flow_ticket_id');
  fixture.ticketId = after1.flowTicketId;

  const t1 = await prisma.flowTicket.findUnique({
    where: { id: after1.flowTicketId },
    select: { kind: true, status: true, bizDomain: true, bizId: true, code: true },
  });
  ok(t1 && t1.kind === 'ROLE_UPGRADE', '镜像工单 kind=ROLE_UPGRADE', JSON.stringify(t1));
  ok(t1 && t1.bizId === app.id, '镜像工单 bizId 关联申请');
  ok(t1 && t1.status === 'IN_REVIEW', 'FIRST_PASSED 镜像为 IN_REVIEW', `status=${t1?.status}`);
  const tr1 = await prisma.flowTransition.count({ where: { ticketId: after1.flowTicketId } });
  ok(tr1 >= 1, '镜像工单至少一条留痕', `count=${tr1}`);

  // —— ② 推进到终审待审（FIRST_PASSED → FINAL_PENDING），镜像维持 IN_REVIEW（同口径不重复留痕）——
  const r2 = await pipeline.transition({
    applicationId: app.id,
    action: 'FIRST_REVIEW_PASS',
    actor,
    reason: 'S18 转终审待审',
    toStatus: 'FINAL_PENDING',
    expectStatus: ['FIRST_PASSED'],
  });
  ok(r2 && r2.toStatus === 'FINAL_PENDING', '领域流转成功 FIRST_PASSED→FINAL_PENDING', JSON.stringify(r2));
  const tMid = await prisma.flowTicket.findUnique({
    where: { id: after1.flowTicketId },
    select: { status: true },
  });
  ok(tMid && tMid.status === 'IN_REVIEW', 'FINAL_PENDING 镜像仍为 IN_REVIEW（宽口径）', `status=${tMid?.status}`);

  // —— ③ 终审通过（FINAL_PENDING → APPROVED），镜像应推进到 APPROVED 并追加留痕 ——
  const r3 = await pipeline.transition({
    applicationId: app.id,
    action: 'FINAL_REVIEW_PASS',
    actor,
    reason: 'S18 终审通过',
    toStatus: 'APPROVED',
    expectStatus: ['FINAL_PENDING'],
  });
  ok(r3 && r3.toStatus === 'APPROVED', '领域流转成功 → APPROVED', JSON.stringify(r3));

  const t2 = await prisma.flowTicket.findUnique({
    where: { id: after1.flowTicketId },
    select: { status: true },
  });
  ok(t2 && t2.status === 'APPROVED', '镜像工单推进到 APPROVED', `status=${t2?.status}`);
  const tr2 = await prisma.flowTransition.count({ where: { ticketId: after1.flowTicketId } });
  ok(tr2 >= 2, '镜像工单追加第二条留痕（IN_REVIEW→APPROVED）', `count=${tr2}`);

  console.log(`\nS18 结果：通过 ${pass}，失败 ${fail}`);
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
    console.error('S18 执行异常：', e);
    await cleanup();
    if (ctx) await ctx.close().catch(() => undefined);
    process.exit(1);
  });
