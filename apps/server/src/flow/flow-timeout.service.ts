/**
 * SLA 扫描 / EXPIRE 到期 / 催办冷却（任务 T18 + T26 —— 对应文档 §9.8、§12、场景 FS8）。
 *
 * 三条铁律（沿用既有 QualificationTimeoutService 范式，并补上本文档新增项）：
 *   ① **只提醒不裁定**：超时不做「自动通过 / 自动驳回」这类带业务后果的动作，
 *      最多把单据推进到 CLOSED 并记 closedReason=EXPIRED（这是程序性收敛，非业务裁定）。
 *   ② **日期桶幂等**：EXPIRE 的幂等键含 yyyymmdd + status（§9.3），同一环节一天只会 EXPIRE 一次，
 *      因此跨日重复扫描、进程重启补跑都不会刷屏或重复留痕。
 *   ③ **进程可干净退出**：定时器 `unref()` + OnModuleDestroy 清理 + `scanning` 防重入，
 *      绝不让未完成的扫描卡住 Nest 的优雅关闭。
 *
 * 运行期可调（T26）：扫描开关 / 周期 / 分页 / 上限 / 到期子开关 / 催办冷却 / 各 kind 状态 SLA
 * 均来自 `FlowConfigService` 的合并配置（DB > env），改动即时生效、无需重启。
 *
 * 扫描谓词刻意对齐 §8.5 的索引：
 *   SLA 提醒 → (kind, status, stageEnteredAt)
 *   到期     → (expiresAt) 叠加非终态
 */
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Prisma } from '../../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { FLOW_DEFINITIONS, FLOW_STATUSES } from '@h5design/flow-core';
import type { FlowKind, FlowStatus } from '@h5design/flow-core';
import type { JwtUser } from '../common/types/jwt-user';
import { FlowPipelineService } from './flow-pipeline.service';
import { FlowConfigService, type EffectiveFlowConfig } from './flow-config.service';
import { FlowMetricsService } from './flow-metrics.service';
import { flowConfig } from './flow.config';

/**
 * 系统定时器 actor：ADMIN 角色仅为取得读权限（systemOnly 动作不走席位判定，
 * 见 seats.authorizeSeats 对 meta.systemOnly 的处理）。
 */
const SYSTEM_ACTOR: JwtUser = {
  id: flowConfig.systemActorId,
  role: 'ADMIN',
  status: 'ACTIVE',
  regionPath: null,
};

export interface ScanResult {
  scanned: number;
  reminded: number;
  expired: number;
  /** FS14 常态化重扫：因受理方仍为 AGENT 但辖区已无覆盖而被升级 ADMIN 的工单数 */
  escalated: number;
  skipped: number;
}

