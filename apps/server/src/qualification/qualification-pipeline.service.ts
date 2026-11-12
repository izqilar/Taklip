import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '../../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import {
  actionMeta,
  composeResultNotice,
  computeProgress,
  resolveInterruptedStage,
  riskFlagMeta,
  suggestByFlags,
  ACTION_CODES,
  UPPER_REVIEW_ACTIONS,
} from '@h5design/qualification';
import type {
  ActorRole,
  PipelineStage,
  QualificationStatus,
  RiskFlagItem,
  RiskLevel,
  SettleStatus,
  TransitionAction,
} from '@h5design/qualification';
import { buildApplicationCode, qualificationConfig as cfg } from './qualification.config';
import { QualificationOperationalConfigService } from './qualification-operational-config.service';
import { QualificationFlowMirrorService } from './qualification-flow-mirror.service';
import {
  configureAgentResolutionCache,
  invalidateAgentResolution,
  readAgentResolution,
  writeAgentResolution,
} from './agent-resolution.cache';

// 用配置项初始化归属解析缓存（TTL / 容量），仅加载时执行一次
configureAgentResolutionCache({
  ttlMs: cfg.agentResolutionCacheTtlMs,
  maxEntries: cfg.agentResolutionCacheMax,
});

/** 申请单实体（管线内部使用的精简形状） */
export interface ApplicationLike {
  id: string;
  userId: string;
  kind: string;
  status: string;
  settleStatus?: string | null;
  materialSubmittedAt?: Date | string | null;
  stageEnteredAt?: Date | string | null;
  settledAt?: Date | string | null;
  createdAt?: Date | string;
  [k: string]: unknown;
}

/** 阶段校验落库项 */
export interface StageCheckInput {
  stage: PipelineStage;
  itemCode: string;
  passed: boolean;
  level: RiskLevel;
  detail?: string | null;
}

export interface TransitionInput {
  applicationId: string;
  action: TransitionAction;
  actor: { id: string; role: ActorRole; name?: string | null };
  /** 原因 / 审核意见 / 整改要求（驳回与打回必填） */
  reason?: string | null;
  /** 期望的当前状态（条件更新守卫）；缺省取动作表的 from */
  expectStatus?: QualificationStatus | QualificationStatus[];
  /** 目标状态；缺省取动作表的 to；自环动作留空 */
  toStatus?: QualificationStatus;
  /** 同事务附加更新字段 */
  data?: Prisma.QualificationApplicationUncheckedUpdateManyInput;
  /** 同事务落库的阶段校验结果 */
  stageChecks?: StageCheckInput[];
  /** 是否重置环节计时器（自环的催办 / 超时升级传 false） */
  resetStageTimer?: boolean;
  /** 复用外部事务（保证「状态更新 + 资格落地」原子） */
  tx?: Prisma.TransactionClient;
  /** 幂等键；重复提交直接复用既有流转记录 */
  idempotencyKey?: string;
  /** 附加到快照的字段 */
  snapshotExtra?: Record<string, unknown>;
}

export interface TransitionOutcome {
  /** true = 命中幂等键，未重复执行 */
  duplicated: boolean;
  transitionId: string;
  applicationId: string;
  fromStatus: string;
  toStatus: string;
  action: TransitionAction;
  createdAt: Date;
}

const SNAPSHOT_FIELDS = [
  'status',
  'kind',
  'serviceScopes',
  'regionPath',
  'regionLabel',
  'applicantName',
  'certType',
  'certNo',
  'certExpire',
  'certLongTerm',
  'materialSubmittedAt',
  'riskFlags',
  'settleStatus',
  'settleError',
  'reviewNote',
  'resubmitOfId',
] as const;

function pickSnapshot(
  app: Record<string, unknown>,
  extra?: Record<string, unknown>,
): Prisma.InputJsonValue {
  const snap: Record<string, unknown> = {};
  for (const f of SNAPSHOT_FIELDS) {
    const v = app[f];
    snap[f] = v instanceof Date ? v.toISOString() : (v ?? null);
  }
  // JSON 往返一次：既满足 Prisma 的 InputJsonValue 类型，也剔除不可序列化的值
  return JSON.parse(JSON.stringify({ ...snap, ...(extra ?? {}) })) as Prisma.InputJsonValue;
}

