import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '../../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { FlowPipelineService } from '../flow/flow-pipeline.service';
import { FLOW_MIRROR_TITLE_KEYS, titleBackfillPatch } from '@h5design/flow-core';
import type { FlowKind, FlowStatus, FlowAction } from '@h5design/flow-core';
import { composeWithdrawalTodoTitle, yuan } from './withdrawal-notice';

/**
 * 提现（Withdrawal）→ 流转工单（WITHDRAWAL_REVIEW, mirrorOnly）单向镜像服务。
 *
 * ══════════════════════════════════════════════════════════════════════════
 * 🔴 资金闸门零触碰铁律（安全正确性最高优先，结构性约束）
 *   本服务在其整个生命周期内**绝不**：
 *     ① 注入或调用 WalletService（approveWithdrawal / rejectWithdrawal）；
 *     ② 读写 Withdrawal.status / amount 之外的资金字段，或触碰 ProviderWallet / AgentWallet 的
 *        balance / frozen / withdrawn 任何字段；
 *     ③ 触发任何资金动账、流水写入、贡献重算。
 *   本服务只允许写三类目标：flow_tickets（经 FlowPipelineService.createTicket / 直写状态）、
 *   flow_transitions、以及 Withdrawal.flow_ticket_id 这一条纯关联列。
 *   资金真理以 `Withdrawal.status = paid/failed` 为准；镜像工单到达 APPROVED/REJECTED
 *   **不**代表资金已动，二者解耦。资金动账只在领域侧（agent-console + wallet.service，ADMIN 终审）。
 * ══════════════════════════════════════════════════════════════════════════
 *
 * **状态映射（两级规则，修复二维组合漏投影）**：
 *   规则一（终态优先，按 status）：paid → APPROVED、failed → REJECTED，覆盖任意 reviewStage
 *     —— 终审资金落定是最高优先事实，必须投影（即使 flow 目标态与上一条相同）。
 *   规则二（中间态，status=pending 时按 reviewStage）：
 *     AGENT_PENDING → PENDING；AGENT_PASSED → IN_REVIEW；AGENT_REJECTED → REJECTED（决策 A1）。
 *
 * **幂等**：以「领域状态组合 status:reviewStage」为粒度（比对最近一条 transition 的
 * snapshot.domainStatus），组合未变才跳过。不可只比对 flow 目标态——否则
 * (pending,AGENT_REJECTED) 与 (failed,AGENT_REJECTED) 目标态同为 REJECTED 时，
 * 后者「资金已退回」将不留痕（v0.1 的漏投影漏洞）。
 */
const KIND: FlowKind = 'WITHDRAWAL_REVIEW';
const BIZ_DOMAIN = 'cashout';

/** 两级状态映射：终态（按 status）优先，其次 pending 下按 reviewStage 判中间态。 */
function deriveTarget(status: string, reviewStage: string): FlowStatus | null {
  if (status === 'paid') return 'APPROVED';
  if (status === 'failed') return 'REJECTED';
  if (status === 'pending') {
    if (reviewStage === 'AGENT_REJECTED') return 'REJECTED';
    if (reviewStage === 'AGENT_PASSED') return 'IN_REVIEW';
    // AGENT_PENDING 及未知中间态默认「待辖区一审」
    return 'PENDING';
  }
  return null;
}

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

export interface WithdrawalMirrorSnapshot {
  id: string;
  /** PROVIDER | AGENT */
  ownerType: string;
  providerId?: string | null;
  agentId?: string | null;
  /** 提现金额（分）：**仅用于 title 展示**，绝不写资金、绝不动账 */
  amount: number;
  /** 领域资金闸门状态：pending | paid | failed */
  status: string;
  /** 辖区初审标记：AGENT_PENDING | AGENT_PASSED | AGENT_REJECTED */
  reviewStage: string;
  /** 辖区前缀（可见性路由；PROVIDER 取服务商 regionPath，AGENT 取其自身 regionPath） */
  regionPath?: string | null;
  /** 镜像工单发起人（PROVIDER 提现为 providerId；AGENT 自有提现为 agentId） */
  initiatorId: string;
  /** 发起人角色（满足 WITHDRAWAL_REVIEW.initiatorRole=['SERVICE_PROVIDER','AGENT']） */
  initiatorRole: 'SERVICE_PROVIDER' | 'AGENT';
  titleHint?: string;
}

export interface MirrorOperator {
  id: string;
  role: string;
  name?: string | null;
  regionPath?: string | null;
}

@Injectable()
export class WithdrawalFlowMirrorService {
  private readonly logger = new Logger('WithdrawalFlowMirror');
  /** 开关：默认开启（非 '0'/'false'），异常应急可设 FEATURE_FLOW_MIRROR=0 关闭。 */
  private readonly enabled =
    process.env.FEATURE_FLOW_MIRROR !== '0' && process.env.FEATURE_FLOW_MIRROR !== 'false';

