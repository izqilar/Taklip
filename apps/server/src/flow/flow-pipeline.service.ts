/**
 * 流转引擎（任务 T13 / T14 / T16 —— 对应文档 §9）。
 *
 * **单入口铁律**：任何写 `FlowTicket.status` 的路径都必须经过 `transition()`，
 * 控制器一律禁止直连 `update({ status })`。理由与既有 SETTLE 管线一致：
 * 分散写状态必然导致「找不到留痕」「并发覆盖」「UI 幻读」三类缺陷。
 *
 * 本服务保证（对应 §9.2 的十二步）：
 *   ① 定义按 kind 解析，某状态下哪些动作可用由共享内核裁定，服务端不硬编码跳转；
 *   ② 席位 / 辖区 / 载荷三类守卫在**事务外**完成（纯读，失败零副作用）；
 *   ③ 幂等短路 → 条件更新（含 version 与 signCursor 谓词）→ 留痕 → 绑定附件，均在同一事务；
 *   ④ 处于当前签署位的签署方若是最后一位 → 目标状态落到 SIGNED（§5.2 lastSignatoryTo）；
 *   ⑤ 通知投递在**事务外**，失败只写 notifyStatus，绝不回头毒化已提交的状态变更。
 *
 * 领域双写（§17.2）：由调用方通过 `domainSync` 回调在同一事务内执行，
 * 保证「工单态」与「领域真相」同时可见 —— 任一失败则整体回滚，不会出现半同步窗口。
 */
import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import type { Prisma } from '../../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import type { JwtUser } from '../common/types/jwt-user';
import {
  attachmentPolicyFor,
  isActionAvailable,
  isTerminalStatus,
  FLOW_DEFINITIONS,
  FLOW_REASON_CODES,
  TRANSITION_ACTIONS,
  availableActions,
  getFlowDef,
} from '@h5design/flow-core';
import type {
  FlowAction,
  FlowAttachmentCategory,
  FlowKind,
  FlowStatus,
  FlowTitleParams,
  Role,
} from '@h5design/flow-core';
import { sanitizeTitleParams } from '@h5design/flow-core';
import { authorizeSeats, currentSigner, validateSignOrder, type SeatParticipant } from './seats';
import { buildIdempotencyKey } from './idempotency';
import { pickFlowSnapshot } from './snapshot';
import { mergeFlowScope, viewPredicate } from './flow-scope';
import { flowConfig } from './flow.config';
import { FlowAssetService } from './flow-asset.service';
import { FlowMetricsService } from './flow-metrics.service';
import { resolveCounterpartRole } from './region-guard';
import { retryFlowCode, isUniqueViolation, DEFAULT_CODE_MAX_ATTEMPTS, buildFlowCode } from './flow-code';
import * as E from './flow-errors';

/** 每次转移可携带的附件项 */
export interface FlowAttachmentInput {
  assetId: string;
  category: FlowAttachmentCategory;
  label?: string | null;
}

/** §9.1 单入口入参 */
export interface FlowTransitionInput {
  ticketId: string;
  action: FlowAction;
  actor: JwtUser;
  reason?: string | null;
  reasonCode?: string | null;
  attachments?: FlowAttachmentInput[];
  /** UI 乐观并发：提供则必须等于 ticket.version，否则 409 */
  expectedVersion?: number;
  idempotencyKey?: string | null;
  /** REASSIGN 目标处理人 */
  handlerId?: string | null;
  /** CLOSE / VOID 的关闭原因（CLOSE 必填语义由 reason 承载，此列落 closedReason） */
  closedReason?: string | null;
  /** START_SIGNING / REOPEN 需要重排签署顺序时传入 */
  signers?: Array<{ userId: string; role: Role; signOrder: number }>;
  ip?: string | null;
  userAgent?: string | null;
  /** 仅系统定时器为真：允许触发 systemOnly 动作（EXPIRE） */
  system?: boolean;
  /** 复用外部事务（调用方负责提交） */
  tx?: Prisma.TransactionClient;
  /** §17.2 领域双写回调：与工单状态更新同事务 */
  domainSync?: (tx: Prisma.TransactionClient, ctx: DomainSyncContext) => Promise<DomainSyncResult | undefined>;
}

export interface DomainSyncContext {
  ticketId: string;
  kind: FlowKind;
  fromStatus: FlowStatus;
  toStatus: FlowStatus;
  action: FlowAction;
  bizId: string | null;
}

export interface DomainSyncResult {
  bizDomain: string;
  bizId: string;
  fromState: string;
  toState: string;
}