/**
 * 入驻 / 升级管线服务 —— **状态流转的唯一入口**。
 *
 * 收敛前的问题：三个控制器各自 `prisma.qualificationApplication.update({ data: { status } })`，
 * 无守卫、无留痕、无幂等，终审落地与状态更新还跨了两个非原子写。
 * 收敛后所有写 status 的路径都必须经过 `transition()`，由本服务统一保证：
 *   I2 流转必须留痕（同事务）  I8 全程可追溯（快照）
 *   I11 幂等（幂等键唯一索引）  并发安全（条件更新零命中 = 409）
 */
@Injectable()
export class QualificationPipelineService {
  private readonly logger = new Logger('QualificationPipeline');

  constructor(
    private readonly prisma: PrismaService,
    private readonly ops: QualificationOperationalConfigService,
    private readonly flowMirror: QualificationFlowMirrorService,
  ) {}

  /* ══════════════ 流转核心 ══════════════ */

  /**
   * 执行一次状态流转。
   *
   * 事务边界：整个「条件更新 → 落流转记录 → 落阶段校验」在**同一个事务**内完成；
   * 若调用方传入 `tx`，则复用调用方事务（终审需要「状态更新 + 资格落地」原子）。
   */
  async transition(input: TransitionInput): Promise<TransitionOutcome> {
    const meta = actionMeta(input.action);
    const t0 = Date.now();
    if (!meta) {
      this.logger.warn(`未知流转动作 action=${input.action} app=${input.applicationId}`);
      throw new BadRequestException(`未知的流转动作：${input.action}`);
    }
    if (!meta.allowedRoles.includes(input.actor.role)) {
      throw new BadRequestException(`角色 ${input.actor.role} 无权执行 ${input.action}`);
    }
    const reason = (input.reason ?? '').toString().trim() || null;
    if (meta.reasonRequired && !reason) {
      throw new BadRequestException(this.reasonRequiredMessage(input.action));
    }
    if (reason && reason.length > cfg.maxNoteLength) {
      throw new BadRequestException(`审核意见不得超过 ${cfg.maxNoteLength} 字`);
    }

    const expect = toArray(input.expectStatus ?? (meta.from as readonly string[]));
    const to = input.toStatus ?? (meta.to === '*' ? null : (meta.to as QualificationStatus));

    const exec = async (db: Prisma.TransactionClient): Promise<TransitionOutcome> => {
      // ① 幂等短路：同一申请 + 同一幂等键只执行一次
      if (input.idempotencyKey) {
        const existed = await db.qualificationTransition.findFirst({
          where: { applicationId: input.applicationId, idempotencyKey: input.idempotencyKey },
          select: { id: true, fromStatus: true, toStatus: true, createdAt: true },
        });
        if (existed) {
          this.logger.log(
            `幂等命中 app=${input.applicationId} action=${input.action} key=${input.idempotencyKey}`,
          );
          return {
            duplicated: true,
            transitionId: existed.id,
            applicationId: input.applicationId,
            fromStatus: existed.fromStatus,
            toStatus: existed.toStatus,
            action: input.action,
            createdAt: existed.createdAt,
          };
        }
      }

      const before = await db.qualificationApplication.findUnique({
        where: { id: input.applicationId },
      });
      if (!before) throw new NotFoundException('申请不存在');

      // ② 条件更新（并发安全）：期望状态不匹配 → 零命中 → 409
      const data: Prisma.QualificationApplicationUncheckedUpdateManyInput = {
        ...(input.data ?? {}),
        ...(to ? { status: to } : {}),
        ...(input.resetStageTimer === false ? {} : { stageEnteredAt: new Date() }),
      };
      const hasData = Object.keys(data).length > 0;
      if (hasData) {
        const res = await db.qualificationApplication.updateMany({
          where: { id: input.applicationId, status: { in: [...expect] } },
          data,
        });
        if (res.count === 0) {
          this.logger.warn(
            `状态守卫拦截 app=${input.applicationId} action=${input.action} 当前=${before.status} 期望=${expect.join('|')}`,
          );
          throw new ConflictException('申请状态已变更，请刷新后重试');
        }
      } else if (!expect.includes('*') && !expect.includes(before.status)) {
        throw new ConflictException('申请状态已变更，请刷新后重试');
      }

      // ③ 读取流转后的行，构造快照
      const after = await db.qualificationApplication.findUnique({
        where: { id: input.applicationId },
      });
      if (!after) throw new NotFoundException('申请不存在');

      let transitionId = '';
      try {
        const tr = await db.qualificationTransition.create({
          data: {
            applicationId: input.applicationId,
            fromStatus: before.status,
            toStatus: after.status,
            action: input.action,
            actorId: input.actor.id || 'system',
            actorRole: input.actor.role,
            actorName: input.actor.name ?? null,
            reason,
            snapshot: pickSnapshot(after as unknown as Record<string, unknown>, input.snapshotExtra),
            ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
          },
          select: { id: true, createdAt: true },
        });
        transitionId = tr.id;
        // ④ 阶段校验结果（可选，同事务）
        if (input.stageChecks?.length) {
          await db.qualificationStageCheck.createMany({
            data: input.stageChecks.map((c) => ({
              applicationId: input.applicationId,
              stage: c.stage,
              itemCode: c.itemCode,
              passed: c.passed,
              level: c.level,
              detail: c.detail ?? null,
            })),
          });
        }
        this.logger.log(
          `流转成功 app=${input.applicationId} ${before.status}→${after.status} action=${input.action} actor=${input.actor.id}(${input.actor.role}) 耗时=${Date.now() - t0}ms`,
        );
        // 镜像投影到流转中心（同事务，失败隔离：mirror 内部 catch 仅 log，绝不回滚领域）
        await this.flowMirror.mirror(
          db,
          {
            id: input.applicationId,
            userId: after.userId,
            kind: 'ROLE_UPGRADE',
            status: after.status,
            regionPath: after.regionPath ?? null,
            code: after.code ?? null,
            initiatorRole: 'USER',
          },
          {
            id: input.actor.id,
            role: input.actor.role,
            name: input.actor.name ?? null,
            regionPath: (input.actor as { regionPath?: string | null }).regionPath ?? null,
          },
        );
        return {
          duplicated: false,
          transitionId,
          applicationId: input.applicationId,
          fromStatus: before.status,
          toStatus: after.status,
          action: input.action,
          createdAt: tr.createdAt,
        };
      } catch (e: any) {
        // 幂等键并发冲突：两个请求同时通过①的查询进入创建阶段，
        // 唯一索引挡住后一个 —— 视为幂等命中而非错误。
        if (input.idempotencyKey && this.isUniqueViolation(e)) {
          const existed = await db.qualificationTransition.findFirst({
            where: { applicationId: input.applicationId, idempotencyKey: input.idempotencyKey },
            select: { id: true, fromStatus: true, toStatus: true, createdAt: true },
          });
          if (existed) {
            this.logger.log(`幂等并发命中 app=${input.applicationId} key=${input.idempotencyKey}`);
            return {
              duplicated: true,
              transitionId: existed.id,
              applicationId: input.applicationId,
              fromStatus: existed.fromStatus,
              toStatus: existed.toStatus,
              action: input.action,
              createdAt: existed.createdAt,
            };
          }
        }
        throw e;
      }
    };

    return input.tx ? exec(input.tx) : this.prisma.$transaction((db) => exec(db));
  }