@Injectable()
export class FlowTimeoutService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('FlowTimeout');
  private timer: NodeJS.Timeout | null = null;
  private armedIntervalMs = flowConfig.scanIntervalMs;
  /** 重入保护：上一轮没跑完就不开下一轮（多实例部署时靠 DB 条件更新兜底） */
  private scanning = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly pipeline: FlowPipelineService,
    private readonly opsConfig: FlowConfigService,
    private readonly metrics: FlowMetricsService,
  ) {}

  onModuleInit(): void {
    void this.armTimer();
  }

  /** 按当前合并配置（含 DB 覆盖）启动 / 重建定时器；间隔变化即重排，实现「即时生效」 */
  private async armTimer(): Promise<void> {
    const eff = await this.opsConfig.getEffective();
    const interval = eff.scanEnabled ? eff.scanIntervalMs : 0;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (!eff.scanEnabled) {
      this.logger.log('超时扫描未启用（运营配置 scanEnabled=false）');
      return;
    }
    this.armedIntervalMs = interval;
    this.timer = setInterval(() => {
      void this.scanOnce().catch((e) => this.logger.error(`扫描异常: ${String(e)}`));
    }, interval);
    this.timer.unref();
    this.logger.log(`超时扫描已启用，周期 ${interval}ms`);
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** 单轮扫描（可由 ADMIN 端点手动触发 §14.1 /api/admin/flow/scan-timeouts） */
  async scanOnce(): Promise<ScanResult> {
    if (this.scanning) return { scanned: 0, reminded: 0, expired: 0, escalated: 0, skipped: 1 };
    this.scanning = true;
    const result: ScanResult = { scanned: 0, reminded: 0, expired: 0, escalated: 0, skipped: 0 };
    try {
      const eff = await this.opsConfig.getEffective();
      // 周期被运营调整 → 重建定时器，使间隔即时生效
      if (eff.scanEnabled && eff.scanIntervalMs !== this.armedIntervalMs) {
        await this.armTimer();
      }
      if (!eff.scanEnabled) return result;
      await this.expireDue(result, eff);
      await this.remindSla(result, eff);
      await this.rescanCoverage(result, eff);
    } finally {
      this.scanning = false;
    }
    return result;
  }

  /* ── 到期：expiresAt 已过且仍在非终态 ── */

  private async expireDue(r: ScanResult, eff: EffectiveFlowConfig): Promise<void> {
    if (!eff.expireScanEnabled) return;
    const now = new Date();
    let cursor: string | undefined;
    while (true) {
      const rows = await this.prisma.flowTicket.findMany({
        where: { expiresAt: { lt: now } },
        orderBy: { id: 'asc' },
        take: eff.scanPageSize,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      });
      if (!rows.length) break;
      for (const t of rows) {
        cursor = t.id;
        if (TERMINAL.has(t.status)) continue;
        // §相位4 超时禁触镜像单（纵深防御）：mirrorOnly 工单的领域侧无 CLOSED 对应态，
        // 一旦被 EXPIRE/CLOSE 会永久漂移且无回写路径。即便镜像单 expiresAt 恒为 null，
        // 此处仍显式排除全部 mirrorOnly kind，不依赖「expiresAt 约定」这一单点。
        if (FLOW_DEFINITIONS[t.kind as FlowKind]?.mirrorOnly) continue;
        r.scanned += 1;
        if (r.expired >= eff.scanMaxActionsPerRun) {
          r.skipped += 1;
          continue;
        }
        try {
          await this.pipeline.transition({
            ticketId: t.id,
            action: 'EXPIRE',
            actor: SYSTEM_ACTOR,
            system: true,
            reason: '单据到达处理时限，系统自动关闭',
            closedReason: 'EXPIRED',
          });
          r.expired += 1;
        } catch (e) {
          this.logger.warn(`EXPIRE 失败 ticket=${t.id}: ${(e as Error).message}`);
          r.skipped += 1;
        }
      }
      if (rows.length < eff.scanPageSize) break;
    }
  }

  /* ── SLA 提醒：进入某状态超过 slaHours 未推进 ── */

  private async remindSla(r: ScanResult, eff: EffectiveFlowConfig): Promise<void> {
    const now = Date.now();
    const cooldownMs = eff.remindCooldownHours * 3600_000;
    for (const kind of Object.keys(FLOW_DEFINITIONS) as FlowKind[]) {
      const def = FLOW_DEFINITIONS[kind];
      for (const status of FLOW_STATUSES as readonly FlowStatus[]) {
        if (!def.slaHours[status]) continue;
        const hours = this.opsConfig.resolveSla(kind, status, eff);
        if (!hours || hours <= 0) continue;
        const before = new Date(now - hours * 3600_000);
        const rows = await this.prisma.flowTicket.findMany({
          where: {
            kind,
            status,
            stageEnteredAt: { lt: before },
            OR: [{ remindedAt: null }, { remindedAt: { lt: new Date(now - cooldownMs) } }],
          },
          orderBy: { stageEnteredAt: 'asc' },
          take: eff.scanPageSize,
          select: { id: true, handlerId: true },
        });
        for (const t of rows) {
          r.scanned += 1;
          if (r.reminded >= eff.scanMaxActionsPerRun) {
            r.skipped += 1;
            continue;
          }
          // 通知模块就绪前只落时间戳，保证「扫描器不依赖通知通道可用性」—— 通知挂了不该阻塞单据收敛。
          await this.prisma.flowTicket.update({
            where: { id: t.id },
            data: { remindedAt: new Date() },
          });
          r.reminded += 1;
          this.logger.log(`SLA 超时提醒 ticket=${t.id} kind=${kind} status=${status} 停留>${hours}h`);
        }
      }
    }
  }

  /* ── FS14 常态化：辖区覆盖兜底重扫 ──
   * 建单时若受理方含 AGENT 但辖区无覆盖，会当场升级 ADMIN（createTicket 已做）。
   * 但「建单时有覆盖、之后代理商被停用 / 辖区重新划分」的情况无法在建单时预知 ——
   * 这类工单会悬在 counterpartRole=AGENT 却永远无人可认领。本重扫补上这个窗口：
   * 周期性把「非终态 + 受理方仍为 AGENT + 辖区已无在册代理商」的工单升级 ADMIN 并打旗标。
   * 幂等：已带 NO_AGENT_COVERAGE 旗标的直接跳过；仅对确实失去覆盖的才动作。
   */

  /** ADMIN 手动触发（§14.1 /api/admin/rescan-coverage） */
  async rescanCoverageNow(): Promise<ScanResult> {
    if (this.scanning) return { scanned: 0, reminded: 0, expired: 0, escalated: 0, skipped: 1 };
    this.scanning = true;
    const result: ScanResult = { scanned: 0, reminded: 0, expired: 0, escalated: 0, skipped: 0 };
    try {
      const eff = await this.opsConfig.getEffective();
      await this.rescanCoverage(result, eff);
    } finally {
      this.scanning = false;
    }
    return result;
  }

  private async rescanCoverage(r: ScanResult, eff: EffectiveFlowConfig): Promise<void> {
    const terminals = TERMINAL_ARR;
    let cursor: string | undefined;
    while (true) {
      const rows = await this.prisma.flowTicket.findMany({
        where: { status: { notIn: terminals }, counterpartRole: 'AGENT' },
        orderBy: { id: 'asc' },
        take: eff.scanPageSize,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
        select: { id: true, kind: true, regionPath: true, riskFlags: true, handlerId: true },
      });
      if (!rows.length) break;
      for (const t of rows) {
        cursor = t.id;
        const flags: string[] = (t.riskFlags as string[] | null) ?? [];
        // 已带旗标 = 过去已识别无覆盖，无需重复动作（幂等）
        if (flags.includes('NO_AGENT_COVERAGE')) {
          r.skipped += 1;
          continue;
        }
        const covers = await this.pipeline.agentCovers(t.regionPath);
        if (covers) {
          r.skipped += 1;
          continue;
        }
        if (r.escalated >= eff.scanMaxActionsPerRun) {
          r.skipped += 1;
          continue;
        }
        await this.prisma.flowTicket.update({
          where: { id: t.id },
          data: {
            // 受理方升级为 ADMIN：辖区已无代理商可承接
            counterpartRole: 'ADMIN',
            // 清掉悬空的代理商受理人，交由总台重新认领
            handlerId: null,
            riskFlags: { push: ['NO_AGENT_COVERAGE'] },
          },
        });
        this.metrics.incAgentCoverageEscalated(1);
        r.escalated += 1;
        this.logger.log(`FS14 重扫升级 ticket=${t.id} kind=${t.kind} region=${t.regionPath} → ADMIN（辖区无代理商覆盖）`);
      }
      if (rows.length < eff.scanPageSize) break;
    }
  }
}

/** 终态集合（与 flow-core 的 isTerminalStatus 同义，此处避免频繁跨包调用） */
const TERMINAL = new Set<FlowStatus>([
  'REJECTED',
  'COMPLETED',
  'WITHDRAWN',
  'VOIDED',
  'CLOSED',
]);
/** 终态数组（供 Prisma `status: { notIn }` 查询使用） */
const TERMINAL_ARR: FlowStatus[] = Array.from(TERMINAL);