  // 刻意只注入 PrismaService 与 FlowPipelineService —— 结构上就不给本服务触碰资金的能力。
  constructor(
    private readonly prisma: PrismaService,
    private readonly flowPipeline: FlowPipelineService,
  ) {}

  /**
   * 领域写操作成功后（同一事务 `db` 内）单向投影到 FlowTicket。
   * @param db 事务 client —— **必须与领域写操作同一事务**
   * @param app 领域 withdrawal 当前态快照（after）
   * @param operator 执行本次领域操作的操作人（留痕署名）
   */
  async mirror(
    db: Prisma.TransactionClient,
    app: WithdrawalMirrorSnapshot,
    operator: MirrorOperator,
  ): Promise<void> {
    if (!this.enabled) return;
    const target = deriveTarget(app.status, app.reviewStage);
    if (!target) return; // 未知状态组合 → 跳过（不猜值）
    const domainStatus = `${app.status}:${app.reviewStage}`;
    // 标题多语言：骨架走 i18n 模板键，参数只放金额（业务数据）。
    // 代理商/服务商提现用两个独立 key —— 身份称谓若做参数插值就永远只有一个语种。
    const titleKey =
      app.ownerType === 'AGENT'
        ? FLOW_MIRROR_TITLE_KEYS.WITHDRAWAL_AGENT
        : FLOW_MIRROR_TITLE_KEYS.WITHDRAWAL_PROVIDER;
    const titleParams = { amount: yuan(app.amount) };

    try {
      const row = await db.withdrawal.findUnique({
        where: { id: app.id },
        select: { flowTicketId: true },
      });
      let ticketId = row?.flowTicketId ?? null;

      if (!ticketId) {
        // 首次：建镜像单（DRAFT）。建单 actor 为提现发起人（支付方 / 代理商），满足 initiatorRole。
        const created = await this.flowPipeline.createTicket({
          kind: KIND,
          actor: {
            id: app.initiatorId,
            role: app.initiatorRole as never,
            status: 'ACTIVE' as never,
            regionPath: app.regionPath ?? null,
          },
          title: app.titleHint ?? composeWithdrawalTodoTitle({ amount: app.amount, ownerType: app.ownerType }),
          titleKey,
          titleParams,
          summary: `ownerType=${app.ownerType} amount=${(app.amount / 100).toFixed(2)} 元`,
          bizDomain: BIZ_DOMAIN,
          bizId: app.id,
          regionPath: app.regionPath ?? null,
          tx: db,
          idempotencyKey: `mirror:create:${app.id}`,
        });
        ticketId = created.ticket.id;
        // 仅写回关联列（纯引用，不涉资金字段）
        await db.withdrawal.update({
          where: { id: app.id },
          data: { flowTicketId: ticketId },
        });
      } else {
        // 存量单补写模板键（幂等；已有 titleKey 不覆盖）——backfill 复跑即可修历史单
        const cur = await db.flowTicket.findUnique({
          where: { id: ticketId },
          select: { titleKey: true },
        });
        const patch = titleBackfillPatch(cur?.titleKey, { titleKey, titleParams });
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

      // 领域组合幂等：比对最近一条投影的 snapshot.domainStatus（CREATE 留痕无此字段 → 视为未投影）
      const last = await db.flowTransition.findFirst({
        where: { ticketId },
        orderBy: { seq: 'desc' },
        select: { seq: true, snapshot: true },
      });
      const lastDomain =
        (last?.snapshot as { domainStatus?: string } | null)?.domainStatus ?? null;
      if (lastDomain === domainStatus) return;

      const ticket = await db.flowTicket.findUnique({
        where: { id: ticketId },
        select: { status: true },
      });
      if (!ticket) return;

      const nextSeq = (last?.seq ?? 0) + 1;
      await db.flowTicket.update({
        where: { id: ticketId },
        data: { status: target, stageEnteredAt: new Date() },
      });
      // 注意：即便 target 与当前 flow 态相同（如 pending:AGENT_REJECTED 与 failed:AGENT_REJECTED
      // 都投影 REJECTED），也因为领域组合已变而必须再落一条留痕——这正是「资金已退回」的事实记录。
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
          snapshot: {
            domainStatus,
            domainFundStatus: app.status,
            domainReviewStage: app.reviewStage,
          } as Prisma.InputJsonValue,
          idempotencyKey: `mirror:${app.id}:${domainStatus}:${nextSeq}`,
        },
      });
    } catch (e: unknown) {
      // 镜像失败绝不回滚领域事务（尤其提现涉资金，领域事务必须独立成功）。仅告警，由 backfill 修复。
      this.logger.error(
        `镜像 WITHDRAWAL_REVIEW 失败 wd=${app.id} status=${app.status}/${app.reviewStage}: ${String(
          (e as Error)?.message ?? e,
        )}`,
      );
    }
  }
}