  private reasonRequiredMessage(action: TransitionAction): string {
    if (action === 'FINAL_REVIEW_RETURN') return '请填写打回原因（整改要求）';
    if (action === 'SETTLE_FAILED') return '落地失败原因缺失（系统错误）';
    return '请填写驳回原因';
  }

  private isUniqueViolation(e: unknown): boolean {
    const code = (e as { code?: string })?.code;
    return code === 'P2002' || /Unique constraint/i.test(String((e as Error)?.message ?? ''));
  }

  /* ══════════════ 查询与装配 ══════════════ */

  /**
   * 申请单号：缺失时按创建时间生成并回填（幂等：同一 id 结果恒定）。
   *
   * @param db 可选的事务 client —— **在事务内调用时必须传入**，
   *   否则用外部连接去更新一条「本事务尚未提交」的记录会报 RecordNotFound。
   */
  async ensureCode(
    app: { id: string; code?: string | null; createdAt?: Date | string },
    db?: Prisma.TransactionClient,
  ): Promise<string> {
    if (app.code) return app.code;
    const client = db ?? this.prisma;
    const code = buildApplicationCode(cfg.codePrefix, app.id, toDate(app.createdAt));
    try {
      await client.qualificationApplication.update({ where: { id: app.id }, data: { code } });
    } catch (e) {
      // 唯一冲突（极端：尾 4 位撞号）→ 追加随机位重试一次
      if (this.isUniqueViolation(e)) {
        const alt = `${code.slice(0, -1)}${Math.floor(Math.random() * 36).toString(36).toUpperCase()}`;
        await client.qualificationApplication.update({ where: { id: app.id }, data: { code: alt } });
        return alt;
      }
      throw e;
    }
    return code;
  }

  /** 流转历史（按时间正序） */
  async listTransitions(applicationId: string, take = 100) {
    return this.prisma.qualificationTransition.findMany({
      where: { applicationId },
      orderBy: { createdAt: 'asc' },
      take: Math.min(Math.max(take, 1), 500),
    });
  }

