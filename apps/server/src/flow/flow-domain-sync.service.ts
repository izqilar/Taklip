/**
 * 领域真相双写（任务 T24 —— 对应文档 §17.2 / §17.3，场景 FS16）。
 *
 * **为什么不做事后自动修复**：本模块的定位是编排留痕层（§1.3）。
 * 若发现不一致就自动纠正，等于把领域真相的最终裁定权交给了扫描器：
 * 一旦映射表写错，扫描器会安静地把大量领域数据改成错误值 —— 这比不一致本身危险得多。
 * 因此 `reconcile()` **只报告不修复**，必要时由 ADMIN 手工触发幂等 `resync-domain`。
 *
 * 双写铁律：**必须与工单状态更新在同一事务**（由 `FlowPipelineService` 的 `domainSync` 回调保证），
 * 任一方失败则整体回滚，杜绝「工单 SIGNED 而合同仍 NEGOTIATING」的窗口。
 */
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Prisma } from '../../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { FLOW_DEFINITIONS } from '@h5design/flow-core';
import type { FlowKind, FlowStatus } from '@h5design/flow-core';
import type { DomainSyncContext, DomainSyncResult } from './flow-pipeline.service';
import { FlowMetricsService } from './flow-metrics.service';
import { flowConfig } from './flow.config';

/** 流转状态 → Template.status（领域真相，被 template.service.ts:144 依赖） */
const TEMPLATE_STATE: Partial<Record<FlowStatus, string>> = {
  DRAFT: 'DRAFT',
  PENDING: 'PENDING',
  IN_REVIEW: 'PENDING',
  SUPPLEMENT_REQUIRED: 'PENDING',
  SUPPLEMENTING: 'PENDING',
  APPROVED: 'APPROVED',
  COMPLETED: 'APPROVED',
  REJECTED: 'REJECTED',
  WITHDRAWN: 'DRAFT',
  CLOSED: 'TAKEN_DOWN',
};

/**
 * 流转状态 → ProviderContract.signStage。
 * 被 template.service.ts:144（合同生效才准提交模板）、contribution.service.ts:91（分成）、
 * admin.service.ts:760（阻塞判定）三处依赖，故映射必须保守：宁可不改，不可改错。
 */
const CONTRACT_STATE: Partial<Record<FlowStatus, string>> = {
  DRAFT: 'NEGOTIATING',
  PENDING: 'NEGOTIATING',
  IN_REVIEW: 'NEGOTIATING',
  SUPPLEMENT_REQUIRED: 'NEGOTIATING',
  SUPPLEMENTING: 'NEGOTIATING',
  APPROVED: 'APPROVING',
  SIGNING: 'AWAIT_PROVIDER_SIGN',
  SIGNED: 'EFFECTIVE',
  COMPLETED: 'EFFECTIVE',
  REJECTED: 'TERMINATED',
  VOIDED: 'VOIDED',
  CLOSED: 'TERMINATED',
  WITHDRAWN: 'TERMINATED',
};

/**
 * 流转状态 → RecruitLead.stage。
 * ⚠️ 已弃用（相位4 提现/招商接入）：recruitlead 现改为 mirrorOnly 单向投影（BUSINESS_DEVELOPMENT.mirrorOnly=true），
 * 其真相在 recruitlead 表自身，流转工单仅投影、不回写。本映射曾假设 recruitlead 有 FIRST_REVIEW 阶段，
 * 但实勘 recruitlead 仅有 NEW/CONTACTED/WON/LOST，**无** FIRST_REVIEW —— 故该映射从未被使用，现整体移除。
 * 保留注释以记录历史约束，避免后人误重建回写。
 */

const TABLE: Partial<Record<FlowKind, { domain: string; map: Partial<Record<FlowStatus, string>> }>> = {
  TEMPLATE_APPROVAL: { domain: 'template', map: TEMPLATE_STATE },
  CONTRACT_SIGNING: { domain: 'provider_contract', map: CONTRACT_STATE },
  AGREEMENT_SUPPLEMENT: { domain: 'provider_contract', map: CONTRACT_STATE },
  // QUALIFICATION_UPLOAD：本模块自身为真相（§1.3），无领域对象可双写
  // ROLE_UPGRADE / TEAM_JOIN / BUSINESS_DEVELOPMENT / WITHDRAWAL_REVIEW：均为 mirrorOnly 单向投影
  //   （领域为真像 → flow 为投影），方向恰与「flow 真相 → 领域回写」相反，故**不**在此登记，
  //   避免误回写污染领域状态（尤其提现涉资金闸门，回写等价于把放款裁定权交予编排层，风险不可接受）。
};

export interface Mismatch {
  ticketId: string;
  code: string;
  kind: FlowKind;
  flowStatus: FlowStatus;
  domain: string;
  bizId: string;
  expected: string | null;
  actual: string | null;
}

@Injectable()
export class FlowDomainSyncService {
  private readonly logger = new Logger('FlowDomainSync');

  constructor(
    private readonly prisma: PrismaService,
    private readonly metrics: FlowMetricsService,
  ) {}