export interface FlowTransitionOutcome {
  duplicated: boolean;
  action: FlowAction;
  fromStatus: FlowStatus;
  toStatus: FlowStatus;
  ticket: {
    id: string;
    code: string;
    kind: FlowKind;
    status: FlowStatus;
    version: number;
    reviewRound: number;
    signCursor: number;
    availableActions: FlowAction[];
  };
  transition: { id: string; seq: number; createdAt: string };
  domainSync?: DomainSyncResult;
}

export interface CreateTicketInput {
  kind: FlowKind;
  title: string;
  /**
   * 系统生成标题的 i18n 模板键（可选）。仅供镜像单等「标题骨架由平台决定」的场景使用；
   * 用户自填的业务标题（模板名、作品名）不得设置，否则会被翻译成错误语义。
   */
  titleKey?: string | null;
  /** 模板插值参数（业务数据原值，见 @h5design/flow-core 的 FLOW_TITLE_PARAM_NAMES） */
  titleParams?: FlowTitleParams | null;
  summary?: string | null;
  actor: JwtUser;
  regionPath?: string | null;
  priority?: number;
  bizDomain?: string | null;
  bizId?: string | null;
  counterpartId?: string | null;
  counterpartRole?: Role | null;
  participants?: Array<{ userId: string; role: Role; seat: 'INITIATOR' | 'COUNTERPART' | 'OBSERVER'; signOrder?: number | null }>;
  attachments?: FlowAttachmentInput[];
  idempotencyKey?: string | null;
  /** 复用外部事务（领域双写场景：调用方负责提交；撞单号不重试，概率 ~1e-9） */
  tx?: Prisma.TransactionClient;
}

const MAX_REASON_LENGTH = flowConfig.maxReasonLength;

@Injectable()
export class FlowPipelineService {
  private readonly logger = new Logger('FlowPipeline');

  constructor(
    private readonly prisma: PrismaService,
    private readonly assets: FlowAssetService,
    private readonly metrics: FlowMetricsService,
  ) {}

  /* ══════════════ 建单（CREATE） ══════════════ */

