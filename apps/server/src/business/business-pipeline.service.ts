import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import type { JwtUser } from '../common/types/jwt-user';
import { businessAppCode } from './business-code';
import { deriveGrantFeatures, type BusinessTypeRef } from './business-catalog';

/**
 * 业务申请状态机 —— 与资质申请管线（qualification-pipeline）完全独立。
 *
 * 🔴 硬边界：
 *   - 不调用 qualification pipeline / settle / flow-mirror 的任何方法；
 *   - 不写 QualificationApplication / QualificationTransition；
 *   - 唯一落库表：BusinessApplication + BusinessTransition + UserFeatureGrant。
 *
 * 状态流：
 *   DRAFT --SUBMIT--> PENDING --APPROVE--> APPROVED（终审同事务写授权）
 *   PENDING --REJECT--> REJECTED（终态）/ --WITHDRAW--> WITHDRAWN（终态）
 *   REJECTED/WITHDRAWN --RESUBMIT--> PENDING（cycle+1，新幂等轮次）
 *   APPROVED --EXPIRE--> EXPIRED（到期扫描，授权同步失效）
 */
export type BusinessStatus =
  | 'DRAFT' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN' | 'EXPIRED';

type Action = 'SUBMIT' | 'APPROVE' | 'REJECT' | 'WITHDRAW' | 'RESUBMIT' | 'EXPIRE';

interface ActionMeta {
  from: BusinessStatus[];
  to: BusinessStatus;
  allowedRoles: string[];
  reasonRequired?: boolean;
}

const ACTIONS: Record<Action, ActionMeta> = {
  SUBMIT: { from: ['DRAFT'], to: 'PENDING', allowedRoles: ['AGENT', 'ADMIN'] },
  APPROVE: { from: ['PENDING'], to: 'APPROVED', allowedRoles: ['ADMIN'], reasonRequired: false },
  REJECT: { from: ['PENDING'], to: 'REJECTED', allowedRoles: ['ADMIN'], reasonRequired: true },
  WITHDRAW: { from: ['PENDING'], to: 'WITHDRAWN', allowedRoles: ['AGENT', 'ADMIN'], reasonRequired: false },
  RESUBMIT: { from: ['REJECTED', 'WITHDRAWN'], to: 'PENDING', allowedRoles: ['AGENT', 'ADMIN'] },
  // EXPIRE 由到期扫描以系统身份触发（扫描器 actor 用 ADMIN 占位），故两者都放行
  EXPIRE: { from: ['APPROVED'], to: 'EXPIRED', allowedRoles: ['SYSTEM', 'ADMIN'], reasonRequired: false },
};

export interface TransitionInput {
  applicationId: string;
  action: Action;
  actor: JwtUser;
  reason?: string;
  /** 附加的字段更新（如终审意见、授权状态） */
  data?: Record<string, unknown>;
  /** 自定义幂等键（不传则用 `${action}:${id}:c${cycle}`） */
  idempotencyKey?: string;
  tx?: any;
}

export interface TransitionOutcome {
  applicationId: string;
  action: Action;
  fromStatus: BusinessStatus;
  toStatus: BusinessStatus;
  duplicated: boolean;
  transitionId: string;
}

