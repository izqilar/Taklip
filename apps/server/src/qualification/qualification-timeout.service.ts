import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { QualificationPipelineService } from './qualification-pipeline.service';
import { QualificationOperationalConfigService } from './qualification-operational-config.service';
import { QualificationMetricsService, type ScanErrorClass } from './qualification-metrics.service';
import { SLA_STAGES } from '@h5design/qualification';
import type { ActorRole, PipelineStage } from '@h5design/qualification';

/** 状态 → 审核环节（超时判定用） */
const STATUS_STAGE: Record<string, PipelineStage> = {
  FIRST_PENDING: 'FIRST_REVIEW',
  FIRST_PASSED: 'MATERIAL',
  FINAL_PENDING: 'FINAL_REVIEW',
};

/** 日期桶（yyyyMMdd）：同一申请同一环节每天最多产生一条超时记录 */
function dayBucket(d: Date): string {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

export interface ScanResult {
  scanned: number;
  escalated: number;
  skipped: number;
  durationMs: number;
  /** 扫描期间发生的异常（不中断整体扫描） */
  errors: { applicationId: string; message: string }[];
}

/**
 * 审批超时扫描与催办服务。
 *
 * 语义（人工裁定原则）：超时**只**做标记、提醒与升级，**绝不**自动通过或自动驳回。
 * SLA / 扫描周期 / 分页大小 / 升级开关 / 催办冷却**全部来自运营配置**
 * （环境变量基线 + 数据库覆盖，见 QualificationOperationalConfigService），
 * 运行期经管理端调整后即时生效，无需重启。
 */
@Injectable()
export class QualificationTimeoutService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('QualificationTimeout');
  private timer: NodeJS.Timeout | null = null;
  /** 当前定时器周期（毫秒）；用于检测配置变更后动态重排 */
  private currentIntervalMs = 0;
  /** 扫描中标记，防止上一轮未结束下一轮又起（定时器重叠） */
  private scanning = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly pipeline: QualificationPipelineService,
    private readonly ops: QualificationOperationalConfigService,
    private readonly metrics: QualificationMetricsService,
  ) {}

  async onModuleInit() {
    const live = await this.ops.getEffective();
    if (!live.scanEnabled) {
      this.logger.log('超时扫描已关闭（scanEnabled=false，可经管理端运营配置开启）');
      return;
    }
    this.armTimer(live.scanIntervalMs);
    this.logger.log(`超时扫描已启动：周期 ${live.scanIntervalMs}ms，页大小 ${live.scanPageSize}`);
  }

  /** 设置 / 重置扫描定时器（运行期 scanIntervalMs 变更即时生效） */
  private armTimer(ms: number): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.currentIntervalMs = ms;
    this.timer = setInterval(() => {
      void this.scanOnce().catch((e) => this.logger.error(`超时扫描异常：${e?.message}`));
    }, ms);
    // 定时器不阻止进程退出
    this.timer.unref?.();
    this.logger.log(`超时扫描定时器已就绪：周期 ${ms}ms`);
  }

  onModuleDestroy() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      this.currentIntervalMs = 0;
      this.logger.log('超时扫描已停止');
    }
  }

  /**
   * U7：把单次扫描结果转换为可观测指标。
   * 分类口径：
   *   - scanned / escalated / skipped / error 计数（error = 本轮捕获的异常条数）；
   *   - 每条异常再按来源归类（db / transition / notify / unknown），便于定位是数据库、流转守卫还是通知投递故障；
   *   - 记录扫描耗时（sum/count/max）以观察性能回归。
   * 全部为进程内累加（重启归零），不引入外部依赖，亦不做任何 IO。
   */
  private recordMetrics(result: ScanResult): void {
    this.metrics.incScan('scanned', result.scanned);
    this.metrics.incScan('escalated', result.escalated);
    this.metrics.incScan('skipped', result.skipped);
    this.metrics.incScan('error', result.errors.length);
    for (const err of result.errors) {
      this.metrics.incScanError(this.classifyError(err.message));
    }
    this.metrics.observeScanDuration(result.durationMs);
  }

  /** 异常来源归类（U7）：用于指标维度 `scan_error_total{class}`，辅助快速定位故障域 */
  private classifyError(message: string): ScanErrorClass {
    const m = (message ?? '').toLowerCase();
    if (m.includes('constraint') || m.includes('p2002') || m.includes('deadlock') || m.includes('connection') || m.includes('timeout')) {
      return 'db';
    }
    if (m.includes('状态') || m.includes('刷新') || m.includes('transition') || m.includes('幂等')) {
      return 'transition';
    }
    if (m.includes('通知') || m.includes('notify') || m.includes('message') || m.includes('提醒')) {
      return 'notify';
    }
    return 'unknown';
  }

  /**
   * 单轮扫描：按 `status IN (非终态)` 分页取数，用 `stageEnteredAt` 计算停留时长。
   * 不把全表加载进内存计算（现状 precheck / agentReviewQuality 的 `findMany` 无分页即是反面例子）。
   */
  async scanOnce(): Promise<ScanResult> {
    if (this.scanning) {
      return { scanned: 0, escalated: 0, skipped: 0, durationMs: 0, errors: [] };
    }
    this.scanning = true;
    const idle: ScanResult = { scanned: 0, escalated: 0, skipped: 0, durationMs: 0, errors: [] };
    try {
      const live = await this.ops.getEffective();
      // 运行期动态暂停 / 重排：管理端改 scanEnabled / scanIntervalMs 即时生效
      if (!live.scanEnabled) {
        if (this.timer) {
          clearInterval(this.timer);
          this.timer = null;
          this.currentIntervalMs = 0;
        }
        this.logger.log('超时扫描已暂停（scanEnabled=false）');
        return idle;
      }
      if (live.scanIntervalMs !== this.currentIntervalMs) {
        this.armTimer(live.scanIntervalMs);
      }

      const t0 = Date.now();
      const result: ScanResult = { scanned: 0, escalated: 0, skipped: 0, durationMs: 0, errors: [] };
      const now = new Date();
      const bucket = dayBucket(now);
      // U6 修复：改用基于 id 的 keyset 游标分页（替代 offset 分页）。
      // 原因：offset 分页在扫描期间若记录状态中途变化（如 transition 重置 stageEnteredAt、
      // 或并发审批使记录移出/插入待处理集），会导致游标位置漂移——要么漏扫、要么重复扫。
      // id 是不可变唯一键，以 `id > cursor` 推进可保证每一行在一个扫描周期内被访问且仅访问一次，
      // 无论其 status / stageEnteredAt 在扫描途中如何变化都不漏扫。
      let cursor: string | null = null;
      let iter = 0;
      for (;;) {
        const rows = await this.prisma.qualificationApplication.findMany({
          where: {
            status: { in: ['FIRST_PENDING', 'FIRST_PASSED', 'FINAL_PENDING'] },
            ...(cursor ? { id: { gt: cursor } } : {}),
          },
          select: { id: true, status: true, stageEnteredAt: true, regionPath: true, kind: true, userId: true },
          orderBy: { id: 'asc' },
          take: live.scanPageSize,
        });
        if (!rows.length) break;
        result.scanned += rows.length;

        for (const row of rows) {
          try {
            const stage = STATUS_STAGE[row.status];
            if (!stage || !SLA_STAGES.includes(stage)) {
              result.skipped += 1;
              continue;
            }
            const sla = live.slaHours[stage] ?? 0;
            if (sla <= 0) {
              result.skipped += 1;
              continue;
            }
            const entered = row.stageEnteredAt ?? null;
            if (!entered) continue;
            const hours = (now.getTime() - new Date(entered).getTime()) / 3600_000;
            if (hours < sla) continue;

            const outcome = await this.pipeline.transition({
              applicationId: row.id,
              action: 'TIMEOUT_ESCALATE',
              actor: { id: 'system', role: 'SYSTEM', name: '系统' },
              reason: `${stage} 环节已停留 ${hours.toFixed(1)} 小时，超过 SLA ${sla} 小时`,
              expectStatus: [row.status as never],
              resetStageTimer: false,
              // 幂等键含日期桶：同一环节每天最多一条，避免扫描周期内反复写
              idempotencyKey: `TIMEOUT:${row.id}:${stage}:${bucket}`,
            });
            // 幂等命中（本日已升级过）→ 不重复提醒、不重复计数
            if (outcome.duplicated) {
              result.skipped += 1;
              continue;
            }
            await this.notifyTimeout(row, stage, Math.round(hours), sla, live);
            result.escalated += 1;
          } catch (e: any) {
            result.errors.push({ applicationId: row.id, message: String(e?.message ?? e).slice(0, 200) });
          }
        }

        if (rows.length < live.scanPageSize) break;
        cursor = rows[rows.length - 1].id;
        // 防御：迭代上限（每页 scanPageSize 条，1000 次即覆盖 1000×页大小 行），避免极端长尾下长时间占用
        if (++iter > 1000) break;
      }
      result.durationMs = Date.now() - t0;

      // U7 修复：把扫描结果落为可观测指标，确保异常发生时能正确生成并上报（原实现无任何指标）。
      this.recordMetrics(result);

      this.logger.log(
        `超时扫描完成：扫描 ${result.scanned} 条，升级 ${result.escalated} 条，跳过 ${result.skipped} 条，异常 ${result.errors.length} 条，耗时 ${result.durationMs}ms`,
      );
      if (result.errors.length) {
        this.logger.warn(`超时扫描存在 ${result.errors.length} 条异常：${JSON.stringify(result.errors.slice(0, 5))}`);
      }
      return result;
    } finally {
      this.scanning = false;
    }
  }

  /**
   * 申请人催办（T14）。
   * 冷却期内重复催办返回 429 语义的 BadRequest（避免刷屏）。
   */
  async remind(
    applicationId: string,
    actor: { id: string; role: ActorRole; name?: string | null },
    note?: string,
  ) {
    const app = await this.prisma.qualificationApplication.findUnique({
      where: { id: applicationId },
      select: { id: true, status: true, userId: true, regionPath: true, kind: true, stageEnteredAt: true },
    });
    if (!app) throw new NotFoundException('申请不存在');
    if (!['FIRST_PENDING', 'FIRST_PASSED', 'FINAL_PENDING'].includes(app.status)) {
      throw new BadRequestException('当前申请状态不可催办');
    }
    const live = await this.ops.getEffective();
    const stage = STATUS_STAGE[app.status] ?? 'SUBMIT';
    const sla = live.slaHours[stage] ?? 0;

    // 冷却校验：最近一次 REMIND 落在冷却期内 → 拒绝
    const last = await this.prisma.qualificationTransition.findFirst({
      where: { applicationId, action: 'REMIND', toStatus: app.status },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    if (last && live.remindCooldownHours > 0) {
      const hours = (Date.now() - last.createdAt.getTime()) / 3600_000;
      if (hours < live.remindCooldownHours) {
        throw new BadRequestException(
          `催办过于频繁，请 ${Math.ceil(live.remindCooldownHours - hours)} 小时后再试`,
        );
      }
    }

    const outcome = await this.pipeline.transition({
      applicationId,
      action: 'REMIND',
      actor,
      reason: note?.trim() || `申请人催办（${stage} 环节，SLA ${sla || '—'} 小时）`,
      expectStatus: [app.status as never],
      resetStageTimer: false,
    });

    await this.notifyRemind(app, stage);
    return { ok: true, duplicated: outcome.duplicated, stage, transitionId: outcome.transitionId };
  }

  /* ══════════════ 通知投递（失败不阻断主流程） ══════════════ */

  private async notifyTimeout(
    app: { id: string; kind: string; regionPath: string | null },
    stage: PipelineStage,
    hours: number,
    sla: number,
    live: { escalateToAdmin: boolean },
  ) {
    const layer = app.kind === 'agent' ? '代理商' : '服务商';
    const code = app.id.slice(-6).toUpperCase();
    const title = `资格申请审批超时提醒 · ${layer}（${code}）`;
    const content = `${stage === 'FIRST_REVIEW' ? '代理商一审' : '管理总台终审'}已停留 ${hours} 小时，超过 SLA ${sla} 小时，请尽快处理。`;
    try {
      if (stage === 'FIRST_REVIEW') {
        const agentId = await this.pipeline.resolveAgentId(app.regionPath);
        if (agentId) {
          await this.prisma.message.create({
            data: {
              type: 'NOTICE',
              scope: 'USER',
              recipientId: agentId,
              authorRole: 'ADMIN',
              title,
              content,
              status: 'PUBLISHED',
              bizType: 'QUALIFICATION_TIMEOUT',
              bizId: app.id,
            } as never,
          });
        }
        // 一审超时一律升级总台（无辖区覆盖时尤其需要总台代位）
        if (live.escalateToAdmin || !agentId) {
          await this.prisma.message.create({
            data: {
              type: 'NOTICE',
              scope: 'OWN',
              targetRole: 'ADMIN',
              authorRole: 'ADMIN',
              title: `资格申请一审超时升级 · ${layer}（${code}）`,
              content: agentId
                ? `一审已超时 ${hours} 小时，请总台督办。`
                : `该申请所在区域暂无代理商覆盖，且已停留 ${hours} 小时，请总台代位一审。`,
              status: 'PUBLISHED',
              bizType: 'QUALIFICATION_TIMEOUT',
              bizId: app.id,
            } as never,
          });
        }
      } else {
        await this.prisma.message.create({
          data: {
            type: 'NOTICE',
            scope: 'OWN',
            targetRole: 'ADMIN',
            title,
            content,
            status: 'PUBLISHED',
            bizType: 'QUALIFICATION_TIMEOUT',
            bizId: app.id,
          } as never,
        });
      }
    } catch (e: any) {
      this.logger.error(`超时提醒投递失败 app=${app.id}：${e?.message}`);
    }
  }

  private async notifyRemind(
    app: { id: string; kind: string; regionPath?: string | null },
    stage: PipelineStage,
  ) {
    const layer = app.kind === 'agent' ? '代理商' : '服务商';
    const code = app.id.slice(-6).toUpperCase();
    try {
      if (stage === 'FIRST_REVIEW') {
        const agentId = await this.pipeline.resolveAgentId(app.regionPath ?? null);
        await this.prisma.message.create({
          data: {
            type: 'NOTICE',
            scope: agentId ? 'USER' : 'OWN',
            ...(agentId ? { recipientId: agentId } : { targetRole: 'ADMIN' }),
            authorRole: 'ADMIN',
            title: `申请人催办 · ${layer}（${code}）`,
            content: '申请人催办了资格申请的一审环节，请尽快处理。',
            status: 'PUBLISHED',
            bizType: 'QUALIFICATION_REMIND',
            bizId: app.id,
          } as never,
        });
      } else {
        await this.prisma.message.create({
          data: {
            type: 'NOTICE',
            scope: 'OWN',
            targetRole: 'ADMIN',
            authorRole: 'ADMIN',
            title: `申请人催办 · ${layer}（${code}）`,
            content: '申请人催办了资格申请，请尽快处理。',
            status: 'PUBLISHED',
            bizType: 'QUALIFICATION_REMIND',
            bizId: app.id,
          } as never,
        });
      }
    } catch (e: any) {
      this.logger.error(`催办提醒投递失败 app=${app.id}：${e?.message}`);
    }
  }
}
