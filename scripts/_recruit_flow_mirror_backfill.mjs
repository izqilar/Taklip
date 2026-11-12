#!/usr/bin/env node
/**
 * 招商镜像补扫（Phase 4 存量最终一致安全网）
 * ─────────────────────────────────────────────────────────────
 * 用途：功能上线前已存在的 RecruitLead 从未走过镜像代码，flow_ticket_id 为空。
 *   本脚本把它们当前 stage **幂等**投影成 BUSINESS_DEVELOPMENT 工单
 *   （mirrorOnly，领域 stage 仍为唯一真相）。
 *
 * 映射（与 RecruitLeadFlowMirrorService 一致）：
 *   NEW → DRAFT；CONTACTED → PENDING；WON → APPROVED；LOST → REJECTED。
 *
 * 用法：
 *   node scripts/_recruit_flow_mirror_backfill.mjs [--dry]
 *   DATABASE_URL=... node scripts/_recruit_flow_mirror_backfill.mjs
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

const STATUS_MAP = {
  NEW: 'DRAFT',
  CONTACTED: 'PENDING',
  WON: 'APPROVED',
  LOST: 'REJECTED',
};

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

const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });

async function main() {
  console.log(`招商镜像补扫开始 ${DRY ? '(DRY RUN)' : '(WRITE)'}`);
  let cursor = null;
  let scanned = 0;
  let created = 0;
  let relinked = 0;
  let skipped = 0;

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const batch = await prisma.recruitLead.findMany({
      where: { flowTicketId: null, ownerAgentId: { not: null } },
      take: 200,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: { id: 'asc' },
      select: {
        id: true,
        name: true,
        phone: true,
        regionPath: true,
        stage: true,
        ownerAgentId: true,
      },
    });
    if (batch.length === 0) break;
    cursor = batch[batch.length - 1].id;

    for (const lead of batch) {
      scanned += 1;
      const target = STATUS_MAP[lead.stage];
      if (!target || !lead.ownerAgentId) {
        skipped += 1;
        continue;
      }
      const title = `招商意向 ${lead.name} ${lead.phone}`;

      const existing = await prisma.flowTicket.findFirst({
        where: { bizDomain: 'recruit_lead', bizId: lead.id, kind: 'BUSINESS_DEVELOPMENT' },
        select: { id: true },
      });
      if (existing) {
        if (!DRY) {
          await prisma.recruitLead.update({
            where: { id: lead.id },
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
                kind: 'BUSINESS_DEVELOPMENT',
                status: target,
                title,
                summary: `stage=${lead.stage}`,
                initiatorId: lead.ownerAgentId,
                initiatorRole: 'AGENT',
                regionPath: lead.regionPath ?? null,
                bizDomain: 'recruit_lead',
                bizId: lead.id,
              },
            });
            break;
          } catch (e) {
            if (String(e?.code) !== 'P2002') throw e;
          }
        }
        if (!ticket) throw new Error(`单号生成 5 次仍撞唯一索引 lead=${lead.id}`);
        await tx.flowParticipant.create({
          data: {
            ticketId: ticket.id,
            userId: lead.ownerAgentId,
            role: 'AGENT',
            seat: 'INITIATOR',
          },
        });
        await tx.flowTransition.create({
          data: {
            ticketId: ticket.id,
            seq: 1,
            fromStatus: 'DRAFT',
            toStatus: target,
            action: deriveFlowAction('DRAFT', target),
            actorId: lead.ownerAgentId,
            actorRole: 'AGENT',
            actorRegionPath: lead.regionPath ?? null,
            snapshot: { domainStatus: lead.stage, domainStage: lead.stage },
            idempotencyKey: `mirror:backfill:${lead.id}:${lead.stage}`,
          },
        });
        await tx.recruitLead.update({ where: { id: lead.id }, data: { flowTicketId: ticket.id } });
      });
      created += 1;
    }
  }
  console.log(
    `[BUSINESS_DEVELOPMENT] scanned=${scanned} created=${created} relinked=${relinked} skipped=${skipped}`,
  );
  console.log('招商镜像补扫完成');
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error('backfill 失败:', e);
    await prisma.$disconnect();
    process.exit(1);
  });