  /**
   * 建单：先做跨域属性校验（角色 / 签署顺序合法性），再把
   * 「生成单号 + 建工单 + 落参与方 + CREATE 留痕」放进同一个事务。
   *
   * 单号采用「整事务重试」（§9.4）：每次尝试都是一个独立事务，撞 P2002 后重开新事务，
   * 而不是在已中毒的事务里重试 —— PG 中语句失败会污染所在事务，原地重试必然再失败。
   */
  async createTicket(input: CreateTicketInput): Promise<FlowTransitionOutcome> {
    const def = FLOW_DEFINITIONS[input.kind];
    if (!def.enabled) {
      throw E.badRequest('FLOW_INVALID_ACTION', `业务类型 ${input.kind} 暂未启用编排`);
    }
    if (!def.initiatorRole.includes(input.actor.role)) {
      throw E.roleForbidden(`角色 ${input.actor.role} 不能发起 ${def.label}`);
    }
    // 签署顺序若随建单传入，必须从 1 起连续递增（否则单据会卡死在 SIGNING 无人可签）
    const withOrder = (input.participants ?? []).filter((p) => p.signOrder != null);
    if (withOrder.length) {
      const orders = withOrder.sort((a, b) => (a.signOrder ?? 0) - (b.signOrder ?? 0));
      if (!orders.every((o, i) => o.signOrder === i + 1)) {
        throw E.badRequest('FLOW_INVALID_ACTION', '签署顺序必须从 1 起连续递增');
      }
    }

    const regionPath = input.regionPath ?? input.actor.regionPath ?? null;
    // §3.2 无代理商覆盖兜底：受理方角色集合含 AGENT 但该区域无在册代理商 → 升级 ADMIN
    const hasCoverage = def.counterpartRole.includes('AGENT')
      ? !!(regionPath && (await this.resolveAgentId(regionPath)))
      : true;
    const counterpart = resolveCounterpartRole(input.kind, 'DRAFT', hasCoverage);
    const counterpartRole = (input.counterpartRole ?? counterpart.counterpartRole) ?? null;
    const riskFlags: string[] = [...counterpart.riskFlags];

    /** 建单事务体：生成单号 + 建工单 + 落参与方 + CREATE 留痕，全部在 tx 内 */
    const createIn = async (
      tx: Prisma.TransactionClient,
      code: string,
      attempt: number,
    ): Promise<FlowTransitionOutcome> => {
      const ticket = await tx.flowTicket.create({
        data: {
          code,
          kind: input.kind,
          status: 'DRAFT',
          defVersion: def.defVersion,
          version: 1,
          title: input.title,
          // 标题多语言：仅接受 flow.* 命名空间下的模板键，防止业务标题被误当模板翻译
          titleKey: input.titleKey && input.titleKey.startsWith('flow.') ? input.titleKey : null,
          // Json? 列省略即不写，避免 null 在 Prisma 侧需要区分 DbNull / JsonNull
          ...(sanitizeTitleParams(input.titleParams)
            ? { titleParams: sanitizeTitleParams(input.titleParams) as Prisma.InputJsonValue }
            : {}),
          summary: input.summary ?? null,
          initiatorId: input.actor.id,
          initiatorRole: input.actor.role,
          counterpartRole,
          handlerId: input.counterpartId ?? null,
          regionPath,
          priority: input.priority ?? 0,
          bizDomain: input.bizDomain ?? null,
          bizId: input.bizId ?? null,
          riskFlags,
        },
      });

      const participants: Prisma.FlowParticipantCreateManyInput[] = [
        { ticketId: ticket.id, userId: input.actor.id, role: input.actor.role, seat: 'INITIATOR' },
        ...(input.counterpartId
          ? [
              {
                ticketId: ticket.id,
                userId: input.counterpartId,
                role: (input.participants?.find((p) => p.userId === input.counterpartId)?.role ??
                  counterpartRole) as Role,
                seat: 'COUNTERPART' as const,
                signOrder: null,
              },
            ]
          : []),
        ...(input.participants ?? [])
          .filter((p) => p.userId !== input.actor.id && p.userId !== input.counterpartId)
          .map((p) => ({
            ticketId: ticket.id,
            userId: p.userId,
            role: p.role,
            seat: p.seat,
            signOrder: p.signOrder ?? null,
          })),
      ];
      if (participants.length) await tx.flowParticipant.createMany({ data: participants });

      const attachments = input.attachments ?? [];
      if (attachments.length > flowConfig.maxAttachmentsPerTransition) {
        throw E.badRequest(
          'FLOW_ATTACHMENT_REQUIRED',
          `单次附件不得超过 ${flowConfig.maxAttachmentsPerTransition} 个`,
        );
      }
      // §14.1：CREATE 允许携带预上传附件，必须与单据同事务绑定，避免留下孤儿 Asset
      if (attachments.length) {
        await this.assets.assertBindable(tx, input.actor, attachments);
        await tx.flowAttachment.createMany({
          data: attachments.map((a) => ({
            ticketId: ticket.id,
            transitionId: null,
            assetId: a.assetId,
            ownerId: input.actor.id,
            ownerRole: input.actor.role,
            category: a.category,
            label: a.label ?? null,
          })),
        });
        await tx.asset.updateMany({
          where: { id: { in: attachments.map((a) => a.assetId) } },
          data: { status: 'ready', origin: 'flow' },
        });
      }

      const key = buildIdempotencyKey('CREATE', {
        ticketId: ticket.id,
        reviewRound: 0,
        signCursor: 0,
        actorId: input.actor.id,
        status: 'DRAFT',
      }, input.idempotencyKey);

      const snap = pickFlowSnapshot(ticket as unknown as Record<string, unknown>, {
        riskFlags,
      });
      const tr = await tx.flowTransition.create({
        data: {
          ticketId: ticket.id,
          seq: 1,
          fromStatus: 'DRAFT',
          toStatus: 'DRAFT',
          action: 'CREATE',
          actorId: input.actor.id,
          actorRole: input.actor.role,
          actorRegionPath: input.actor.regionPath ?? null,
          reason: null,
          reasonCode: null,
          attachmentIds: input.attachments?.map((a) => a.assetId) ?? [],
          snapshot: snap,
          idempotencyKey: key,
          notifyStatus: 'PENDING',
        },
      });
      this.logger.log(`建单 a=${attempt} ticket=${ticket.id} code=${code} kind=${input.kind}`);

      return {
        duplicated: false,
        action: 'CREATE' as FlowAction,
        fromStatus: 'DRAFT' as FlowStatus,
        toStatus: 'DRAFT' as FlowStatus,
        ticket: {
          id: ticket.id,
          code: ticket.code,
          kind: ticket.kind,
          status: ticket.status,
          version: ticket.version,
          reviewRound: 0,
          signCursor: 0,
          availableActions: this.actionsOf(def, ticket.status),
        },
        transition: { id: tr.id, seq: tr.seq, createdAt: tr.createdAt.toISOString() },
      };
    };

    // 外部事务（领域双写场景）：调用方拥有事务，不重试（撞号概率 ~1e-9，且重试需重启 tx）
    if (input.tx) {
      return createIn(input.tx, buildFlowCode(), 0);
    }

    return retryFlowCode(
      (code, attempt) => this.prisma.$transaction(async (tx) => createIn(tx, code, attempt)),
      DEFAULT_CODE_MAX_ATTEMPTS,
      () => this.logger.error(`单号生成耗尽 attempts=${DEFAULT_CODE_MAX_ATTEMPTS}`),
    ).catch((e) => {
      if (e instanceof Error && e.name === 'FlowCodeExhaustedError') {
        throw E.codeExhausted(DEFAULT_CODE_MAX_ATTEMPTS);
      }
      throw e;
    });
  }

