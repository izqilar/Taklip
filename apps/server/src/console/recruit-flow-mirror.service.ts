import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '../../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { FlowPipelineService } from '../flow/flow-pipeline.service';
import { FLOW_MIRROR_TITLE_KEYS, titleBackfillPatch } from '@h5design/flow-core';
import type { FlowKind, FlowStatus, FlowAction } from '@h5design/flow-core';

/**
 * 招商意向（RecruitLead）→ 流转工单（BUSINESS_DEVELOPMENT, mirrorOnly）单向镜像服务。
 *
 * **方向**：领域 `RecruitLead.stage` 是真相；FlowTicket 仅是投影（零回写，已在 flow-domain-sync.TABLE 移除该 kind）。
 * 与 `QualificationFlowMirrorService` 同构：同事务 `createTicket`（DRAFT）+ 直写 `flowTicket` + `flowTransition`，
 * 绕过 engine `transition` 的人工席位守卫（mirrorOnly 工单不被人工操作，且引擎层已加 mirrorOnly 禁流转守卫）。
 *
 * **一致性策略**：异常被吞（仅 log），绝不回滚领域事务——领域是真相；失败留下的不完整投影由
 * `scripts/_recruit_flow_mirror_backfill.mjs` 幂等重放修复。
 *
 * **幂等**：recruitlead 的 4 个 stage 一一映射到 4 个互不相同的 flow 态，
 * 故沿用「flow 目标态相同即跳过」的粒度足够（无二维状态组合冲突）。
 */
const KIND: FlowKind = 'BUSINESS_DEVELOPMENT';
const BIZ_DOMAIN = 'recruit_lead';

/**
 * 招商意向的「主体展示串」（姓名 + 电话），多语言标题的参数来源。
 * 名称为空时退回意向主体 id —— 避免出现「招商意向  」这类残缺标题。
 */
export function recruitSubject(lead: {
  id: string;
  name?: string | null;
  phone?: string | null;
}): string {
  const who = [lead.name, lead.phone].filter(Boolean).join(' ').trim();
  return who || lead.id;
}

/**
 * 招商镜像工单标题的唯一口径（控制器三处落点统一调用）。
 * 中文兜底，供搜索/通知使用；展示层按 `FLOW_MIRROR_TITLE_KEYS.RECRUIT` 渲染当前语言。
 */
export function composeRecruitTodoTitle(lead: {
  id: string;
  name?: string | null;
  phone?: string | null;
}): string {
  return `招商意向 ${recruitSubject(lead)}`;
}

/** 领域 stage → flow 规范态（一维推进，无驳回重提环） */
const STATUS_MAP: Partial<Record<string, FlowStatus>> = {
  NEW: 'DRAFT',
  CONTACTED: 'PENDING',
  WON: 'APPROVED',
  LOST: 'REJECTED',
};

/** 由 (flow 当前态, 目标态) 推导一个合法 FlowAction 枚举值用于留痕（不改变语义，仅满足枚举约束）。 */
function deriveFlowAction(current: FlowStatus, target: FlowStatus): FlowAction {
  if (current === 'DRAFT' && target === 'PENDING') return 'SUBMIT';
  if (target === 'PENDING') return 'REOPEN';
  if (target === 'IN_REVIEW') return 'CLAIM';
  if (target === 'APPROVED') return 'APPROVE';
  if (target === 'REJECTED') return 'REJECT';
  if (target === 'WITHDRAWN') return 'WITHDRAW';
  return 'EDIT';
}

export interface RecruitLeadMirrorSnapshot {
  id: string;
  /** 归属代理商（镜像工单的名义发起人，满足 BUSINESS_DEVELOPMENT.initiatorRole=['AGENT']） */
  ownerAgentId?: string | null;
  /** 领域 stage：NEW | CONTACTED | WON | LOST */
  stage: string;
  /** 辖区前缀（可见性路由：AGENT handled 视图按辖区未分配单进入待办） */
  regionPath?: string | null;
  /** 发起人角色（招商由代理商拓客登记，固定 AGENT） */
  initiatorRole: 'AGENT';
  titleHint?: string;
  /** 主体展示串（姓名 + 电话），多语言标题插值参数；缺省退回 id */
  subject?: string | null;
}

