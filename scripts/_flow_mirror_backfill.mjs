#!/usr/bin/env node
/**
 * 流转中心镜像补扫（Phase 2 存量最终一致安全网）
 * ─────────────────────────────────────────────────────────────
 * 用途：Phase 2 上线前已存在的 QualificationApplication / TeamJoinApplication
 *   从未走过「mirrorOnly 镜像」代码，其 flow_ticket_id 为空。本脚本把它们当前的
 *   领域状态**幂等**投影成 FlowTicket（mirrorOnly，领域仍为真像）。
 *
 * 与 @h5design/qualification → flow 镜像服务保持同一投影语义：
 *   · STATUS_MAP 与 services 中一致；
 *   · FlowTicket 直接落在目标态（绕过 DRAFT，仅留一条 DRAFT→target 的留痕）；
 *   · 单号采用与 flow-code.ts 一致的 FL-YYMMDD-BASE32(6) 算法；
 *   · 幂等：flow_ticket_id 已有 / 已存在 (bizDomain,bizId,kind) 工单则跳过或重链，绝不重复建单。
 *
 * 用法：
 *   node scripts/_flow_mirror_backfill.mjs [--dry]      # --dry 只统计不写入
 *   DATABASE_URL=... node scripts/_flow_mirror_backfill.mjs
 *
 * ⚠️ 改表/写库前请确认已停 server（避免 query_engine 争用）；本脚本只读+写 DB。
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

// 与 services 中 STATUS_MAP 保持一致
const QUAL_STATUS_MAP = {
  FIRST_PENDING: 'PENDING',
  FIRST_PASSED: 'IN_REVIEW',
  FIRST_REJECTED: 'REJECTED',
  MATERIAL_PENDING: 'IN_REVIEW',
  MATERIAL_REJECTED: 'REJECTED',
  FINAL_PENDING: 'IN_REVIEW',
  APPROVED: 'APPROVED',
  FINAL_REJECTED: 'REJECTED',
  WITHDRAWN: 'WITHDRAWN',
  SUPPLEMENT_REQUIRED: 'IN_REVIEW',
  SUPPLEMENTING: 'IN_REVIEW',
};
const TEAM_STATUS_MAP = {
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  WITHDRAWN: 'WITHDRAWN',
};

const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });

async function backfillKind({ label, table, map, kind, bizDomain, titleOf, initiatorRoleOf, hasCode = true }) {
  const statuses = Object.keys(map);
  let cursor = null;
  let scanned = 0;
  let created = 0;
  let relinked = 0;
  let skipped = 0;

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const select = {
      id: true,
      userId: true,
      status: true,
      regionPath: true,
      applicantRoleAtSubmission: true,
    };
    if (hasCode) select.code = true;
    const batch = await prisma[table].findMany({
      where: { flowTicketId: null, status: { in: statuses } },
      take: 200,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: { id: 'asc' },
      select,
    });
    if (batch.length === 0) break;
    cursor = batch[batch.length - 1].id;

    for (const app of batch) {
      scanned += 1;
      const target = map[app.status];
      if (!target) {
        skipped += 1;
        continue;
      }
      // 已存在投影工单（bizDomain,bizId,kind 唯一）→ 仅重链，不重复建单
      const existing = await prisma.flowTicket.findFirst({
        where: { bizDomain, bizId: app.id, kind },
        select: { id: true },
      });
      if (existing) {
        if (!DRY) {
          await prisma[table].update({ where: { id: app.id }, data: { flowTicketId: existing.id } });
        }
        relinked += 1;
        continue;
      }
      if (DRY) {
        created += 1;
        continue;
      }
      // 直接投影到目标态（绕过 DRAFT，仅留一条 DRAFT→target 留痕），同事务原子
      await prisma.$transaction(async (tx) => {
        let code;
        let ticket;
        for (let attempt = 0; attempt < 5; attempt += 1) {
          code = buildFlowCode();
          try {
            ticket = await tx.flowTicket.create({
              data: {
                code,
                kind,
                status: target,
                title: titleOf(app),
                summary: `kind=${bizDomain}`,
                initiatorId: app.userId,
                initiatorRole: initiatorRoleOf(app),
                regionPath: app.regionPath ?? null,
                bizDomain,
                bizId: app.id,
              },
            });
            break;
          } catch (e) {
            if (String(e?.code) !== 'P2002') throw e;
          }
        }
        if (!ticket) throw new Error(`单号生成 5 次仍撞唯一索引 app=${app.id}`);
        const role = initiatorRoleOf(app);
        await tx.flowTransition.create({
          data: {
            ticketId: ticket.id,
            seq: 1,
            fromStatus: 'DRAFT',
            toStatus: target,
            action: deriveFlowAction('DRAFT', target),
            actorId: app.userId,
            actorRole: role,
            actorRegionPath: app.regionPath ?? null,
            snapshot: { domainStatus: app.status },
            idempotencyKey: `mirror:backfill:${app.id}:${app.status}`,
          },
        });
        await tx[table].update({ where: { id: app.id }, data: { flowTicketId: ticket.id } });
      });
      created += 1;
    }
  }
  console.log(
    `[${label}] scanned=${scanned} created=${created} relinked=${relinked} skipped=${skipped}`,
  );
  return { scanned, created, relinked, skipped };
}

async function main() {
  console.log(`flow 镜像补扫开始 ${DRY ? '(DRY RUN)' : '(WRITE)'}`);
  await backfillKind({
    label: 'ROLE_UPGRADE',
    table: 'qualificationApplication',
    map: QUAL_STATUS_MAP,
    kind: 'ROLE_UPGRADE',
    bizDomain: 'qualification',
    titleOf: (a) => `角色升级申请 ${a.code ?? a.id}`,
    initiatorRoleOf: () => 'USER',
  });
  await backfillKind({
    label: 'TEAM_JOIN',
    table: 'teamJoinApplication',
    map: TEAM_STATUS_MAP,
    kind: 'TEAM_JOIN',
    bizDomain: 'team_join',
    titleOf: (a) => `团队加入申请 ${a.id}`,
    initiatorRoleOf: (a) => a.applicantRoleAtSubmission ?? 'USER',
    hasCode: false,
  });
  console.log('flow 镜像补扫完成');
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error('backfill 失败:', e);
    await prisma.$disconnect();
    process.exit(1);
  });