  /* ══════════════ 单入口：transition ══════════════ */

  async transition(input: FlowTransitionInput): Promise<FlowTransitionOutcome> {
    const t0 = Date.now();
    /** 本次流转最终采用的幂等键；并发 P2002 兜底分支需要复用它回查 */
    let resolvedKey = '';
    const exec = async (outer?: Prisma.TransactionClient): Promise<FlowTransitionOutcome> => {
      /* ── ① 载入定义与工单（读侧即带作用域，越权直接 404） ── */
      const before = await (outer ?? this.prisma).flowTicket.findFirst({
        where: mergeFlowScope(input.actor, { id: input.ticketId }),
        include: { participants: true },
      });
      if (!before) throw E.ticketNotFound();

      // §5.5：在途工单一律按创建时钉住的 defVersion 解析定义，运行期改定义不得污染在途单
      const def = getFlowDef(before.kind, before.defVersion);
      if (!def.enabled) throw E.badRequest('FLOW_INVALID_ACTION', `业务类型 ${before.kind} 暂未启用编排`);
      // §相位4 镜像工单禁人工流转：mirrorOnly 工单的真相在领域侧，人工 transition 会造成
      // 投影与领域真相永久漂移且无回写修复路径（并可能误触资金闸门，如提现）。
      // 该守卫置于引擎层，覆盖 controller 与任何其它 transition 调用方；镜像服务自身走 createTicket +
      // 直写 flowTicket/flowTransition，不经此路径，不受影响。
      if (def.mirrorOnly) {
        throw E.roleForbidden(`业务类型 ${def.label} 为镜像工单，仅由领域管线驱动，禁止人工流转`);
      }

      /* ── ② 幂等短路（刻意排在守卫**之前**） ──
       * 理由：幂等要吸收的正是「同一请求被重放」。若先做动作可用性守卫，
       * 首次调用已把状态推进（如 IN_REVIEW→APPROVED），重试时该动作在新状态下已不合法，
       * 客户端会收到 400 FLOW_INVALID_ACTION —— 这与幂等语义自相矛盾（§15.1 FS2 要求第二次返回 duplicated=true）。
       * 因此：**同键重放必须由幂等拦截，不得落到守卫**。
       */
      const participantRows = this.toSeatParticipants(before.participants);
      const key = buildIdempotencyKey(
        input.action,
        {
          ticketId: before.id,
          reviewRound: before.reviewRound,
          signCursor: before.signCursor,
          actorId: input.actor.id,
          status: before.status,
          reasonCode: input.reasonCode,
        },
        input.idempotencyKey,
      );
      resolvedKey = key;
      const hit = await (outer ?? this.prisma).flowTransition.findFirst({
        where: { ticketId: before.id, idempotencyKey: key },
        select: { id: true, seq: true, toStatus: true, createdAt: true },
      });
      if (hit) {
        this.logger.log(`幂等命中 ticket=${before.id} action=${input.action} key=${key}`);
        this.metrics.incTransition(before.kind, input.action, 'success');
        return this.assembleOutcome({
          ticketId: before.id,
          kind: before.kind,
          action: input.action,
          fromStatus: before.status,
          toStatus: hit.toStatus,
          transitionId: hit.id,
          seq: hit.seq,
          createdAt: hit.createdAt,
          duplicated: true,
        });
      }

      /* ── ③ 动作可用性（共享内核裁定） ── */
      if (!isActionAvailable(def, input.action, before.status)) {
        if (isTerminalStatus(before.status) && input.action !== 'REOPEN') {
          throw E.terminalState(before.status);
        }
        throw E.invalidAction(input.action, before.status);
      }
      const meta = TRANSITION_ACTIONS[input.action];

      /* ── ③ systemOnly：EXPIRE 拒绝任何人工调用 ── */
      if (meta.systemOnly && !input.system) {
        throw E.roleForbidden(`动作 ${input.action} 仅允许系统定时器触发`);
      }

      /* ── ④ 席位 / 辖区守卫 ── */
      if (!meta.systemOnly) {
        const seats = this.toSeatParticipants(before.participants);
        const auth = authorizeSeats(input.action, {
          ticket: {
            id: before.id,
            kind: before.kind,
            status: before.status,
            initiatorId: before.initiatorId,
            initiatorRole: before.initiatorRole as Role,
            counterpartRole: before.counterpartRole as Role | null,
            handlerId: before.handlerId,
            regionPath: before.regionPath,
            signCursor: before.signCursor,
          },
          participants: seats,
          actor: { id: input.actor.id, role: input.actor.role, regionPath: input.actor.regionPath },
        });
        if (!auth.allowed) {
          if (auth.denCode === 'FLOW_REGION_FORBIDDEN') throw E.regionForbidden();
          if (auth.denCode === 'FLOW_SIGN_ORDER_CONFLICT') throw E.signOrderConflict(auth.message);
          throw E.roleForbidden(auth.message ?? '席位不匹配');
        }
        if (auth.audit) {
          this.logger.warn(
            `ADMIN 超席直通 ticket=${before.id} action=${input.action} actor=${input.actor.id}`,
          );
        }
      }

      /* ── ⑤ 载荷守卫：reason / reasonCode / 附件 ── */
      const reason = (input.reason ?? '').toString().trim() || null;
      if (meta.reasonRequired && !reason) throw E.reasonRequired(input.action);
      if (reason && reason.length > MAX_REASON_LENGTH) {
        throw E.badRequest('FLOW_REASON_REQUIRED', `原因不得超过 ${MAX_REASON_LENGTH} 字`);
      }
      if (input.reasonCode && !FLOW_REASON_CODES.includes(input.reasonCode as never)) {
        throw E.reasonCodeInvalid(input.reasonCode);
      }
      if (input.action === 'REQUEST_SUPPLEMENT' && !input.reasonCode) {
        throw E.reasonCodeInvalid('(缺失)');
      }
      if (input.action === 'DECLINE_SIGN') {
        // §5.1：拒签落到 REJECTED，用该码区分普通驳回
        input.reasonCode = input.reasonCode ?? 'DECLINED_TO_SIGN';
      }

      const policy = attachmentPolicyFor(def, input.action);
      const attachments = input.attachments ?? [];
      // 数量上限：防止单次转移塞入成百上千个 Asset id，撑爆快照与 attachmentIds 列
      if (attachments.length > flowConfig.maxAttachmentsPerTransition) {
        throw E.badRequest(
          'FLOW_ATTACHMENT_REQUIRED',
          `单次转移附件不得超过 ${flowConfig.maxAttachmentsPerTransition} 个`,
        );
      }
      if (policy === 'REQUIRED' && attachments.length === 0) {
        throw E.attachmentRequired(input.action);
      }
      if (policy === 'NONE' && attachments.length > 0) {
        throw E.badRequest('FLOW_ATTACHMENT_TYPE_INVALID', `动作 ${input.action} 不接受附件`);
      }

      /* ── ⑥ 乐观并发期望值 ── */
      if (input.expectedVersion !== undefined && input.expectedVersion !== before.version) {
        throw E.stateConflict('工单已被他人更新，请刷新后重试');
      }

      /* ── 幂等短路已前置到步骤 ②（重放必须优先于守卫），此处不再重复 ── */

      /* ── ⑧ 目标状态 / 签署位推进 ── */
      const signer = meta.seats.includes('SIGNATORY')
        ? currentSigner({ signCursor: before.signCursor }, participantRows)
        : null;
      const maxOrder = Math.max(
        0,
        ...participantRows.filter((p) => p.signOrder != null).map((p) => p.signOrder as number),
      );
      const isLastSignatory =
        input.action === 'SIGN' && !!signer && maxOrder > 0 && (signer.signOrder as number) === maxOrder;

      const target: FlowStatus =
        input.action === 'SIGN' && isLastSignatory
          ? (meta.lastSignatoryTo as FlowStatus)
          : (meta.to ?? before.status);

      const now = new Date();

      /* ── ⑨⑫ 同事务：条件更新 → 留痕 → 绑定 → 双写 ── */
      const runIn = async (tx: Prisma.TransactionClient): Promise<FlowTransitionOutcome> => {
        const where: Prisma.FlowTicketWhereInput = {
          id: before.id,
          status: before.status,
          ...(input.expectedVersion !== undefined ? { version: input.expectedVersion } : {}),
          ...(input.action === 'SIGN' ? { signCursor: before.signCursor } : {}),
        };
        const data: Prisma.FlowTicketUpdateManyMutationInput = {
          status: target,
          version: { increment: 1 },
          stageEnteredAt: now,
        };
        if (input.action === 'REASSIGN') data.handlerId = input.handlerId ?? null;
        if (input.action === 'CLAIM') data.handlerId = input.actor.id;
        if (input.action === 'RESUME_REVIEW') data.reviewRound = { increment: 1 };
        if (input.action === 'SIGN' && !isLastSignatory) data.signCursor = { increment: 1 };
        if (input.action === 'EXPIRE') data.closedReason = 'EXPIRED';
        if (input.action === 'CLOSE') data.closedReason = input.closedReason ?? 'ADMIN_CLOSED';
        if (input.action === 'REOPEN') data.closedReason = null;

        const upd = await tx.flowTicket.updateMany({ where, data });
        if (upd.count === 0) throw E.stateConflict();

        // REASSIGN / START_SIGNING 可能重排签署方。注意 `@@unique([ticketId, userId])`：
        // 受理方本人常常同时是签署方（如 ADMIN 一审通过后代表平台签字），
        // 直接 createMany 会撞唯一约束 → 必须 upsert 改写其 seat/signOrder。
        if (input.signers?.length) {
          const ok = validateSignOrder(
            input.signers.map((s) => ({
              userId: s.userId,
              role: s.role,
              seat: 'SIGNATORY' as const,
              signOrder: s.signOrder,
            })),
          );
          if (!ok) throw E.badRequest('FLOW_INVALID_ACTION', '签署顺序必须从 1 起连续递增');
          await tx.flowParticipant.deleteMany({ where: { ticketId: before.id, seat: 'SIGNATORY' } });
          for (const s of input.signers) {
            await tx.flowParticipant.upsert({
              where: { ticketId_userId: { ticketId: before.id, userId: s.userId } },
              create: {
                ticketId: before.id,
                userId: s.userId,
                role: s.role,
                seat: 'SIGNATORY',
                signOrder: s.signOrder,
              },
              update: { seat: 'SIGNATORY', signOrder: s.signOrder, role: s.role },
            });
          }
          // 重排签署方后游标必须归零，否则 SIGN 会从旧的 signCursor 继续，出现越位签发
          await tx.flowTicket.update({ where: { id: before.id }, data: { signCursor: 0 } });
        }

        const after = await tx.flowTicket.findUnique({ where: { id: before.id } });
        if (!after) throw E.ticketNotFound();

        const seq = (await tx.flowTransition.count({ where: { ticketId: before.id } })) + 1;
        const snapshot = pickFlowSnapshot(after as unknown as Record<string, unknown>, {
          // §8.6：reasonCode 写入快照便于回放「当时为什么被驳回」
          lastReasonCode: input.reasonCode ?? null,
        });

        const tr = await tx.flowTransition.create({
          data: {
            ticketId: before.id,
            seq,
            fromStatus: before.status,
            toStatus: after.status,
            action: input.action,
            actorId: input.actor.id,
            actorRole: input.actor.role,
            actorRegionPath: input.actor.regionPath ?? null,
            reason,
            reasonCode: input.reasonCode ?? null,
            attachmentIds: attachments.map((a) => a.assetId),
            snapshot,
            idempotencyKey: key,
            notifyStatus: 'PENDING',
          },
        });

        // ⑩ 附件绑定（所有权与非重复绑定校验）
        if (attachments.length) {
          // 所有权 / 未绑定 / 类别体积 —— 必须在事务内校验，否则并发下会出现重复绑定
          await this.assets.assertBindable(tx, input.actor, attachments);
          await tx.flowAttachment.createMany({
            data: attachments.map((a) => ({
              ticketId: before.id,
              transitionId: tr.id,
              assetId: a.assetId,
              ownerId: input.actor.id,
              ownerRole: input.actor.role,
              category: a.category,
              label: a.label ?? null,
            })),
          });
          await tx.asset.updateMany({
            where: { id: { in: attachments.map((a) => a.assetId) } },
            data: { status: 'ready', origin: 'flow' },
          });
        }

        // ⑩ SIGN 签署证据（append-only；DB 唯一约束兜底防重复签署）
        if (input.action === 'SIGN' && signer) {
          const hash = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
          try {
            await tx.flowSignRecord.create({
              data: {
                ticketId: before.id,
                transitionId: tr.id,
                signerId: signer.userId,
                signerRole: signer.role,
                order: signer.signOrder as number,
                contentHash: hash,
                assetId: attachments[0]?.assetId ?? null,
                method: 'PLATFORM_CONFIRM',
                ip: input.ip ?? null,
                userAgent: input.userAgent ?? null,
              },
            });
          } catch (e) {
            if (isUniqueViolation(e)) throw E.alreadySigned();
            throw e;
          }
        }

        // ⑫ 领域双写（§17.2）：任一失败 → 连同工单状态整体回滚
        let domainSync: DomainSyncResult | undefined;
        if (input.domainSync) {
          domainSync = await input.domainSync(tx, {
            ticketId: before.id,
            kind: before.kind,
            fromStatus: before.status,
            toStatus: after.status,
            action: input.action,
            bizId: before.bizId,
          });
        }

        // §16.2 结构化日志：关键节点带齐可观测字段（禁打附件内容 / 证件号）
        const durationMs = Date.now() - t0;
        this.logger.log(
          JSON.stringify({
            event: 'flow.transition',
            ticketId: before.id,
            code: after.code,
            kind: before.kind,
            action: input.action,
            actorId: input.actor.id,
            actorRole: input.actor.role,
            from: before.status,
            to: after.status,
            round: before.reviewRound,
            version: after.version,
            durationMs,
            idempotencyHit: false,
            domainSync: domainSync ? 'synced' : 'none',
          }),
        );
        this.metrics.incTransition(before.kind, input.action, 'success');
        this.metrics.observeDuration(before.kind, input.action, durationMs);

        const outcome: FlowTransitionOutcome = {
          duplicated: false,
          action: input.action,
          fromStatus: before.status,
          toStatus: after.status,
          ticket: {
            id: after.id,
            code: after.code,
            kind: after.kind,
            status: after.status,
            version: after.version,
            reviewRound: after.reviewRound,
            signCursor: after.signCursor,
            availableActions: this.actionsOf(def, after.status),
          },
          transition: { id: tr.id, seq: tr.seq, createdAt: tr.createdAt.toISOString() },
          ...(domainSync ? { domainSync } : {}),
        };
        return outcome;
      };

      return outer ? runIn(outer) : this.prisma.$transaction((tx) => runIn(tx));
    };

    try {
      return await exec(input.tx);
    } catch (e: unknown) {
      // ⑫ 幂等并发：两条请求几乎同时通过 ⑦ 的查询，唯一索引挡住后一条 → 视为命中
      if (isUniqueViolation(e) && resolvedKey) {
        const existed = await this.prisma.flowTransition.findFirst({
          where: { ticketId: input.ticketId, idempotencyKey: resolvedKey },
          select: { id: true, seq: true, toStatus: true, createdAt: true },
        });
        if (existed) {
          this.logger.log(`幂等并发命中 ticket=${input.ticketId} key=${resolvedKey}`);
          const t = await this.prisma.flowTicket.findUnique({ where: { id: input.ticketId } });
          if (!t) throw E.ticketNotFound();
          this.metrics.incTransition(t.kind, input.action, 'success');
          return this.assembleOutcome({
            ticketId: input.ticketId,
            kind: t.kind,
            action: input.action,
            fromStatus: existed.toStatus,
            toStatus: existed.toStatus,
            transitionId: existed.id,
            seq: existed.seq,
            createdAt: existed.createdAt,
            duplicated: true,
          });
        }
      }
      // 守卫拒绝（400/403/409）计入指标，便于观测流转健康度（§16.1）
      const httpEx = e as { status?: number; getResponse?: () => unknown };
      const status = httpEx?.status;
      if (status === 400 || status === 403 || status === 409) {
        const tk = await this.prisma.flowTicket.findUnique({
          where: { id: input.ticketId },
          select: { kind: true },
        }).catch(() => null);
        if (tk) {
          const result = status === 409 ? '409' : status === 403 ? '403' : '400';
          this.metrics.incTransition(tk.kind, input.action, result as '409' | '403' | '400');
        }
      }
      throw e;
    }
  }

