import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '../../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { FlowPipelineService } from '../flow/flow-pipeline.service';
import { FLOW_MIRROR_TITLE_KEYS, titleBackfillPatch } from '@h5design/flow-core';
import type { FlowKind, FlowStatus, FlowAction } from '@h5design/flow-core';

/**
 * 角色升级（SETTLE）→ 流转工单（ROLE_UPGRADE, mirrorOnly）单向镜像服务。
 *
 * **方向**：领域 `QualificationApplication.status` 是真相；FlowTicket 仅是投影。
 * 与 `flow-domain-sync` 的**反向**回写（flow 真相 → 领域表，直接写、不走领域管线）对称，
 * 本服务也**直接投影写 flow_tickets + flow_transitions**，绕过 `flow.transition` 的人类席位/原因守卫
 * —— 因为 mirrorOnly 工单从不被人工操作（HTTP 建单已被 403 守卫拦截，服务内 `createTicket` 不受影响）。
 *
 * **一致性策略**（对应 v0.2 决策 4 的安全偏离）：
 * 镜像在领域 transition 的同一事务内执行，但**异常被吞（仅 log），绝不回滚领域事务**——
 * 因为领域是真相，镜像失败不可阻塞/回滚业务。异常留下的不完整投影（如仅建了 DRAFT 单）由
 * `scripts/_flow_mirror_backfill.mjs` 幂等重放修复，保证最终一致。
 *
 * **幂等**：以「领域状态」为粒度——flow 一旦到达该状态的投影值即跳过；同一领域状态最多落一条镜像留痕。
 */
const KIND: FlowKind = 'ROLE_UPGRADE';
const BIZ_DOMAIN = 'qualification';

/** 领域 SETTLE 状态 → flow 规范状态（宽口径 IN_REVIEW；落地中等无投影态跳过）。 */
const STATUS_MAP: Partial<Record<string, FlowStatus>> = {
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

/** 由 (flow 当前态, 目标态) 推导一个合法的 FlowAction 枚举值用于留痕（不改变语义，仅满足枚举约束）。 */
function deriveFlowAction(current: FlowStatus, target: FlowStatus): FlowAction {
  if (current === 'DRAFT' && target === 'PENDING') return 'SUBMIT';
  if (target === 'PENDING') return 'REOPEN';
  if (target === 'IN_REVIEW') return 'CLAIM';
  if (target === 'APPROVED') return 'APPROVE';
  if (target === 'REJECTED') return 'REJECT';
  if (target === 'WITHDRAWN') return 'WITHDRAW';
  return 'EDIT';
}

export interface MirrorAppSnapshot {
  id: string;
  userId: string;
  kind: string;
  status: string;
  regionPath?: string | null;
  code?: string | null;
  /** 建单发起人角色（ROLE_UPGRADE 申请人必为 USER，满足 def.initiatorRole） */
  initiatorRole: string;
}

export interface MirrorOperator {
  id: string;
  role: string;
  name?: string | null;
  regionPath?: string | null;
}

@Injectable()
export class QualificationFlowMirrorService {
  private readonly logger = new Logger('QualificationFlowMirror');
  /** 开关：默认开启（非 '0'/'false'），异常应急可设 FEATURE_FLOW_MIRROR=0 关闭。 */
  private readonly enabled =
    process.env.FEATURE_FLOW_MIRROR !== '0' && process.env.FEATURE_FLOW_MIRROR !== 'false';

  constructor(
    private readonly prisma: PrismaService,
    private readonly flowPipeline: FlowPipelineService,
  ) {}

  /**
   * 领域 transition 成功后（同一事务 `db` 内）单向投影到 FlowTicket。
   * @param db 事务 client —— **必须与领域 transition 同一事务**，否则读不到未提交的领域写入
   * @param app 领域申请当前态快照（after）
   * @param operator 执行本次领域 transition 的操作人（留痕署名）
   */
  async mirror(db: Prisma.TransactionClient, app: MirrorAppSnapshot, operator: MirrorOperator): Promise<void> {
    if (!this.enabled) return;
    const target = STATUS_MAP[app.status];
    if (!target) return; // 落地中等无对应投影态（如 S1–S5 落地中）→ 跳过
    // 标题多语言：骨架走模板键，参数只放申请单号（业务数据）
    const titleParams = { code: app.code ?? app.id };

    try {
      const row = await db.qualificationApplication.findUnique({
        where: { id: app.id },
        select: { flowTicketId: true },
      });
      let ticketId = row?.flowTicketId ?? null;

      if (!ticketId) {
        // 首次：建镜像单（DRAFT）。建单 actor 必须是申请人（满足 ROLE_UPGRADE.initiatorRole=['USER']）。
        const created = await this.flowPipeline.createTicket({
          kind: KIND,
          actor: {
            id: app.userId,
            role: app.initiatorRole as never,
            status: 'ACTIVE' as never,
            regionPath: app.regionPath ?? null,
          },
          title: `角色升级申请 ${titleParams.code}`,
          titleKey: FLOW_MIRROR_TITLE_KEYS.ROLE_UPGRADE,
          titleParams,
          summary: `kind=${app.kind}`,
          bizDomain: BIZ_DOMAIN,
          bizId: app.id,
          regionPath: app.regionPath ?? null,
          tx: db,
          idempotencyKey: `mirror:create:${app.id}`,
        });
        ticketId = created.ticket.id;
        await db.qualificationApplication.update({
          where: { id: app.id },
          data: { flowTicketId: ticketId },
        });
      } else {
        // 存量单补写模板键（幂等；已有 titleKey 不覆盖）
        const cur = await db.flowTicket.findUnique({
          where: { id: ticketId },
          select: { titleKey: true },
        });
        const patch = titleBackfillPatch(cur?.titleKey, {
          titleKey: FLOW_MIRROR_TITLE_KEYS.ROLE_UPGRADE,
          titleParams,
        });
        if (patch) {
          await db.flowTicket.update({
            where: { id: ticketId },
            data: {
              titleKey: patch.titleKey,
              ...(patch.titleParams ? { titleParams: patch.titleParams } : {}),
            },
          });
        }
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
      // 镜像失败绝不回滚领域事务：领域是真相。仅告警，由 backfill 最终一致修复。
      this.logger.error(
        `镜像 ROLE_UPGRADE 失败 app=${app.id} status=${app.status}: ${String((e as Error)?.message ?? e)}`,
      );
    }
  }
}
