#!/usr/bin/env node
/**
 * 提现 → 流转中心镜像（WITHDRAWAL_REVIEW, mirrorOnly）端到端验证（Phase 4）
 * ─────────────────────────────────────────────────────────────
 * 直接驱动真实服务栈（Nest ApplicationContext 引导 FlowMirrorModule），
 * 走与线上一致的投影路径：WithdrawalFlowMirrorService.mirror()（同事务）
 *   → FlowPipelineService.createTicket()/update + FlowTransition.create
 *
 * 验证点：
 *   ① 首次投影建出 WITHDRAWAL_REVIEW 镜像单并回写 flow_ticket_id，状态 PENDING；
 *   ② 初审通过 (pending,AGENT_PENDING)→(pending,AGENT_PASSED) 推进到 IN_REVIEW；
 *   ③ 终审放行 (status=paid) 推进到 APPROVED；
 *   ④ 🔴 资金零触碰：整条镜像链路执行前后 ProviderWallet.balance/frozen/withdrawn 逐分不变；
 *   ⑤ 🔴 漏投影修复：初审驳回后再终审退回（组合 pending:AGENT_REJECTED → failed:AGENT_REJECTED，
 *      flow 目标态同为 REJECTED）仍必须追加一条留痕（snapshot.domainStatus=failed:AGENT_REJECTED）；
 *   ⑥ AGENT 自有提现（reviewStage 直接 AGENT_PASSED）首次投影即 IN_REVIEW（U4 单级）。
 *
 * 防泄漏：夹具全程 try/finally 幂等清理；SIGINT/SIGTERM 亦清理。
 *
 * 用法：node scripts/_withdrawal_flow_mirror_e2e.mjs
 */
