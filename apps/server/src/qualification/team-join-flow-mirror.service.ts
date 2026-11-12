import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '../../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { FlowPipelineService } from '../flow/flow-pipeline.service';
import { FLOW_MIRROR_TITLE_KEYS, titleBackfillPatch } from '@h5design/flow-core';
import type { FlowKind, FlowStatus, FlowAction, Role } from '@h5design/flow-core';
import { joinAppCode, joinAppTitle } from './join-app-code';

/**
 * 团队加入（JOIN）→ 流转工单（TEAM_JOIN, mirrorOnly）单向镜像服务。
 * 与 `QualificationFlowMirrorService` 对称：领域 `TeamJoinApplication.status` 是真相，FlowTicket 仅投影。
 * 一致性 / 幂等 / 失败隔离策略同参见 `QualificationFlowMirrorService` 顶部注释。
 *
 * 受理方归属（本轮修复）：目标组织 owner 必须以 COUNTERPART 身份落到 FlowParticipant，
 * 否则镜像单只能靠「申请人自填的 regionPath 前缀」被受理方看见 —— 该区域可空、可填错、
 * 也可能与组织辖区不同，导致「团队管理队列有单、流转中心却找不到」（Matao → 马俊场景）。
 * 参与方命中是 flow-scope 的既有谓词（handled / watch / 详情作用域均覆盖），不改 handlerId
 * 语义、不触碰资金/审批席位，也不引入新的 schema 字段。
 */
const KIND: FlowKind = 'TEAM_JOIN';
const BIZ_DOMAIN = 'team_join';

/** 领域 JOIN 状态 → flow 规范状态。接收即"通过"，映射到 APPROVED（止点）。 */
const STATUS_MAP: Partial<Record<string, FlowStatus>> = {
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  WITHDRAWN: 'WITHDRAWN',
};

function deriveFlowAction(current: FlowStatus, target: FlowStatus): FlowAction {
  if (current === 'DRAFT' && target === 'PENDING') return 'SUBMIT';
  if (target === 'PENDING') return 'REOPEN';
  if (target === 'IN_REVIEW') return 'CLAIM';
  if (target === 'APPROVED') return 'APPROVE';
  if (target === 'REJECTED') return 'REJECT';
  if (target === 'WITHDRAWN') return 'WITHDRAW';
  return 'EDIT';
}

/** TEAM_JOIN 定义只允许 USER / SERVICE_PROVIDER 发起；历史快照可能带别的角色，收敛防建单失败 */
function normalizeInitiatorRole(role: string): Role {
  return role === 'SERVICE_PROVIDER' ? 'SERVICE_PROVIDER' : 'USER';
}

export interface MirrorJoinAppSnapshot {
  id: string;
  userId: string;
  status: string;
  regionPath?: string | null;
  /** 建单发起人角色（TEAM_JOIN initiatorRole=['USER','SERVICE_PROVIDER']） */
  initiatorRole: string;
  titleHint?: string | null;
  /** 多语言标题插值参数：JA-YYYYMMDD-XXXX 业务编号（不传则按 createdAt + id 推导） */
  code?: string | null;
  /** 目标组织 owner id（受理方 / COUNTERPART 参与方） */
  orgId?: string | null;
  /** PROVIDER | AGENT —— 决定参与方席位角色 */
  orgType?: string | null;
}

export interface MirrorOperator {
  id: string;
  role: string;
  name?: string | null;
  regionPath?: string | null;
}

interface HealContext {
  code: string;
  title: string;
  regionPath: string | null;
  orgId: string | null;
  counterpartRole: Role;
  initiatorId: string;
  initiatorRole: Role;
}

@Injectable()
export class TeamJoinFlowMirrorService {
  private readonly logger = new Logger('TeamJoinFlowMirror');
  private readonly enabled =
    process.env.FEATURE_FLOW_MIRROR !== '0' && process.env.FEATURE_FLOW_MIRROR !== 'false';

  constructor(
    private readonly prisma: PrismaService,
    private readonly flowPipeline: FlowPipelineService,
  ) {}

