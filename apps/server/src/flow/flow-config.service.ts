import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { flowConfig as baseCfg } from './flow.config';
import { FLOW_DEFINITIONS } from '@h5design/flow-core';
import type { FlowKind, FlowStatus } from '@h5design/flow-core';

/**
 * 流转模块「运营配置」覆盖层服务（任务 T26 —— 对应文档 §12 / §17.2）。
 *
 * 分层（与 QualificationOperationalConfigService 同构）：
 *   L1 env 基线   → `flow.config.ts` 的 `flowConfig`（部署期固定）；
 *   L2 DB 单例    → `flow_operational_config` 表（id='global'），仅存运营期可调覆盖；
 *   取值优先级     → **DB > env**。缺行回落 env，与改造前行为完全一致。
 *
 * 缓存：读路径带 30s TTL，写路径主动失效，避免每次扫描都打库。
 * 注意：本服务**不**持有业务状态，只负责把「可调旋钮」从代码里抽出来给运营面板用。
 */
@Injectable()
export class FlowConfigService {
  private readonly logger = new Logger('FlowOpsConfig');
  private static readonly CACHE_TTL_MS = 30_000;
  /** 数值型字段的取值范围（与 env 层 num() 上下限一致） */
  private static readonly LIMITS: Record<string, [number, number]> = {
    scanIntervalMs: [30_000, 24 * 3600_000],
    scanPageSize: [10, 2000],
    scanMaxActionsPerRun: [10, 5000],
    remindCooldownHours: [0, 24 * 30],
    orphanTtlHours: [1, 24 * 30],
    defaultPageSize: [1, 100],
    maxPageSize: [1, 500],
    maxBatchReview: [1, 500],
  };

  private cache: { row: OpsRow | null; expires: number } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  private async loadRow(): Promise<OpsRow | null> {
    const cached = this.cache;
    if (cached && cached.expires > Date.now()) return cached.row;
    const row = await this.prisma.flowOperationalConfig.findUnique({ where: { id: 'global' } });
    this.cache = { row: row ?? null, expires: Date.now() + FlowConfigService.CACHE_TTL_MS };
    return row ?? null;
  }

  /** 合并后的有效配置：env 基线 + DB 覆盖 */
  async getEffective(): Promise<EffectiveFlowConfig> {
    const row = await this.loadRow();
    return {
      scanEnabled: row ? row.scanEnabled : baseCfg.scanEnabled,
      scanIntervalMs: row ? row.scanIntervalMs : baseCfg.scanIntervalMs,
      scanPageSize: row ? row.scanPageSize : baseCfg.scanPageSize,
      scanMaxActionsPerRun: row ? row.scanMaxActionsPerRun : baseCfg.scanMaxActionsPerRun,
      expireScanEnabled: row ? row.expireScanEnabled : baseCfg.expireScanEnabled,
      escalateToAdmin: row ? row.escalateToAdmin : baseCfg.escalateToAdmin,
      remindCooldownHours: row ? row.remindCooldownHours : baseCfg.remindCooldownHours,
      orphanTtlHours: row ? row.orphanTtlHours : baseCfg.orphanTtlHours,
      defaultPageSize: row ? row.defaultPageSize : baseCfg.defaultPageSize,
      maxPageSize: row ? row.maxPageSize : baseCfg.maxPageSize,
      maxBatchReview: row ? row.maxBatchReview : baseCfg.maxBatchReview,
      notifyStrict: row ? row.notifyStrict : baseCfg.notifyStrict,
      slaOverrides: (row?.slaOverrides as EffectiveFlowConfig['slaOverrides']) ?? null,
      overridden: !!row,
      updatedAt: row?.updatedAt?.toISOString?.() ?? null,
      updatedBy: row?.updatedBy ?? null,
    };
  }

  /**
   * 解析某 (kind, status) 的 SLA 小时数：
   *   DB 覆盖优先；覆盖中显式置 0 即关闭该环节 SLA；缺覆盖回落定义默认值（FLOW_DEFINITIONS）。
   */
  resolveSla(kind: FlowKind, status: FlowStatus, eff: EffectiveFlowConfig): number {
    const ov = eff.slaOverrides?.[kind]?.[status];
    if (typeof ov === 'number') return ov;
    return FLOW_DEFINITIONS[kind].slaHours[status] ?? 0;
  }