  /* ══════════════ 查询辅助 ══════════════ */

  /** 列表（带资源级作用域 + 三视图谓词，§10.1 / §14.3 view） */
  async listTickets(
    actor: JwtUser,
    where: Prisma.FlowTicketWhereInput = {},
    take = flowConfig.defaultPageSize,
    orderBy: Prisma.FlowTicketOrderByWithRelationInput = { updatedAt: 'desc' },
    view: 'initiated' | 'handled' | 'watch' = 'initiated',
  ) {
    const scope = mergeFlowScope(actor, where);
    const viewWhere = viewPredicate(actor, view);
    // 三视图与资源作用域必须同时生效：先按 view 收窄口径，再叠加可见性作用域
    const finalWhere: Prisma.FlowTicketWhereInput = { AND: [scope, viewWhere] };
    return this.prisma.flowTicket.findMany({
      where: finalWhere,
      orderBy,
      take: Math.min(Math.max(take, 1), flowConfig.maxPageSize),
    });
  }

  /**
   * 催办（§14.1）：写 `remindedAt` 并受冷却约束。
   * 刻意**不走 transition** —— 催办不改变业务状态，若塞进状态机就会产生一条无意义的历史，
   * 把「谁真的推进了单据」淹没在一堆提醒噪声里。
   */
  async remindTicket(actor: JwtUser, ticketId: string): Promise<{ ticketId: string; remindedAt: string }> {
    const t = await this.prisma.flowTicket.findFirst({
      where: mergeFlowScope(actor, { id: ticketId }),
      select: { id: true, remindedAt: true },
    });
    if (!t) throw E.ticketNotFound();
    const cooldownMs = flowConfig.remindCooldownHours * 3600_000;
    if (t.remindedAt && Date.now() - t.remindedAt.getTime() < cooldownMs) {
      throw E.remindCooldown(flowConfig.remindCooldownHours);
    }
    const updated = await this.prisma.flowTicket.update({
      where: { id: ticketId },
      data: { remindedAt: new Date() },
    });
    return { ticketId, remindedAt: (updated.remindedAt as Date).toISOString() };
  }