  /** 阶段校验结果（按 stage 分组前的平铺列表） */
  async listStageChecks(applicationId: string) {
    return this.prisma.qualificationStageCheck.findMany({
      where: { applicationId },
      orderBy: { checkedAt: 'desc' },
      take: 200,
    });
  }

  /**
   * 详情装配：把「申请单 + 流转记录 + 阶段校验 + 进度」拼成双端同构的响应体。
   * 双端都用这一个方法，杜绝「同一状态两端算出的进度不一致」。
   */
  async assemble(
    app: ApplicationLike,
    opts: {
      includeTransitions?: boolean;
      includeStageChecks?: boolean;
      /** 申请端脱敏：不下发审核人手机号等（当前只下发姓名快照，故仅控制是否下发快照） */
      sanitize?: boolean;
      /**
       * 单号缺失时是否落库回填。
       * 列表接口传 false：只计算展示值，避免列表请求产生 N 次写（性能）。
       */
      persistCode?: boolean;
      historyCount?: number | null;
      reviewerNames?: { first?: string | null; final?: string | null };
    } = {},
  ) {
    const {
      includeTransitions = true,
      includeStageChecks = true,
      sanitize = false,
      persistCode = true,
    } = opts;
    const [transitions, stageChecks] = await Promise.all([
      includeTransitions ? this.listTransitions(app.id) : Promise.resolve([]),
      includeStageChecks ? this.listStageChecks(app.id) : Promise.resolve([]),
    ]);

    const stageTimes: Partial<Record<PipelineStage, string | null>> = {};
    const stageActors: Partial<Record<PipelineStage, string | null>> = {};
    const byAction = (...actions: TransitionAction[]) =>
      [...transitions].reverse().find((t) => actions.includes(t.action as TransitionAction));

    const tSubmit = byAction('SUBMIT', 'RESUBMIT');
    if (tSubmit) {
      stageTimes.SUBMIT = tSubmit.createdAt.toISOString();
      stageActors.SUBMIT = tSubmit.actorName ?? null;
    }
    const tFirst = byAction('FIRST_REVIEW_PASS', 'FIRST_REVIEW_REJECT');
    if (tFirst) {
      stageTimes.FIRST_REVIEW = tFirst.createdAt.toISOString();
      stageActors.FIRST_REVIEW = tFirst.actorName ?? null;
    }
    const tMat = byAction('MATERIAL_SUBMIT');
    if (tMat) {
      stageTimes.MATERIAL = tMat.createdAt.toISOString();
      stageActors.MATERIAL = tMat.actorName ?? null;
    }
    const tFinal = byAction('FINAL_REVIEW_PASS', 'FINAL_REVIEW_REJECT');
    if (tFinal) {
      stageTimes.FINAL_REVIEW = tFinal.createdAt.toISOString();
      stageActors.FINAL_REVIEW = tFinal.actorName ?? null;
    }
    if (app.settledAt) stageTimes.SETTLE = toDate(app.settledAt)?.toISOString() ?? null;

    const last = transitions.length ? transitions[transitions.length - 1] : null;
    const progress = computeProgress({
      status: app.status,
      materialSubmittedAt: app.materialSubmittedAt ?? null,
      settleStatus: (app.settleStatus ?? 'NONE') as SettleStatus,
      stageEnteredAt: app.stageEnteredAt ?? app.createdAt ?? null,
      stageTimes,
      stageActors,
      interruptedStage: last ? resolveInterruptedStage(last.fromStatus) : null,
      slaOverride: (await this.ops.getEffective()).slaHours,
    });

    const code = app.code
      ? String(app.code)
      : persistCode
        ? await this.ensureCode(app as never)
        : buildApplicationCode(cfg.codePrefix, app.id, toDate(app.createdAt));

    // 提交时身份快照：升级后账户中心聚合视图据此区分「以何种身份发起」，
    // 字段由 T2 迁移落地（applicantRoleAtSubmission）；未落地前安全回退为 null，不阻断装配。
    const applicantRoleAtSubmission =
      (app as Record<string, unknown>).applicantRoleAtSubmission != null
        ? String((app as Record<string, unknown>).applicantRoleAtSubmission)
        : null;
    // 能力位：前端显隐一律以 capabilities 驱动，禁止前端硬编码 role 判断（设计铁律 §3.4）。
    // 当前账户中心聚合视图下，本人对其全部申请恒可查看历史；补料 / 降级等能力位后续阶段补足。
    const capabilities = {
      canViewHistory: true,
    };

    // 「主体资质材料」⊕「身份认证资料」单一数据源：详情展示恒以 User 表为真相源。
    // 申请单材料列只保留「提交时刻审计快照」（审核留痕 / 证件唯一性预检），不作为展示数据源；
    // 用户在「账户详情」修改身份资料后，资格申请详情立即呈现同一份值，杜绝两处不一致。
    // 列表接口（includeTransitions=false）无需材料字段，跳过查询避免 N+1。
    let identityView: Record<string, unknown> = {};
    if (includeTransitions) {
      const ownerId = (app as Record<string, unknown>).userId as string | undefined;
      const owner = ownerId
        ? await this.prisma.user.findUnique({
            where: { id: ownerId },
            select: {
              realName: true,
              phone: true,
              gender: true,
              nation: true,
              idCard: true,
              idCardAddress: true,
              idCardExpire: true,
              idCardLongTerm: true,
              idCardFront: true,
              idCardBack: true,
            },
          })
        : null;
      // 老账号可能完全没建过身份资料：此时保留申请单历史快照，避免展示突然变空
      const hasIdentity =
        !!owner &&
        !!(owner.realName || owner.idCard || owner.idCardFront || owner.idCardBack || owner.idCardExpire);
      if (hasIdentity && owner) {
        identityView = {
          applicantName: owner.realName ?? null,
          phone: owner.phone ?? null,
          certNo: owner.idCard ?? null,
          certExpire: owner.idCardExpire ?? null,
          certLongTerm: owner.idCardLongTerm ?? false,
          idCardFront: owner.idCardFront ?? null,
          idCardBack: owner.idCardBack ?? null,
          gender: owner.gender ?? null,
          nation: owner.nation ?? null,
          idCardAddress: owner.idCardAddress ?? null,
        };
      }
    }

    return {
      ...app,
      ...identityView,
      code,
      progress,
      stages: progress.steps,
      transitions: transitions.map((t) => ({
        id: t.id,
        applicationId: t.applicationId,
        fromStatus: t.fromStatus,
        toStatus: t.toStatus,
        action: t.action,
        actorId: t.actorId,
        actorRole: t.actorRole,
        actorName: t.actorName ?? null,
        reason: t.reason ?? null,
        // 申请说明：随「提交 / 重新提交」流转展示（SUBMIT / RESUBMIT），与审核意见 reason 区分
        applyContent:
          t.action === 'SUBMIT' || t.action === 'RESUBMIT'
            ? ((app as Record<string, any>).reason ?? null)
            : null,
        snapshot: sanitize ? null : (t.snapshot as Record<string, unknown> | null),
        createdAt: t.createdAt.toISOString(),
      })),
      stageChecks: stageChecks.map((c) => ({
        id: c.id,
        stage: c.stage,
        itemCode: c.itemCode,
        passed: c.passed,
        level: c.level,
        detail: c.detail ?? null,
        checkedAt: c.checkedAt.toISOString(),
      })),
      applicantRoleAtSubmission,
      capabilities,
      historyCount: opts.historyCount ?? null,
      firstReviewerName: opts.reviewerNames?.first ?? null,
      finalReviewerName: opts.reviewerNames?.final ?? null,
    };
  }

