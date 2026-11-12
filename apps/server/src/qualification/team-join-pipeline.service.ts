import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '../../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { joinActionMeta, type ActorRole } from '@h5design/qualification';
import { TeamJoinFlowMirrorService } from './team-join-flow-mirror.service';
import { joinAppCode, joinAppTitle } from './join-app-code';

/**
 * 加入团队申请（JOIN 隧道）管线服务 —— **状态流转的唯一入口**（U5 收编统一管线）。
 *
 * 与 QualificationPipelineService（资格申请）/ QualificationDowngradeService（角色降级）对称：
 *   · 流程编排 —— 所有写 TeamJoinApplication.status 的路径都经本服务 `transition()`；
 *   · 流转留痕 —— 每次状态变更同事务落 `TeamJoinTransition`（I2 可追溯）；
 *   · 幂等键   —— 同一申请 + 同一幂等键只执行一次（并发双审 / 重复请求命中后复用既有结果）。
 *
 * 收敛前（复核 U5）：JOIN 隧道在 staff.service 中裸 `update({ status })`，无留痕、无幂等键、
 * 无并发守卫，仅靠前置于业务层的 `orgStaff` 唯一约束兜底，结构上与统一管线脱钩。
 * 收敛后：与资格申请 / 降级管线共用同一套 invariant。
 */
@Injectable()
export class TeamJoinPipelineService {
  private readonly logger = new Logger('TeamJoinPipeline');

  constructor(
    private readonly prisma: PrismaService,
    private readonly flowMirror: TeamJoinFlowMirrorService,
  ) {}

  /* ══════════════ 流转核心（与 QualificationPipelineService.transition 对称） ══════════════ */