  private validate(patch: FlowConfigPatch): void {
    for (const key of Object.keys(patch) as (keyof FlowConfigPatch)[]) {
      if (key === 'slaOverrides') continue;
      const v = patch[key];
      if (typeof v === 'boolean') continue;
      const num = Number(v);
      if (!Number.isFinite(num)) throw new BadRequestException(`运营配置项 ${key} 必须为数字或布尔`);
      const limit = FlowConfigService.LIMITS[key];
      if (limit && (num < limit[0] || num > limit[1])) {
        throw new BadRequestException(`运营配置项 ${key} 超出允许范围 [${limit[0]}, ${limit[1]}]`);
      }
    }
    if (patch.slaOverrides != null) {
      const ov = patch.slaOverrides as Record<string, Record<string, unknown>>;
      for (const kind of Object.keys(ov)) {
        if (!(kind in FLOW_DEFINITIONS)) throw new BadRequestException(`未知 kind: ${kind}`);
        for (const status of Object.keys(ov[kind])) {
          const val = Number(ov[kind][status]);
          if (!Number.isFinite(val) || val < 0 || val > 24 * 365) {
            throw new BadRequestException(`slaOverrides.${kind}.${status} 必须为 [0, ${24 * 365}] 内的数字`);
          }
        }
      }
    }
  }

  /** 部分更新（与环境变量基线合并后整行 upsert，避免漏写未改字段） */
  async update(
    patch: FlowConfigPatch,
    actor?: { id?: string; name?: string } | null,
  ): Promise<EffectiveFlowConfig> {
    this.validate(patch);
    const current = await this.getEffective();
    const next = {
      scanEnabled: patch.scanEnabled ?? current.scanEnabled,
      scanIntervalMs: patch.scanIntervalMs ?? current.scanIntervalMs,
      scanPageSize: patch.scanPageSize ?? current.scanPageSize,
      scanMaxActionsPerRun: patch.scanMaxActionsPerRun ?? current.scanMaxActionsPerRun,
      expireScanEnabled: patch.expireScanEnabled ?? current.expireScanEnabled,
      escalateToAdmin: patch.escalateToAdmin ?? current.escalateToAdmin,
      remindCooldownHours: patch.remindCooldownHours ?? current.remindCooldownHours,
      orphanTtlHours: patch.orphanTtlHours ?? current.orphanTtlHours,
      defaultPageSize: patch.defaultPageSize ?? current.defaultPageSize,
      maxPageSize: patch.maxPageSize ?? current.maxPageSize,
      maxBatchReview: patch.maxBatchReview ?? current.maxBatchReview,
      notifyStrict: patch.notifyStrict ?? current.notifyStrict,
      slaOverrides: (patch.slaOverrides ?? current.slaOverrides) ?? undefined,
      updatedBy: actor?.id ?? actor?.name ?? null,
    };
    await this.prisma.flowOperationalConfig.upsert({
      where: { id: 'global' },
      create: { id: 'global', ...next },
      update: next,
    });
    this.cache = null;
    this.logger.log(`流转运营配置已更新 by ${actor?.id ?? actor?.name ?? '?'}：${JSON.stringify(patch)}`);
    return this.getEffective();
  }

  /** 回落环境变量默认值（删除覆盖行） */
  async reset(actor?: { id?: string; name?: string } | null): Promise<EffectiveFlowConfig> {
    await this.prisma.flowOperationalConfig.deleteMany({ where: { id: 'global' } });
    this.cache = null;
    this.logger.log(`流转运营配置已回落环境变量默认值 by ${actor?.id ?? actor?.name ?? '?'}`);
    return this.getEffective();
  }
}

interface OpsRow {
  id: string;
  scanEnabled: boolean;
  scanIntervalMs: number;
  scanPageSize: number;
  scanMaxActionsPerRun: number;
  expireScanEnabled: boolean;
  escalateToAdmin: boolean;
  remindCooldownHours: number;
  orphanTtlHours: number;
  defaultPageSize: number;
  maxPageSize: number;
  maxBatchReview: number;
  notifyStrict: boolean;
  slaOverrides: unknown;
  updatedAt: Date;
  updatedBy: string | null;
}

export interface EffectiveFlowConfig {
  scanEnabled: boolean;
  scanIntervalMs: number;
  scanPageSize: number;
  scanMaxActionsPerRun: number;
  expireScanEnabled: boolean;
  escalateToAdmin: boolean;
  remindCooldownHours: number;
  orphanTtlHours: number;
  defaultPageSize: number;
  maxPageSize: number;
  maxBatchReview: number;
  notifyStrict: boolean;
  slaOverrides: Record<FlowKind, Partial<Record<FlowStatus, number>>> | null;
  /** 是否已存在数据库覆盖行 */
  overridden: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export type FlowConfigPatch = Partial<{
  scanEnabled: boolean;
  scanIntervalMs: number;
  scanPageSize: number;
  scanMaxActionsPerRun: number;
  expireScanEnabled: boolean;
  escalateToAdmin: boolean;
  remindCooldownHours: number;
  orphanTtlHours: number;
  defaultPageSize: number;
  maxPageSize: number;
  maxBatchReview: number;
  notifyStrict: boolean;
  slaOverrides: Record<FlowKind, Partial<Record<FlowStatus, number>>>;
}>;