export interface MirrorOperator {
  id: string;
  role: string;
  name?: string | null;
  regionPath?: string | null;
}

@Injectable()
export class RecruitLeadFlowMirrorService {
  private readonly logger = new Logger('RecruitLeadFlowMirror');
  /** 开关：默认开启（非 '0'/'false'），异常应急可设 FEATURE_FLOW_MIRROR=0 关闭。 */
  private readonly enabled =
    process.env.FEATURE_FLOW_MIRROR !== '0' && process.env.FEATURE_FLOW_MIRROR !== 'false';

  constructor(
    private readonly prisma: PrismaService,
    private readonly flowPipeline: FlowPipelineService,
  ) {}

  /**
   * 领域写操作成功后（同一事务 `db` 内）单向投影到 FlowTicket。
   * @param db 事务 client —— **必须与领域写操作同一事务**
   * @param app 领域 lead 当前态快照（after）
   * @param operator 执行本次领域操作的操作人（留痕署名）
   */
  async mirror(
    db: Prisma.TransactionClient,
    app: RecruitLeadMirrorSnapshot,
    operator: MirrorOperator,
  ): Promise<void> {
    if (!this.enabled) return;
    const target = STATUS_MAP[app.stage];
    if (!target) return; // 未知 stage → 跳过（不猜值）
    // 标题多语言：骨架走模板键，参数只放主体展示串（业务数据）
    const titleParams = { who: app.subject ?? app.id };

    try {
      const row = await db.recruitLead.findUnique({
        where: { id: app.id },
        select: { flowTicketId: true },
      });
      let ticketId = row?.flowTicketId ?? null;

      if (!ticketId) {
        // 首次：建镜像单（DRAFT）。建单 actor 名义为归属代理商（满足 initiatorRole=['AGENT']）；
        // 真实操作人由 operator 留在 transition 上。
        const created = await this.flowPipeline.createTicket({
          kind: KIND,
          actor: {
            id: app.ownerAgentId ?? operator.id,
            role: app.initiatorRole as never,
            status: 'ACTIVE' as never,
            regionPath: app.regionPath ?? null,
          },
          title: app.titleHint ?? `招商意向 ${titleParams.who}`,
          titleKey: FLOW_MIRROR_TITLE_KEYS.RECRUIT,
          titleParams,
          summary: `stage=${app.stage}`,
          bizDomain: BIZ_DOMAIN,
          bizId: app.id,
          regionPath: app.regionPath ?? null,
          tx: db,
          idempotencyKey: `mirror:create:${app.id}`,
        });
        ticketId = created.ticket.id;
        await db.recruitLead.update({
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
          titleKey: FLOW_MIRROR_TITLE_KEYS.RECRUIT,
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
      // 目标态与当前投影态相同即跳过：stage 与 flow 态一一对应，无需组合幂等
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
          // 忠实投影 live stage；回退（如 WON→LOST）时会产出非规范流转，snapshot 留痕便于追溯
          snapshot: { domainStatus: app.stage, domainStage: app.stage } as Prisma.InputJsonValue,
          idempotencyKey: `mirror:${app.id}:${app.stage}:${nextSeq}`,
        },
      });
    } catch (e: unknown) {
      // 镜像失败绝不回滚领域事务：领域是真相。仅告警，由 backfill 最终一致修复。
      this.logger.error(
        `镜像 BUSINESS_DEVELOPMENT 失败 lead=${app.id} stage=${app.stage}: ${String(
          (e as Error)?.message ?? e,
        )}`,
      );
    }
  }
}