import { createRequire } from 'module';
import { randomBytes } from 'crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
// 以 apps/server 为 require 基，确保 @nestjs/core 等依赖可被解析
const require = createRequire(path.resolve(ROOT, 'apps/server/package.json'));
const BASE = path.resolve(ROOT, 'apps/server/dist');
const { NestFactory } = require('@nestjs/core');
const { FlowMirrorModule } = require(path.resolve(BASE, 'mirror/flow-mirror.module.js'));
const { PrismaService } = require(path.resolve(BASE, 'prisma/prisma.service.js'));
const { WithdrawalFlowMirrorService } = require(
  path.resolve(BASE, 'wallet/withdrawal-flow-mirror.service.js'),
);
const { FLOW_DEFINITIONS } = require('@h5design/flow-core');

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
let mirror;
const fixture = { userIds: [], walletIds: [], withdrawalIds: [], ticketIds: [] };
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
    if (fixture.withdrawalIds.length) {
      await prisma.withdrawal
        .deleteMany({ where: { id: { in: fixture.withdrawalIds } } })
        .catch(() => undefined);
    }
    if (fixture.walletIds.length) {
      await prisma.providerWallet
        .deleteMany({ where: { id: { in: fixture.walletIds } } })
        .catch(() => undefined);
      await prisma.agentWallet
        .deleteMany({ where: { id: { in: fixture.walletIds } } })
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

function snapshotOf(w, regionPath, initiatorRole) {
  return {
    id: w.id,
    ownerType: w.ownerType,
    providerId: w.providerId,
    agentId: w.agentId,
    amount: w.amount,
    status: w.status,
    reviewStage: w.reviewStage,
    regionPath,
    initiatorId: w.ownerType === 'AGENT' ? w.agentId : w.providerId,
    initiatorRole,
    // 刻意不传 titleHint：让镜像服务走自身的中文兜底（composeWithdrawalTodoTitle），
    // 顺带验证「titleKey 模板 + 中文 title 兜底」两条线同时成立。
  };
}

async function project(w, regionPath, initiatorRole) {
  await prisma.$transaction(async (tx) => {
    await mirror.mirror(tx, snapshotOf(w, regionPath, initiatorRole), OPERATOR);
  });
}

async function ticketOf(withdrawalId) {
  const row = await prisma.withdrawal.findUnique({
    where: { id: withdrawalId },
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
  console.log('提现镜像实时链路验证');
  ctx = await NestFactory.createApplicationContext(FlowMirrorModule, { logger: false });
  prisma = ctx.get(PrismaService);
  mirror = ctx.get(WithdrawalFlowMirrorService);

  ok(FLOW_DEFINITIONS.WITHDRAWAL_REVIEW?.mirrorOnly === true, 'WITHDRAWAL_REVIEW 定义 mirrorOnly=true');

  // 夹具：服务商 + 钱包 + 提现单
  const phone = '138' + randomBytes(4).toString('hex').slice(0, 8);
  const provider = await prisma.user.create({
    data: {
      phone,
      nickname: 'wd-mirror-e2e',
      role: 'SERVICE_PROVIDER',
      status: 'ACTIVE',
      providerStatus: 'APPROVED',
      regionPath: '新疆/乌鲁木齐/天山区',
    },
  });
  fixture.userIds.push(provider.id);
  const wallet = await prisma.providerWallet.create({
    data: { providerId: provider.id, balance: 100000, frozen: 0, withdrawn: 0 },
  });
  fixture.walletIds.push(wallet.id);

  const w1 = await prisma.withdrawal.create({
    data: {
      ownerType: 'PROVIDER',
      providerId: provider.id,
      walletId: wallet.id,
      amount: 5000,
      status: 'pending',
      reviewStage: 'AGENT_PENDING',
    },
  });
  fixture.withdrawalIds.push(w1.id);

  // 资金快照（镜像链路前）
  const fundBefore = await prisma.providerWallet.findUnique({ where: { id: wallet.id } });

  // ① 首次投影
  await project(w1, provider.regionPath, 'SERVICE_PROVIDER');
  const t1 = await ticketOf(w1.id);
  ok(!!t1, '首次投影建出镜像工单并回写 flow_ticket_id');
  ok(t1?.kind === 'WITHDRAWAL_REVIEW', '镜像工单 kind=WITHDRAWAL_REVIEW', JSON.stringify(t1));
  ok(t1?.status === 'PENDING', '(pending,AGENT_PENDING) 投影为 PENDING', `status=${t1?.status}`);
  ok(t1?.bizDomain === 'cashout', '镜像工单 bizDomain=cashout');
  // 标题多语言（Phase 6）：骨架走 i18n 模板键，参数只放金额；中文 title 必须同时保留作兜底
  ok(
    t1?.titleKey === 'flow.mirror.title.withdrawalProvider',
    '服务商提现镜像单 titleKey=flow.mirror.title.withdrawalProvider',
    `titleKey=${t1?.titleKey}`,
  );
  ok(
    t1?.titleParams?.amount === '50.00',
    '镜像单 titleParams.amount=50.00（两位小数，不含货币符号）',
    JSON.stringify(t1?.titleParams),
  );
  ok(!!t1?.title && t1.title.includes('50.00'), '中文兜底 title 同时保留（搜索/通知用）', t1?.title);

  // ② 初审通过
  const w1b = await prisma.withdrawal.update({
    where: { id: w1.id },
    data: { reviewStage: 'AGENT_PASSED' },
  });
  await project(w1b, provider.regionPath, 'SERVICE_PROVIDER');
  const t2 = await ticketOf(w1.id);
  ok(t2?.status === 'IN_REVIEW', '(pending,AGENT_PASSED) 投影为 IN_REVIEW', `status=${t2?.status}`);

  // ③ 终审放行
  const w1c = await prisma.withdrawal.update({ where: { id: w1.id }, data: { status: 'paid' } });
  await project(w1c, provider.regionPath, 'SERVICE_PROVIDER');
  const t3 = await ticketOf(w1.id);
  ok(t3?.status === 'APPROVED', '(paid) 投影为 APPROVED', `status=${t3?.status}`);

  // ④ 资金零触碰断言
  const fundAfter = await prisma.providerWallet.findUnique({ where: { id: wallet.id } });
  ok(
    fundAfter.balance === fundBefore.balance &&
      fundAfter.frozen === fundBefore.frozen &&
      fundAfter.withdrawn === fundBefore.withdrawn,
    '🔴 资金零触碰：镜像链路前后 balance/frozen/withdrawn 逐分不变',
    `before=${JSON.stringify({
      b: fundBefore.balance,
      f: fundBefore.frozen,
      w: fundBefore.withdrawn,
    })} after=${JSON.stringify({ b: fundAfter.balance, f: fundAfter.frozen, w: fundAfter.withdrawn })}`,
  );

  // ⑤ 漏投影修复：初审驳回 → 终审退回（flow 目标态同为 REJECTED）
  const w2 = await prisma.withdrawal.create({
    data: {
      ownerType: 'PROVIDER',
      providerId: provider.id,
      walletId: wallet.id,
      amount: 3000,
      status: 'pending',
      reviewStage: 'AGENT_PENDING',
    },
  });
  fixture.withdrawalIds.push(w2.id);
  await project(w2, provider.regionPath, 'SERVICE_PROVIDER');
  const w2b = await prisma.withdrawal.update({
    where: { id: w2.id },
    data: { reviewStage: 'AGENT_REJECTED' },
  });
  await project(w2b, provider.regionPath, 'SERVICE_PROVIDER');
  const tRej = await ticketOf(w2.id);
  ok(tRej?.status === 'REJECTED', '(pending,AGENT_REJECTED) 投影为 REJECTED', `status=${tRej?.status}`);
  const cntBefore = await prisma.flowTransition.count({ where: { ticketId: tRej.id } });

  const w2c = await prisma.withdrawal.update({ where: { id: w2.id }, data: { status: 'failed' } });
  await project(w2c, provider.regionPath, 'SERVICE_PROVIDER');
  const cntAfter = await prisma.flowTransition.count({ where: { ticketId: tRej.id } });
  ok(
    cntAfter === cntBefore + 1,
    '🔴 漏投影修复：failed:AGENT_REJECTED 虽 flow 目标态仍 REJECTED，仍追加留痕',
    `before=${cntBefore} after=${cntAfter}`,
  );
  const lastTr = await prisma.flowTransition.findFirst({
    where: { ticketId: tRej.id },
    orderBy: { seq: 'desc' },
    select: { snapshot: true, toStatus: true },
  });
  ok(
    lastTr?.snapshot?.domainStatus === 'failed:AGENT_REJECTED',
    '终审退回留痕 snapshot.domainStatus=failed:AGENT_REJECTED',
    JSON.stringify(lastTr?.snapshot),
  );

  // ⑥ AGENT 自有提现（U4 单级，reviewStage 直接 AGENT_PASSED → IN_REVIEW）
  const agentPhone = '137' + randomBytes(4).toString('hex').slice(0, 8);
  const agent = await prisma.user.create({
    data: {
      phone: agentPhone,
      nickname: 'wd-agent-e2e',
      role: 'AGENT',
      status: 'ACTIVE',
      regionPath: '新疆/乌鲁木齐',
    },
  });
  fixture.userIds.push(agent.id);
  const aw = await prisma.agentWallet.create({ data: { agentId: agent.id, balance: 100000, frozen: 5000 } });
  fixture.walletIds.push(aw.id);
  const w3 = await prisma.withdrawal.create({
    data: {
      ownerType: 'AGENT',
      agentId: agent.id,
      walletId: aw.id,
      amount: 5000,
      status: 'pending',
      reviewStage: 'AGENT_PASSED',
    },
  });
  fixture.withdrawalIds.push(w3.id);
  await project(w3, agent.regionPath, 'AGENT');
  const tA = await ticketOf(w3.id);
  ok(tA?.status === 'IN_REVIEW', 'AGENT 自有提现首次投影即 IN_REVIEW（U4 单级）', `status=${tA?.status}`);
  // 身份称谓必须是独立 key，不能靠 {{owner}} 参数插中文（参数不随语言变化）
  ok(
    tA?.titleKey === 'flow.mirror.title.withdrawalAgent',
    '代理商提现镜像单 titleKey=flow.mirror.title.withdrawalAgent',
    `titleKey=${tA?.titleKey}`,
  );
  const awAfter = await prisma.agentWallet.findUnique({ where: { id: aw.id } });
  ok(
    awAfter.balance === 100000 && awAfter.frozen === 5000,
    '🔴 AgentWallet 亦零触碰（balance/frozen 不变）',
    JSON.stringify(awAfter),
  );

  console.log(`\n提现镜像结果：通过 ${pass}，失败 ${fail}`);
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
    console.error('提现镜像 E2E 执行异常：', e);
    await cleanup();
    if (ctx) await ctx.close().catch(() => undefined);
    process.exit(1);
  });