  /* ══════════════ 撤回窗口 / 上层可见性（跨角色层闭环口径） ══════════════ */

  /**
   * 该申请在**当前轮次**内是否已被上层（代理商一审 / 总台终审）处理过。
   *
   * 「轮次」= 自最近一次 `RESUBMIT`（无则自建单）之后。这样重提回到 FIRST_PENDING 时，
   * 上一轮的审理留痕不会剥夺申请人对新一轮内容的撤回权；同时也保证
   * 「一审已通过（FIRST_PASSED）」这类本轮已裁定的状态必然判定为已处理。
   */
  async upperHandledInCurrentCycle(applicationId: string): Promise<boolean> {
    const lastResubmit = await this.prisma.qualificationTransition.findFirst({
      where: { applicationId, action: 'RESUBMIT' },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    const n = await this.prisma.qualificationTransition.count({
      where: {
        applicationId,
        action: { in: [...UPPER_REVIEW_ACTIONS] },
        ...(lastResubmit ? { createdAt: { gt: lastResubmit.createdAt } } : {}),
      },
    });
    return n > 0;
  }

  /**
   * 上层列表可见性过滤条件（Prisma where 片段，供代理商 / 总台列表接口 AND 拼接）。
   *
   * 语义：**隐藏「从未被上层处理过就被申请人撤回」的申请**。
   * —— 撤回发生在上层接手之前，等于这单从未进入审批视野，故不应出现在上层的待办 / 历史列表；
   *    反之，只要上层曾经作出过审理裁定（通过 / 驳回 / 打回），即使最终被撤回，
   *    仍按原逻辑保留可见，以留存审批留痕（DB 内 transition / auditLog 始终完整）。
   */
  upperVisibleWhere(): Prisma.QualificationApplicationWhereInput {
    return {
      OR: [
        { status: { not: 'WITHDRAWN' } },
        { transitions: { some: { action: { in: [...UPPER_REVIEW_ACTIONS] } } } },
      ],
    };
  }

  /* ══════════════ 阶段校验（纯计算，可单测） ══════════════ */

  /** 材料六项校验：返回缺失项与逐项检查结果 */
  checkMaterials(app: {
    applicantName?: string | null;
    phone?: string | null;
    certType?: string | null;
    certNo?: string | null;
    certExpire?: string | null;
    certLongTerm?: boolean | null;
    attachments?: string[] | null;
  }): { missing: string[]; complete: boolean; items: { itemCode: string; passed: boolean; detail: string }[] } {
    const missing: string[] = [];
    const items: { itemCode: string; passed: boolean; detail: string }[] = [];
    const push = (itemCode: string, label: string, ok: boolean) => {
      items.push({ itemCode, passed: ok, detail: ok ? `${label}已填写` : `${label}缺失` });
      if (!ok) missing.push(label);
    };
    push('MAT_NAME', '申请人姓名', !!String(app.applicantName ?? '').trim());
    push('MAT_PHONE', '联系手机', /^\d{11}$/.test(String(app.phone ?? '')));
    push('MAT_CERT_TYPE', '证件类型', !!String(app.certType ?? '').trim());
    push('MAT_CERT_NO', '证件编号', !!String(app.certNo ?? '').trim());
    push('MAT_CERT_EXPIRE', '证件有效期', !!app.certLongTerm || !!String(app.certExpire ?? '').trim());
    push('MAT_ATTACHMENTS', '资质附件', (app.attachments ?? []).filter((x) => !!String(x ?? '').trim()).length > 0);
    return { missing, complete: missing.length === 0, items };
  }

  /** 材料检查结果 → 阶段校验落库项 */
  materialStageChecks(
    result: ReturnType<QualificationPipelineService['checkMaterials']>,
  ): StageCheckInput[] {
    return result.items.map((i) => ({
      stage: 'MATERIAL' as PipelineStage,
      itemCode: i.itemCode,
      passed: i.passed,
      level: 'HIGH' as RiskLevel,
      detail: i.detail,
    }));
  }

  /* ══════════════ 风险预检（统一码表输出） ══════════════ */

  /**
   * 终审风险预检 —— 只标记、不自动放行。
   * 与提交侧共用同一码表（修复现状「提交码 ≠ 预检码」）。
   */
  async runPrecheck(applicationId: string): Promise<{
    id: string;
    flags: string[];
    items: RiskFlagItem[];
    suggestion: 'MANUAL_REQUIRED' | 'REVIEW_CAREFULLY' | 'CLEAN';
    agentIdCovered: string | null;
  }> {
    const app = await this.prisma.qualificationApplication.findUnique({
      where: { id: applicationId },
      include: { user: { select: { id: true, status: true, role: true, providerStatus: true, regionPath: true } } },
    });
    if (!app) throw new NotFoundException('申请不存在');

    const items: RiskFlagItem[] = [];
    const push = (code: string, text: string, params: Record<string, string | number> = {}) => {
      const meta = riskFlagMeta(code);
      if (!meta) {
        // 未登记码不静默丢弃：原样输出 + 告警，推动补登记而非让前端透传英文串
        this.logger.warn(`风险旗标未登记于共享内核码表：${code}`);
        items.push({ code, level: 'MID', text, i18nKey: 'qualification.risk.UNKNOWN', i18nParams: params });
        return;
      }
      items.push({ code, level: meta.level, text, i18nKey: meta.i18nKey, i18nParams: params });
    };

    // ① 重复主体
    if (app.certNo) {
      const dupApproved = await this.prisma.qualificationApplication.count({
        where: { certNo: app.certNo, userId: { not: app.userId }, status: 'APPROVED' },
      });
      if (dupApproved > 0) {
        push('DUPLICATE_SUBJECT', `证件号 ${app.certNo} 已存在已入驻主体，疑似重复入驻`, { certNo: app.certNo });
      } else {
        const dupPending = await this.prisma.qualificationApplication.count({
          where: { certNo: app.certNo, userId: { not: app.userId }, status: { in: ['FIRST_PENDING', 'FIRST_PASSED', 'FINAL_PENDING'] } },
        });
        if (dupPending > 0) {
          push('DUPLICATE_PENDING', `证件号 ${app.certNo} 存在他人在途申请，需人工比对是否同一主体`, { certNo: app.certNo });
        }
      }
    }
    // ② 证件过期
    if (app.certExpire && !app.certLongTerm) {
      const exp = new Date(app.certExpire);
      if (!Number.isNaN(exp.getTime()) && exp.getTime() < Date.now()) {
        push('CERT_EXPIRED', `证件已于 ${app.certExpire} 过期`, { expire: app.certExpire });
      }
    }
    // ③ 材料缺失
    const mat = this.checkMaterials(app);
    if (!mat.complete) {
      push('MATERIAL_MISSING', `资料缺失：${mat.missing.join('、')}`, { missing: mat.missing.join('、') });
    }
    // ④ 辖区覆盖
    let covered: string | null = null;
    if (app.kind === 'provider' && app.regionPath) {
      covered = await this.resolveAgentId(app.regionPath);
      if (!covered) push('NO_AGENT_COVERAGE', '所选区域暂无代理商覆盖，通过后将成为无人一审的孤立主体');
    }
    // ⑤ 账户异常
    if ((app.user as any)?.status && (app.user as any).status !== 'ACTIVE') {
      push('ACCOUNT_ABNORMAL', `申请人账户状态为 ${(app.user as any).status}`, { status: String((app.user as any).status) });
    }
    // ⑥ 历史驳回 / 撤回
    const history = await this.prisma.qualificationApplication.count({
      where: { userId: app.userId, status: { in: ['REJECTED', 'WITHDRAWN'] } },
    });
    if (history > 0) {
      push('RESUBMIT_HISTORY', `该申请人有 ${history} 次历史被驳回 / 撤回记录`, { count: history });
    }

    // 预检结果同步落 stageCheck（终审环节实测），供详情页展开查看
    const stageChecks: StageCheckInput[] = items.map((i) => ({
      stage: 'FINAL_REVIEW' as PipelineStage,
      itemCode: `FX_${i.code}`,
      passed: false,
      level: i.level,
      detail: i.text,
    }));
    stageChecks.push({
      stage: 'FINAL_REVIEW',
      itemCode: 'FX_FIRST_PASSED',
      passed: app.status === 'FINAL_PENDING',
      level: 'HIGH',
      detail: app.status === 'FINAL_PENDING' ? '一审已通过' : `当前状态 ${app.status}，不可终审`,
    });
    stageChecks.push({
      stage: 'FINAL_REVIEW',
      itemCode: 'FX_MATERIAL_SUBMITTED',
      passed: !!app.materialSubmittedAt,
      level: 'HIGH',
      detail: app.materialSubmittedAt ? '材料已正式提交' : '材料尚未正式提交',
    });
    if (stageChecks.length) {
      await this.prisma.qualificationStageCheck.createMany({
        data: stageChecks.map((c) => ({ ...c, applicationId })),
      });
    }

    return {
      id: app.id,
      // 返回「实时计算」的旗标（与 items 同源），而非 stored riskFlags：
      // 预检端点语义即「算一遍当前风险」，读陈旧存储列会漏报（如 NO_AGENT_COVERAGE）。
      // 前端详情页只读 items 渲染，此处 flags 仅作汇总口径，保持与 items 一致。
      flags: items.map((i) => i.code),
      items,
      suggestion: suggestByFlags(items),
      agentIdCovered: covered,
    };
  }

  /* ══════════════ 归属解析（缓存友好，供终审与预检共用） ══════════════ */

  /**
   * 最长前缀匹配受管代理商。
   * 修复现状：同一份「加载全部 AGENT 到内存再过滤」的逻辑在 createQualification /
   * applyQualificationResult / precheck 三处重复，且每次请求都全表扫 User。
   * 收敛为单一实现（后续可加缓存，此处先用投影查询降低开销）。
   */
  async resolveAgentId(regionPath: string | null | undefined): Promise<string | null> {
    if (!regionPath) return null;
    const cacheKey = `resolve:${regionPath}`;
    const hit = readAgentResolution<string | null>(cacheKey);
    if (hit.hit) return hit.value;
    const agents = await this.prisma.user.findMany({
      where: { role: 'AGENT', status: 'ACTIVE', regionPath: { not: null } },
      select: { id: true, regionPath: true },
    });
    const candidates = agents
      .filter((a) => !!a.regionPath && (regionPath === a.regionPath || regionPath.startsWith(`${a.regionPath}/`)))
      .sort((a, b) => (b.regionPath?.length ?? 0) - (a.regionPath?.length ?? 0));
    if (!candidates.length) {
      writeAgentResolution<string | null>(cacheKey, null);
      return null;
    }
    if (candidates.length > 1 && candidates[0].regionPath === candidates[1].regionPath) {
      this.logger.warn(`辖区重叠：${candidates[0].regionPath} 存在多个代理商，归属取其中一个`);
    }
    const result = candidates[0].id;
    writeAgentResolution<string | null>(cacheKey, result);
    return result;
  }

  /** 辖区冲突检测（相等 / 互为前缀均算重叠） */
  async findRegionConflict(regionPath: string, excludeUserId: string) {
    const cacheKey = `conflict:${regionPath}:${excludeUserId}`;
    const hit = readAgentResolution<{ id: string; regionPath: string | null } | null>(cacheKey);
    if (hit.hit) return hit.value;
    const agents = await this.prisma.user.findMany({
      where: { role: 'AGENT', status: 'ACTIVE', regionPath: { not: null } },
      select: { id: true, regionPath: true },
    });
    const found =
      agents.find(
        (a) =>
          a.id !== excludeUserId &&
          !!a.regionPath &&
          (a.regionPath === regionPath ||
            a.regionPath.startsWith(`${regionPath}/`) ||
            regionPath.startsWith(`${a.regionPath}/`)),
      ) ?? null;
    writeAgentResolution<{ id: string; regionPath: string | null } | null>(cacheKey, found);
    return found;
  }

  /** 动作码白名单（入参校验用） */
  static get actionCodes(): readonly string[] {
    return ACTION_CODES;
  }

  /**
   * 补发结果回执（运营端「补发回执」按钮）。
   * 按当前状态推导应重发的动作码，复用统一文案 composeResultNotice，
   * 重新投递 Message 并刷新 notifiedAt。无结果可发（待审 / 撤回）返回 resent:false。
   */
  async resendResultNotice(
    applicationId: string,
    actor: { id: string; role: ActorRole },
  ): Promise<{ resent: boolean; reason?: string; status: string; action?: string; notifiedAt?: string }> {
    const app = await this.prisma.qualificationApplication.findUnique({
      where: { id: applicationId },
      include: {
        transitions: {
          orderBy: { createdAt: 'desc' },
          take: 10,
          select: { action: true, reason: true },
        },
      },
    });
    if (!app) throw new NotFoundException('资格申请不存在');
    const action = this.deriveResultAction(app.status);
    if (!action) {
      return { resent: false, reason: 'no-result-to-resend', status: app.status };
    }
    const note = app.transitions.find((t) => t.reason)?.reason ?? app.reviewNote ?? null;
    const code = (app.code ?? app.id).slice(-6).toUpperCase();
    const notice = composeResultNotice(app.kind, action, note, code);
    if (!notice) return { resent: false, reason: 'no-notice-template', status: app.status };
    await this.prisma.message.create({
      data: {
        type: 'NOTICE',
        scope: 'USER',
        title: notice.title,
        content: notice.content,
        status: 'PUBLISHED',
        authorId: actor.id,
        authorRole: actor.role as any,
        recipientId: app.userId,
        bizId: applicationId,
      },
    });
    await this.prisma.qualificationApplication.update({
      where: { id: applicationId },
      data: { notifiedAt: new Date() },
    });
    this.logger.log(`补发回执 app=${applicationId} action=${action} by=${actor.id}`);
    return { resent: true, action, status: app.status, notifiedAt: new Date().toISOString() };
  }

  /** 由终态推导应重发的回执动作码；无结果可发（待审 / 撤回）返回 null */
  private deriveResultAction(status: string): string | null {
    switch (status) {
      case 'APPROVED':
        return 'FINAL_REVIEW_PASS';
      case 'REJECTED':
        return 'FINAL_REVIEW_REJECT';
      case 'FIRST_PASSED':
        return 'FIRST_REVIEW_PASS';
      default:
        return null; // FIRST_PENDING / FINAL_PENDING / WITHDRAWN
    }
  }
}

function toArray(v: QualificationStatus | QualificationStatus[] | readonly string[]): string[] {
  return Array.isArray(v) ? (v as string[]).map(String) : [String(v)];
}

function toDate(v: Date | string | null | undefined): Date | undefined {
  if (!v) return undefined;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d;
}
