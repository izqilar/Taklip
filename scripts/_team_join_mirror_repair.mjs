#!/usr/bin/env node
/**
 * TEAM_JOIN 镜像单归属/标题幂等修补（一次性，可反复跑）
 * ─────────────────────────────────────────────────────────────
 * 背景：历史 `_flow_mirror_backfill.mjs` 批量补建的 TEAM_JOIN 工单是「裸单」——
 *   · 标题写死「团队加入申请 <cuid>」、titleParams.code 也是裸 cuid，用户无法与
 *     团队管理队列里的 JA-YYYYMMDD-XXXX 对上；
 *   · 没有 FlowParticipant（连申请人都没有），受理方只能靠申请人自填的 regionPath
 *     前缀碰运气看见；区域为空 / 填错时「队列有单、流转中心找不到」。
 *
 * 本脚本只读领域表、只修镜像侧，绝不改 TeamJoinApplication.status / 资金 / 审批留痕。
 * 与 `TeamJoinFlowMirrorService.healTicket()` 的修补口径保持一致（服务端后续每次流转
 * 也会自愈，故本脚本只是把存量一次性收敛到同一状态）。
 *
 * 用法：
 *   node scripts/_team_join_mirror_repair.mjs --dry   # 只统计不写入
 *   node scripts/_team_join_mirror_repair.mjs
 *   DATABASE_URL=... node scripts/_team_join_mirror_repair.mjs
 */
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('../apps/server/prisma/prisma-client');

const DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const DRY = process.argv.includes('--dry');
const TITLE_KEY = 'flow.mirror.title.teamJoin';

function joinAppCode(createdAt, id) {
  const d = new Date(createdAt);
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `JA-${ymd}-${(id || '').slice(-4).toUpperCase()}`;
}

const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });

async function main() {
  const apps = await prisma.teamJoinApplication.findMany({
    where: { flowTicketId: { not: null } },
    select: {
      id: true,
      userId: true,
      orgId: true,
      orgType: true,
      regionPath: true,
      createdAt: true,
      flowTicketId: true,
      applicantRoleAtSubmission: true,
    },
  });
  const orgIds = [...new Set(apps.map((a) => a.orgId))];
  const orgs = orgIds.length
    ? await prisma.user.findMany({
        where: { id: { in: orgIds } },
        select: { id: true, regionPath: true },
      })
    : [];
  const orgRegion = new Map(orgs.map((o) => [o.id, o.regionPath]));

  const stat = { scanned: 0, ticketPatched: 0, titleFixed: 0, regionFixed: 0, participantAdded: 0, missingTicket: 0, unchanged: 0 };
  for (const app of apps) {
    stat.scanned += 1;
    const ticket = await prisma.flowTicket.findUnique({
      where: { id: app.flowTicketId },
      select: { id: true, title: true, titleKey: true, titleParams: true, regionPath: true, initiatorId: true },
    });
    if (!ticket) {
      stat.missingTicket += 1;
      console.warn(`  ⚠ flowTicketId 悬空 app=${app.id} ticket=${app.flowTicketId}`);
      continue;
    }

    const code = joinAppCode(app.createdAt, app.id);
    const title = `团队加入申请 ${code}`;
    const regionPath = app.regionPath ?? orgRegion.get(app.orgId) ?? null;
    const counterpartRole = app.orgType === 'AGENT' ? 'AGENT' : 'SERVICE_PROVIDER';
    const curCode = ticket.titleParams && typeof ticket.titleParams === 'object'
      ? ticket.titleParams.code
      : undefined;

    const data = {};
    if (!ticket.titleKey) data.titleKey = TITLE_KEY;
    if (curCode !== code) data.titleParams = { code };
    if ((!ticket.title || /^团队加入申请\s/.test(ticket.title)) && ticket.title !== title) {
      data.title = title;
      stat.titleFixed += 1;
    }
    if (!ticket.regionPath && regionPath) {
      data.regionPath = regionPath;
      stat.regionFixed += 1;
    }

    const initiatorRole =
      app.applicantRoleAtSubmission === 'SERVICE_PROVIDER' ? 'SERVICE_PROVIDER' : 'USER';
    const seats = [
      { userId: app.userId, role: initiatorRole, seat: 'INITIATOR' },
      { userId: app.orgId, role: counterpartRole, seat: 'COUNTERPART' },
    ];

    if (DRY) {
      const need = Object.keys(data).length > 0;
      const existing = await prisma.flowParticipant.count({ where: { ticketId: ticket.id } });
      console.log(
        `  [dry] app=${app.id} code=${code} patch=${need ? 'yes' : 'no'} participants=${existing} -> 2`,
      );
      continue;
    }

    if (Object.keys(data).length) {
      await prisma.flowTicket.update({ where: { id: ticket.id }, data });
      stat.ticketPatched += 1;
    } else {
      stat.unchanged += 1;
    }
    for (const s of seats) {
      const exists = await prisma.flowParticipant.findUnique({
        where: { ticketId_userId: { ticketId: ticket.id, userId: s.userId } },
        select: { id: true },
      });
      if (!exists) {
        await prisma.flowParticipant.create({ data: { ticketId: ticket.id, ...s } });
        stat.participantAdded += 1;
      }
    }
  }
  console.log(DRY ? '\n[dry-run] 未写入任何数据' : '\n修补完成');
  console.log(JSON.stringify(stat, null, 2));
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