  /** 详情（含时间线与参与方）；不可见一律 404 */
  async getTicket(actor: JwtUser, id: string) {
    const ticket = await this.prisma.flowTicket.findFirst({
      where: mergeFlowScope(actor, { id }),
      include: {
        participants: true,
        transitions: { orderBy: { seq: 'asc' }, take: 200 },
        attachments: true,
        signRecords: { orderBy: { order: 'asc' } },
      },
    });
    if (!ticket) throw E.ticketNotFound();
    const def = getFlowDef(ticket.kind, ticket.defVersion);
    // mirrorOnly 一并下发：前端据此渲染「领域投影 · 只读，请到领域页操作」的说明，
    // 而不是仅仅因为没有按钮就让用户以为功能坏了（bizDomain 已在全字段返回中）。
    return {
      ...ticket,
      mirrorOnly: !!def.mirrorOnly,
      availableActions: this.actionsOf(def, ticket.status),
    };
  }

  /* ══════════════ 私有辅助 ══════════════ */

  /**
   * 可用动作的唯一出口：镜像工单（mirrorOnly）恒为空。
   *
   * 理由与 transition 的 mirrorOnly 守卫同源——镜像单由领域管线驱动，人工流转会造成
   * 投影与领域真相永久漂移且无回写修复路径；既然不允许操作，就不该把按钮渲染出来。
   */
  private actionsOf(def: ReturnType<typeof getFlowDef>, status: FlowStatus) {
    return def.mirrorOnly ? [] : availableActions(def, status);
  }