  /** 供 FlowPipelineService 作为 `domainSync` 回调传入（同事务） */
  sync = async (
    tx: Prisma.TransactionClient,
    ctx: DomainSyncContext,
  ): Promise<DomainSyncResult | undefined> => {
    const rule = TABLE[ctx.kind];
    if (!rule || !ctx.bizId) return undefined;
    const mapping = rule.map[ctx.toStatus];
    if (!mapping) return undefined; // 该终态在领域侧无需变更，显式跳过而非猜一个值

    if (rule.domain === 'template') {
      const before = await tx.template.findUnique({
        where: { id: ctx.bizId },
        select: { status: true },
      });
      if (!before) return undefined;
      await tx.template.update({ where: { id: ctx.bizId }, data: { status: mapping as never } });
      return { bizDomain: rule.domain, bizId: ctx.bizId, fromState: before.status, toState: mapping };
    }

    if (rule.domain === 'provider_contract') {
      const before = await tx.providerContract.findUnique({
        where: { id: ctx.bizId },
        select: { signStage: true },
      });
      if (!before) return undefined;
      await tx.providerContract.update({
        where: { id: ctx.bizId },
        data: { signStage: mapping },
      });
      return { bizDomain: rule.domain, bizId: ctx.bizId, fromState: before.signStage, toState: mapping };
    }

    const before = await tx.recruitLead.findUnique({
      where: { id: ctx.bizId },
      select: { stage: true },
    });
    if (!before) return undefined;
    await tx.recruitLead.update({ where: { id: ctx.bizId }, data: { stage: mapping } });
    return { bizDomain: rule.domain, bizId: ctx.bizId, fromState: before.stage, toState: mapping };
  };

  /**
   * 对账（§17.3）：**只告警不自动修复**。
   * 建议由定时任务每小时跑一次，输出到 `flow_domain_sync_mismatch_total`（§16）。
   */
  async reconcile(take = 200): Promise<{ scanned: number; mismatches: Mismatch[] }> {
    const tickets = await this.prisma.flowTicket.findMany({
      where: { bizId: { not: null }, bizDomain: { not: null } },
      select: { id: true, code: true, kind: true, status: true, bizDomain: true, bizId: true },
      take,
    });
    const mismatches: Mismatch[] = [];
    for (const t of tickets) {
      const rule = TABLE[t.kind];
      if (!rule || !t.bizId) continue;
      const expected = rule.map[t.status] ?? null;
      if (!expected) continue;
      let actual: string | null = null;
      if (rule.domain === 'template') {
        actual =
          (await this.prisma.template.findUnique({ where: { id: t.bizId }, select: { status: true } }))
            ?.status ?? null;
      } else if (rule.domain === 'provider_contract') {
        actual =
          (await this.prisma.providerContract.findUnique({
            where: { id: t.bizId },
            select: { signStage: true },
          }))?.signStage ?? null;
      } else {
        actual =
          (await this.prisma.recruitLead.findUnique({
            where: { id: t.bizId },
            select: { stage: true },
          }))?.stage ?? null;
      }
      if (actual !== expected) {
        this.metrics.incDomainMismatch(rule.domain);
        mismatches.push({
          ticketId: t.id,
          code: t.code,
          kind: t.kind,
          flowStatus: t.status,
          domain: rule.domain,
          bizId: t.bizId,
          expected,
          actual,
        });
      }
    }
    if (mismatches.length) {
      this.logger.warn(`领域双写漂移 ${mismatches.length} 处，需人工裁定后重放`);
    }
    return { scanned: tickets.length, mismatches };
  }

  /**
   * 幂等重放：把工单当前状态重新推给领域侧 —— **仅按工单态单向回写**，
   * 不反向采纳领域值，避免「两边各错一半」时被改成第三种错误。
   */
  async resyncDomain(ticketId: string): Promise<DomainSyncResult | { skipped: true; reason: string }> {
    const t = await this.prisma.flowTicket.findUnique({
      where: { id: ticketId },
      select: { id: true, kind: true, status: true, bizDomain: true, bizId: true },
    });
    if (!t) return { skipped: true, reason: '工单不存在' };
    const rule = TABLE[t.kind];
    if (!rule || !t.bizId) return { skipped: true, reason: '该 kind 无领域双写映射' };
    const mapping = rule.map[t.status];
    if (!mapping) return { skipped: true, reason: '当前状态无对应领域态' };
    return this.prisma.$transaction((tx) =>
      this.sync(tx, {
        ticketId: t.id,
        kind: t.kind,
        fromStatus: t.status,
        toStatus: t.status,
        action: 'COMPLETE',
        bizId: t.bizId,
      }).then((r) => r ?? ({ skipped: true, reason: '领域对象不存在' } as never)),
    );
  }

  /* ── 对账调度器（§16.3 第 4 个定时作业：每小时扫描漂移，只告警不修复） ── */

  private timer: NodeJS.Timeout | null = null;

  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.reconcile().catch((e) => this.logger.error(`对账扫描异常: ${String(e)}`));
    }, flowConfig.reconcileIntervalMs);
    this.timer.unref();
    this.logger.log(`领域双写对账已启用，周期 ${flowConfig.reconcileIntervalMs}ms`);
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

/** 供 route/controller 展示：某 kind 是否参与领域双写 */
export function domainOf(kind: FlowKind): string | null {
  return TABLE[kind]?.domain ?? FLOW_DEFINITIONS[kind]?.bizDomain ?? null;
}
