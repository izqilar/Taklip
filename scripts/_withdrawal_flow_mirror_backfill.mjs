#!/usr/bin/env node
/**
 * 提现镜像补扫（Phase 4 存量最终一致安全网）
 * ─────────────────────────────────────────────────────────────
 * 用途：功能上线前已存在的 Withdrawal 从未走过镜像代码，flow_ticket_id 为空。
 *   本脚本把它们当前的两维状态 (status × reviewStage) **幂等**投影成
 *   WITHDRAWAL_REVIEW 工单（mirrorOnly，资金真相仍在 Withdrawal，绝不改任何资金字段）。
 *
 * 与 WithdrawalFlowMirrorService 保持同一映射语义（两级规则）：
 *   paid → APPROVED；failed → REJECTED（覆盖任意 reviewStage）；
 *   pending + AGENT_PENDING → PENDING；AGENT_PASSED → IN_REVIEW；AGENT_REJECTED → REJECTED。
 *   幂等键以领域组合 `status:reviewStage` 记入 transition.snapshot.domainStatus。
 *
 * 用法：
 *   node scripts/_withdrawal_flow_mirror_backfill.mjs [--dry]
 *   DATABASE_URL=... node scripts/_withdrawal_flow_mirror_backfill.mjs
 *
 * ⚠️ 写库前请确认已停 server（避免 query_engine 争用）；本脚本只读领域 + 写 flow 表。
 */
import { createRequire } from 'module';
import { randomBytes } from 'crypto';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('../apps/server/prisma/prisma-client');

const DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';

const DRY = process.argv.includes('--dry');
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_PREFIX = process.env.FLOW_CODE_PREFIX || 'FL';

function dateTag(d = new Date()) {
  const yy = String(d.getFullYear()).slice(-2);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yy}${mm}${dd}`;
}
function randomSegment(len = 6) {
  const bytes = randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i += 1) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}
function buildFlowCode(d = new Date()) {
  return `${CODE_PREFIX}-${dateTag(d)}-${randomSegment(6)}`;
}
function deriveFlowAction(current, target) {
  if (current === 'DRAFT' && target === 'PENDING') return 'SUBMIT';
  if (target === 'PENDING') return 'REOPEN';
  if (target === 'IN_REVIEW') return 'CLAIM';
  if (target === 'APPROVED') return 'APPROVE';
  if (target === 'REJECTED') return 'REJECT';
  if (target === 'WITHDRAWN') return 'WITHDRAW';
  return 'EDIT';
}
/** 两级映射（与 WithdrawalFlowMirrorService 一致） */
function deriveTarget(status, reviewStage) {
  if (status === 'paid') return 'APPROVED';
  if (status === 'failed') return 'REJECTED';
  if (status === 'pending') {
    if (reviewStage === 'AGENT_REJECTED') return 'REJECTED';
    if (reviewStage === 'AGENT_PASSED') return 'IN_REVIEW';
    return 'PENDING';
  }
  return null;
}

const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });

async function main() {
  console.log(`提现镜像补扫开始 ${DRY ? '(DRY RUN)' : '(WRITE)'}`);
  let cursor = null;
  let scanned = 0;
  let created = 0;
  let relinked = 0;
  let skipped = 0;

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const batch = await prisma.withdrawal.findMany({
      where: { flowTicketId: null },
      take: 200,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: { id: 'asc' },
      select: {
        id: true,
        ownerType: true,
        providerId: true,
        agentId: true,
        amount: true,
        status: true,
        reviewStage: true,
      },
    });
    if (batch.length === 0) break;
    cursor = batch[batch.length - 1].id;

    for (const w of batch) {
      scanned += 1;
      const target = deriveTarget(w.status, w.reviewStage);
      if (!target) {
        skipped += 1;
        continue;
      }
      const uid = w.ownerType === 'AGENT' ? w.agentId : w.providerId;
      if (!uid) {
        skipped += 1;
        continue;
      }
      const initiatorRole = w.ownerType === 'AGENT' ? 'AGENT' : 'SERVICE_PROVIDER';
      const user = await prisma.user.findUnique({
        where: { id: uid },
        select: { regionPath: true },
      });
      const regionPath = user?.regionPath ?? null;
      const domainStatus = `${w.status}:${w.reviewStage}`;
      const title = `提现审核 ${(w.amount / 100).toFixed(2)} 元${
        w.ownerType === 'AGENT' ? '（代理商）' : '（服务商）'
      }`;

      const existing = await prisma.flowTicket.findFirst({
        where: { bizDomain: 'cashout', bizId: w.id, kind: 'WITHDRAWAL_REVIEW' },
        select: { id: true },
      });
      if (existing) {
        if (!DRY) {
          await prisma.withdrawal.update({
            where: { id: w.id },
            data: { flowTicketId: existing.id },
          });
        }
        relinked += 1;
        continue;
      }
      if (DRY) {
        created += 1;
        continue;
      }

      await prisma.$transaction(async (tx) => {
        let ticket = null;
        let code;
        for (let attempt = 0; attempt < 5; attempt += 1) {
          code = buildFlowCode();
          try {
            ticket = await tx.flowTicket.create({
              data: {
                code,
                kind: 'WITHDRAWAL_REVIEW',
                status: target,
                title,
                summary: 'kind=cashout',
                initiatorId: uid,
                initiatorRole,
                regionPath,
                bizDomain: 'cashout',
                bizId: w.id,
              },
            });
            break;
          } catch (e) {
            if (String(e?.code) !== 'P2002') throw e;
          }
        }
        if (!ticket) throw new Error(`单号生成 5 次仍撞唯一索引 wd=${w.id}`);
        await tx.flowParticipant.create({
          data: { ticketId: ticket.id, userId: uid, role: initiatorRole, seat: 'INITIATOR' },
        });
        await tx.flowTransition.create({
          data: {
            ticketId: ticket.id,
            seq: 1,
            fromStatus: 'DRAFT',
            toStatus: target,
            action: deriveFlowAction('DRAFT', target),
            actorId: uid,
            actorRole: initiatorRole,
            actorRegionPath: regionPath,
            snapshot: { domainStatus, domainFundStatus: w.status, domainReviewStage: w.reviewStage },
            idempotencyKey: `mirror:backfill:${w.id}:${domainStatus}`,
          },
        });
        await tx.withdrawal.update({ where: { id: w.id }, data: { flowTicketId: ticket.id } });
      });
      created += 1;
    }
  }
  console.log(
    `[WITHDRAWAL_REVIEW] scanned=${scanned} created=${created} relinked=${relinked} skipped=${skipped}`,
  );
  console.log('提现镜像补扫完成');
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error('backfill 失败:', e);
    await prisma.$disconnect();
    process.exit(1);
  });