  private toSeatParticipants(
    rows: Array<{ userId: string; role: string; seat: string; signOrder: number | null }>,
  ): SeatParticipant[] {
    return rows.map((r) => ({
      userId: r.userId,
      role: r.role as Role,
      seat: r.seat as SeatParticipant['seat'],
      signOrder: r.signOrder,
    }));
  }

  /**
   * 装配返回值：**一律回读工单真实当前值**，不复用进入事务时的快照。
   * 幂等命中等分支下如果拿旧值拼包，前端会据此渲染出错误的可用动作集（UI 幻读）。
   */
  private async assembleOutcome(p: {
    ticketId: string;
    kind: FlowKind;
    action: FlowAction;
    fromStatus: FlowStatus;
    toStatus: FlowStatus;
    transitionId: string;
    seq: number;
    createdAt: Date;
    duplicated: boolean;
  }): Promise<FlowTransitionOutcome> {
    const ticket = await this.prisma.flowTicket.findUnique({ where: { id: p.ticketId } });
    if (!ticket) throw E.ticketNotFound();
    const def = getFlowDef(ticket.kind, ticket.defVersion);
    return {
      duplicated: p.duplicated,
      action: p.action,
      fromStatus: p.fromStatus,
      toStatus: p.toStatus,
      ticket: {
        id: ticket.id,
        code: ticket.code,
        kind: ticket.kind,
        status: ticket.status,
        version: ticket.version,
        reviewRound: ticket.reviewRound,
        signCursor: ticket.signCursor,
        availableActions: this.actionsOf(def, ticket.status),
      },
      transition: { id: p.transitionId, seq: p.seq, createdAt: p.createdAt.toISOString() },
    };
  }

  /**
   * 最长前缀匹配受管代理商（§3.2 无覆盖兜底的判定来源）。
   * TODO(T26)：接入归属解析缓存（对齐 qualification 的 agent-resolution.cache），
   * 目前代理商量小、且仅建单时调用一次，全表扫可接受。
   */
  private async resolveAgentId(regionPath: string): Promise<string | null> {
    const agents = await this.prisma.user.findMany({
      where: { role: 'AGENT', status: 'ACTIVE', regionPath: { not: null } },
      select: { id: true, regionPath: true },
    });
    const hit = agents
      .filter((a) => a.regionPath && (regionPath === a.regionPath || regionPath.startsWith(`${a.regionPath}/`)))
      .sort((a, b) => (b.regionPath?.length ?? 0) - (a.regionPath?.length ?? 0))[0];
    return hit?.id ?? null;
  }

  /**
   * §3.2 对外暴露的覆盖判定（与建单内 `resolveAgentId` 同源）。
   * 供定时重扫（FS14 常态化）复用，避免两套判定逻辑漂移。
   */
  async agentCovers(regionPath: string | null): Promise<boolean> {
    return !!(regionPath && (await this.resolveAgentId(regionPath)));
  }
}