@Injectable()
export class BusinessPipelineService {
  private readonly logger = new Logger(BusinessPipelineService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * 唯一状态流转入口。事务内完成：幂等短路 → 条件更新（并发守卫）→ 流转留痕 →
   * 终审授权写入（APPROVE）/ 到期授权撤销（EXPIRE）。
   */
  async transition(input: TransitionInput): Promise<TransitionOutcome> {
    const meta = ACTIONS[input.action];
    if (!meta) throw new BadRequestException(`未知的流转动作：${input.action}`);
    if (!meta.allowedRoles.includes(input.actor?.role ?? 'SYSTEM')) {
      throw new BadRequestException(`角色 ${input.actor?.role} 无权执行 ${input.action}`);
    }
    const reason = (input.reason ?? '').toString().trim() || null;
    if (meta.reasonRequired && !reason) {
      throw new BadRequestException(this.reasonMessage(input.action));
    }

    const exec = async (db: any): Promise<TransitionOutcome> => {
      const before = await db.businessApplication.findUnique({ where: { id: input.applicationId } });
      if (!before) throw new NotFoundException('业务申请不存在');

      // 幂等键随重提轮次自增（cycle），防跨轮复用
      const idem = input.idempotencyKey ?? `${input.action}:${input.applicationId}:c${before.cycle}`;
      const existed = await db.businessTransition.findFirst({
        where: { applicationId: input.applicationId, idempotencyKey: idem },
        select: { id: true, fromStatus: true, toStatus: true },
      });
      if (existed) {
        return {
          applicationId: input.applicationId, action: input.action,
          fromStatus: existed.fromStatus as BusinessStatus, toStatus: existed.toStatus as BusinessStatus,
          duplicated: true, transitionId: existed.id,
        };
      }

      // 终审禁自审：申请人不得审批自己的业务申请
      if (input.action === 'APPROVE' || input.action === 'REJECT') {
        if (before.applicantId === input.actor.id) {
          throw new BadRequestException('不可审批自己提交的业务申请');
        }
      }

      // 条件更新（并发安全）：状态不匹配 → 零命中 → 409
      const updateData: any = {
        ...(input.data ?? {}),
        status: meta.to,
        stageEnteredAt: new Date(),
      };
      if (input.action === 'RESUBMIT') updateData.cycle = { increment: 1 };
      if (meta.to === 'APPROVED') {
        updateData.reviewedById = input.actor.id;
        updateData.reviewedAt = new Date();
        updateData.settlementStatus = 'PENDING';
      }
      const res = await db.businessApplication.updateMany({
        where: { id: input.applicationId, status: { in: [...meta.from] } },
        data: updateData,
      });
      if (res.count === 0) {
        throw new ConflictException('业务申请状态已变更，请刷新后重试');
      }

      const after = await db.businessApplication.findUnique({ where: { id: input.applicationId } });
      if (!after) throw new NotFoundException('业务申请不存在');

      // 终审通过：同事务写动态授权（upsert，续期更新有效期）
      if (meta.to === 'APPROVED') {
        await this.writeGrants(db, after, input.actor);
      }
      // 到期失效：同事务撤销授权
      if (meta.to === 'EXPIRED') {
        await db.userFeatureGrant.updateMany({
          where: { sourceApplicationId: after.id },
          data: { status: 'EXPIRED' },
        });
        await db.businessApplication.update({
          where: { id: after.id },
          data: { settlementStatus: 'DONE' },
        });
      }

      // 流转留痕（同事务）
      let tr: { id: string };
      try {
        tr = await db.businessTransition.create({
          data: {
            applicationId: input.applicationId,
            fromStatus: before.status,
            toStatus: after.status,
            action: input.action,
            actorId: input.actor.id || 'system',
            actorRole: input.actor.role || 'SYSTEM',
            actorName: (input.actor as any).name ?? null,
            reason,
            snapshot: {
              businessName: after.businessName,
              status: after.status,
              validUntil: after.validUntil,
              cycle: after.cycle,
            },
            idempotencyKey: idem,
          },
          select: { id: true },
        });
      } catch (e: any) {
        if (e?.code === 'P2002') {
          const dup = await db.businessTransition.findFirst({
            where: { applicationId: input.applicationId, idempotencyKey: idem },
            select: { id: true, fromStatus: true, toStatus: true },
          });
          if (dup) {
            return {
              applicationId: input.applicationId, action: input.action,
              fromStatus: dup.fromStatus as BusinessStatus, toStatus: dup.toStatus as BusinessStatus,
              duplicated: true, transitionId: dup.id,
            };
          }
        }
        throw e;
      }

      // 审计（领域写入不因审计失败而回滚：catch 仅记录）
      try {
        await this.audit.log({
          actor: input.actor,
          action: `BUSINESS_${input.action}`,
          targetType: 'BusinessApplication',
          targetId: after.id,
          reason,
          before: { status: before.status },
          after: { status: after.status },
        });
      } catch (err) {
        this.logger.warn(`审计写入失败 business=${after.id}: ${(err as Error)?.message}`);
      }

      this.logger.log(
        `业务申请流转 ${after.code ?? after.id} ${before.status}→${after.status} action=${input.action} actor=${input.actor.id}`,
      );
      return {
        applicationId: input.applicationId, action: input.action,
        fromStatus: before.status as BusinessStatus, toStatus: after.status as BusinessStatus,
        duplicated: false, transitionId: tr.id,
      };
    };

    return input.tx ? exec(input.tx) : this.prisma.$transaction((db) => exec(db));
  }

  /** 终审通过写授权：按业务类型派生 featureKey，逐条 upsert（同一 userId+featureKey 唯一） */
  private async writeGrants(db: any, app: any, actor: JwtUser) {
    const types = (app.businessTypes ?? []) as BusinessTypeRef[];
    const features = deriveGrantFeatures(types);
    const codes = types.map((t) => t.code);
    for (const featureKey of features) {
      await db.userFeatureGrant.upsert({
        where: { userId_featureKey: { userId: app.applicantId, featureKey } },
        create: {
          userId: app.applicantId,
          featureKey,
          businessTypeCodes: codes,
          sourceApplicationId: app.id,
          scopeRegionPath: app.scopeRegionPath ?? null,
          validFrom: app.validFrom ?? new Date(),
          validUntil: app.validUntil ?? null,
          status: 'ACTIVE',
        },
        update: {
          businessTypeCodes: codes,
          sourceApplicationId: app.id,
          scopeRegionPath: app.scopeRegionPath ?? null,
          validFrom: app.validFrom ?? new Date(),
          validUntil: app.validUntil ?? null,
          status: 'ACTIVE',
        },
      });
    }
    await db.businessApplication.update({
      where: { id: app.id },
      data: { settlementStatus: features.length ? 'DONE' : 'DONE' },
    });
  }

  /** 生成并写入展示编号（带 P2002 重试） */
  async ensureCode(id: string): Promise<string> {
    for (let i = 0; i < 5; i++) {
      const code = businessAppCode(id);
      try {
        await this.prisma.businessApplication.update({ where: { id }, data: { code } });
        return code;
      } catch (e: any) {
        if (e?.code === 'P2002') continue;
        throw e;
      }
    }
    // 兜底：加时间戳尾号
    const code = `${businessAppCode(id).slice(0, -4)}${Date.now().toString(36).slice(-4).toUpperCase()}`;
    await this.prisma.businessApplication.update({ where: { id }, data: { code } });
    return code;
  }

  private reasonMessage(action: Action): string {
    if (action === 'REJECT') return '请填写驳回原因';
    return '请填写操作原因';
  }
}