  async mirror(db: Prisma.TransactionClient, app: MirrorJoinAppSnapshot, operator: MirrorOperator): Promise<void> {
    if (!this.enabled) return;
    const target = STATUS_MAP[app.status];
    if (!target) return;

    try {
      const row = await db.teamJoinApplication.findUnique({
        where: { id: app.id },
        select: {
          flowTicketId: true,
          orgId: true,
          orgType: true,
          regionPath: true,
          createdAt: true,
        },
      });
      const orgId = app.orgId ?? row?.orgId ?? null;
      const orgType = app.orgType ?? row?.orgType ?? 'PROVIDER';
      const counterpartRole: Role = orgType === 'AGENT' ? 'AGENT' : 'SERVICE_PROVIDER';
      const createdAt = row?.createdAt ?? new Date();
      const code = app.code || joinAppCode(createdAt, app.id);
      const title = app.titleHint || joinAppTitle(createdAt, app.id);
      const titleParams = { code };

      // 辖区：优先申请人表单留痕；缺失时回落目标组织 owner 的辖区，避免 null 让 REGION 作用域失效
      let regionPath = app.regionPath ?? row?.regionPath ?? null;
      if (!regionPath && orgId) {
        const org = await db.user.findUnique({
          where: { id: orgId },
          select: { regionPath: true },
        });
        regionPath = org?.regionPath ?? null;
      }

      let ticketId = row?.flowTicketId ?? null;

      if (!ticketId) {
        const created = await this.flowPipeline.createTicket({
          kind: KIND,
          actor: {
            id: app.userId,
            role: normalizeInitiatorRole(app.initiatorRole) as never,
            status: 'ACTIVE' as never,
            regionPath,
          },
          title,
          titleKey: FLOW_MIRROR_TITLE_KEYS.TEAM_JOIN,
          titleParams,
          summary: '团队加入',
          bizDomain: BIZ_DOMAIN,
          bizId: app.id,
          regionPath,
          // 受理方以 COUNTERPART 席位落参与方：owner 在 handled / watch 视图与详情作用域均可见。
          // 刻意不传 counterpartId —— 那会把 handlerId 写成 owner，改变「待分配镜像单」的既有口径。
          counterpartRole,
          participants: orgId
            ? [{ userId: orgId, role: counterpartRole, seat: 'COUNTERPART' }]
            : [],
          tx: db,
          idempotencyKey: `mirror:create:${app.id}`,
        });
        ticketId = created.ticket.id;
        await db.teamJoinApplication.update({
          where: { id: app.id },
          data: { flowTicketId: ticketId },
        });
      } else {
        // 存量单幂等自愈：每次投影顺带修补历史缺陷（裸 cuid 标题 / 缺受理方 / 辖区为空），
        // 复跑或后续流转即可收敛，无需依赖一次性脚本。
        await this.healTicket(db, ticketId, {
          code,
          title,
          regionPath,
          orgId,
          counterpartRole,
          initiatorId: app.userId,
          initiatorRole: normalizeInitiatorRole(app.initiatorRole),
        });
      }

      const ticket = await db.flowTicket.findUnique({
        where: { id: ticketId },
        select: { status: true },
      });
      if (!ticket || ticket.status === target) return;

      const agg = await db.flowTransition.aggregate({ where: { ticketId }, _max: { seq: true } });
      const nextSeq = (agg._max?.seq ?? 0) + 1;

      await db.flowTicket.update({
        where: { id: ticketId },
        data: { status: target, stageEnteredAt: new Date() },
      });
      await db.flowTransition.create({
        data: {
          ticketId,
          seq: nextSeq,
          fromStatus: ticket.status,
          toStatus: target,
          action: deriveFlowAction(ticket.status, target),
          actorId: operator.id,
          actorRole: operator.role as never,
          actorRegionPath: operator.regionPath ?? null,
          reason: null,
          snapshot: { domainStatus: app.status } as Prisma.InputJsonValue,
          idempotencyKey: `mirror:${app.id}:${app.status}:${nextSeq}`,
        },
      });
    } catch (e: unknown) {
      // 失败隔离是既有不变量：镜像绝不能回滚领域真相。但必须留下可检索的告警，
      // 否则「申请单在、流转中心没单」会静默发生（Matao 单曾靠批量补扫才出现）。
      this.logger.error(
        `镜像 TEAM_JOIN 失败 app=${app.id} org=${app.orgId ?? '-'} status=${app.status} ` +
          `需复跑镜像补扫/后续流转自愈: ${String((e as Error)?.message ?? e)}`,
      );
    }
  }

  /** 存量镜像单的幂等修补（只补缺项，绝不覆盖用户自填标题或已有受理指派） */
  private async healTicket(
    db: Prisma.TransactionClient,
    ticketId: string,
    ctx: HealContext,
  ): Promise<void> {
    const cur = await db.flowTicket.findUnique({
      where: { id: ticketId },
      select: { titleKey: true, titleParams: true, title: true, regionPath: true },
    });
    if (!cur) return;

    const curCode = (cur.titleParams as Record<string, unknown> | null)?.code;
    const data: Prisma.FlowTicketUpdateInput = {};
    const patch = titleBackfillPatch(cur.titleKey, {
      titleKey: FLOW_MIRROR_TITLE_KEYS.TEAM_JOIN,
      titleParams: { code: ctx.code },
    });
    if (patch) {
      data.titleKey = patch.titleKey;
      if (patch.titleParams) data.titleParams = patch.titleParams as Prisma.InputJsonValue;
    } else if (curCode !== ctx.code) {
      // titleKey 已存在时 titleBackfillPatch 不返回 patch；历史单的 code 是裸 cuid，仍须单独纠正
      data.titleParams = { code: ctx.code } as Prisma.InputJsonValue;
    }
    if ((!cur.title || /^团队加入申请\s/.test(cur.title)) && cur.title !== ctx.title) {
      data.title = ctx.title;
    }
    if (!cur.regionPath && ctx.regionPath) data.regionPath = ctx.regionPath;
    if (Object.keys(data).length) {
      await db.flowTicket.update({ where: { id: ticketId }, data });
    }

    // 历史批量补扫建的是「裸单」（连发起方席位都没有），两端席位一并补齐；
    // 已有席位不覆盖，保持幂等。
    const seats: Array<{ userId: string; role: Role; seat: 'INITIATOR' | 'COUNTERPART' }> = [
      { userId: ctx.initiatorId, role: ctx.initiatorRole, seat: 'INITIATOR' },
      ...(ctx.orgId
        ? [{ userId: ctx.orgId, role: ctx.counterpartRole, seat: 'COUNTERPART' as const }]
        : []),
    ];
    for (const s of seats) {
      const exists = await db.flowParticipant.findUnique({
        where: { ticketId_userId: { ticketId, userId: s.userId } },
        select: { id: true },
      });
      if (!exists) {
        await db.flowParticipant.create({
          data: {
            ticketId,
            userId: s.userId,
            role: s.role as never,
            seat: s.seat,
          },
        });
      }
    }
  }
}