  async transition(input: TeamJoinTransitionInput): Promise<TeamJoinTransitionOutcome> {
    const meta = joinActionMeta(input.action);
    if (!meta) {
      this.logger.warn(`未知 JOIN 流转动作 action=${input.action} app=${input.applicationId}`);
      throw new BadRequestException(`未知的流转动作：${input.action}`);
    }
    if (!meta.allowedRoles.includes(input.actor.role)) {
      throw new BadRequestException(`角色 ${input.actor.role} 无权执行 ${input.action}`);
    }
    const reason = (input.reason ?? '').toString().trim() || null;
    if (meta.reasonRequired && !reason) {
      throw new BadRequestException(this.reasonRequiredMessage(input.action));
    }
    if (reason && reason.length > 500) {
      throw new BadRequestException('审核意见不得超过 500 字');
    }

    const expect = toArray(input.expectStatus ?? (meta.from as readonly string[]));
    const to = input.toStatus ?? (meta.to === '*' ? null : (meta.to as string));

    const exec = async (db: Prisma.TransactionClient): Promise<TeamJoinTransitionOutcome> => {
      // ① 幂等短路：同一申请 + 同一幂等键只执行一次
      if (input.idempotencyKey) {
        const existed = await db.teamJoinTransition.findFirst({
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

      const before = await db.teamJoinApplication.findUnique({ where: { id: input.applicationId } });
      if (!before) throw new NotFoundException('加入申请不存在');

      // ② 条件更新（并发安全）：期望状态不匹配 → 零命中 → 409
      const data: Prisma.TeamJoinApplicationUncheckedUpdateManyInput = {
        ...(input.data ?? {}),
        ...(to ? { status: to } : {}),
      };
      const hasData = Object.keys(data).length > 0;
      if (hasData) {
        const res = await db.teamJoinApplication.updateMany({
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

      const after = await db.teamJoinApplication.findUnique({ where: { id: input.applicationId } });
      if (!after) throw new NotFoundException('加入申请不存在');

      // ③ 流转留痕（同事务）
      const fromStatus = input.forceFromStatus ?? before.status;
      try {
        const tr = await db.teamJoinTransition.create({
          data: {
            applicationId: input.applicationId,
            fromStatus,
            toStatus: after.status,
            action: input.action,
            actorId: input.actor.id || 'system',
            actorRole: input.actor.role,
            actorName: input.actor.name ?? null,
            reason,
            snapshot: pickJoinSnapshot(after as unknown as Record<string, unknown>, input.snapshotExtra),
            ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
          },
          select: { id: true, createdAt: true },
        });
        this.logger.log(
          `JOIN 流转成功 app=${input.applicationId} ${fromStatus}→${after.status} action=${input.action} actor=${input.actor.id}(${input.actor.role})`,
        );
        // 镜像投影到流转中心（同事务，失败隔离：mirror 内部 catch 仅 log，绝不回滚领域）
        await this.flowMirror.mirror(
          db,
          {
            id: input.applicationId,
            userId: after.userId,
            status: after.status,
            regionPath: after.regionPath ?? null,
            initiatorRole: after.applicantRoleAtSubmission ?? 'USER',
            // 目标组织 owner = 受理方：写进镜像单 handlerId + COUNTERPART 参与方，
            // 让「团队管理」的拥有者不依赖申请人自填区域就能在流转中心看到本单。
            orgId: after.orgId,
            orgType: after.orgType,
            // 标题参数必须与「团队管理 / 我的申请」展示的 JA-* 业务编号同口径，
            // 此前传裸 cuid 导致流转中心显示「团队加入申请 cmvugn24z…」无法对应。
            code: joinAppCode(after.createdAt, after.id),
            titleHint: joinAppTitle(after.createdAt, after.id),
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
          transitionId: tr.id,
          applicationId: input.applicationId,
          fromStatus,
          toStatus: after.status,
          action: input.action,
          createdAt: tr.createdAt,
        };
      } catch (e: any) {
        // 幂等键并发冲突：两个请求同时通过①的查询进入创建阶段，唯一索引挡住后一个 → 视为幂等命中
        if (input.idempotencyKey && this.isUniqueViolation(e)) {
          const existed = await db.teamJoinTransition.findFirst({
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

  /** 提交加入申请：创建后补一条 INIT→PENDING 的流转留痕（forceFromStatus 使首条留痕从 INIT 起笔） */
  async submit(
    applicationId: string,
    actor: { id: string; role: ActorRole; name?: string | null },
  ): Promise<TeamJoinTransitionOutcome> {
    return this.transition({
      applicationId,
      action: 'JOIN_SUBMIT',
      actor,
      expectStatus: ['PENDING'],
      toStatus: 'PENDING',
      forceFromStatus: 'INIT',
      idempotencyKey: `JOIN_SUBMIT:${applicationId}`,
    });
  }

  private reasonRequiredMessage(action: string): string {
    if (action === 'JOIN_REJECT') return '请填写拒绝详情';
    return '请填写原因';
  }

  private isUniqueViolation(e: unknown): boolean {
    const code = (e as { code?: string })?.code;
    return code === 'P2002' || /Unique constraint/i.test(String((e as Error)?.message ?? ''));
  }

  /* ══════════════ 查询与装配 ══════════════ */

  /** 流转历史（按时间正序），供前端 TransitionTimeline 渲染 */
  async listTransitions(applicationId: string, take = 100) {
    return this.prisma.teamJoinTransition.findMany({
      where: { applicationId },
      orderBy: { createdAt: 'asc' },
      take: Math.min(Math.max(take, 1), 500),
    });
  }

  /** 流转记录数（用于重提幂等键轮次计数） */
  async countTransitions(applicationId: string, action?: string): Promise<number> {
    return this.prisma.teamJoinTransition.count({
      where: action ? { applicationId, action } : { applicationId },
    });
  }
}

/* ───────────────────────── 类型与工具 ───────────────────────── */

export interface TeamJoinTransitionInput {
  applicationId: string;
  action: string;
  actor: { id: string; role: ActorRole; name?: string | null };
  /** 原因 / 审核意见 / 拒绝详情（JOIN_REJECT 必填） */
  reason?: string | null;
  /** 期望当前状态（条件更新守卫）；缺省取动作表的 from */
  expectStatus?: string | string[];
  /** 目标状态；缺省取动作表的 to；自环动作留空 */
  toStatus?: string;
  /** 同事务附加更新字段（accept 时携带 reviewerId / reviewedAt / staffId 等） */
  data?: Prisma.TeamJoinApplicationUncheckedUpdateManyInput;
  /** 复用外部事务（保证「状态更新 + 成员档案创建」原子） */
  tx?: Prisma.TransactionClient;
  /** 幂等键；重复提交直接复用既有流转记录 */
  idempotencyKey?: string;
  /** 强制首条留痕的起始状态（submit 以 INIT 起笔，避免与 DB 中已置 PENDING 冲突） */
  forceFromStatus?: string;
  /** 附加到快照的字段 */
  snapshotExtra?: Record<string, unknown>;
}

export interface TeamJoinTransitionOutcome {
  /** true = 命中幂等键，未重复执行 */
  duplicated: boolean;
  transitionId: string;
  applicationId: string;
  fromStatus: string;
  toStatus: string;
  action: string;
  createdAt: Date;
}

const JOIN_SNAPSHOT_FIELDS = [
  'status',
  'orgType',
  'orgId',
  'reason',
  'reviewNote',
  'reviewerId',
  'reviewedAt',
  'staffId',
] as const;

function pickJoinSnapshot(
  app: Record<string, unknown>,
  extra?: Record<string, unknown>,
): Prisma.InputJsonValue {
  const snap: Record<string, unknown> = {};
  for (const f of JOIN_SNAPSHOT_FIELDS) {
    const v = app[f];
    snap[f] = v instanceof Date ? v.toISOString() : (v ?? null);
  }
  return JSON.parse(JSON.stringify({ ...snap, ...(extra ?? {}) })) as Prisma.InputJsonValue;
}

function toArray(v: string | string[] | readonly string[]): string[] {
  return Array.isArray(v) ? (v as string[]).map(String) : [String(v)];
}
