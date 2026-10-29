import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { qualificationConfig as baseCfg } from './qualification.config';
import type { PipelineStage } from '@h5design/qualification';

/**
 * 入驻 / 升级管线「运营配置」覆盖层服务。
 *
 * 职责：把 SLA / 超时扫描 / 催办家族的可调参数从「纯环境变量」下沉到数据库，
 * 使运营端可在运行期读写而**无需重启 / 改码**。
 *
 * 覆盖语义（低风险）：
 *  - 环境变量提供基线值；
 *  - 数据库单例行（`id='global'`）仅存**显式覆盖**；
 *  - 缺行 → 回落环境变量（与改造前行为完全一致）。
 *
 * 缓存：读路径带 30s TTL，写路径（update/reset）主动失效，避免每次扫描都打库。
 */
@Injectable()
export class QualificationOperationalConfigService {
  private readonly logger = new Logger('QualificationOpsConfig');
  private static readonly CACHE_TTL_MS = 30_000;
  /** 字段范围约束，与环境变量层 `num()` 保持一致的上下限 */
  private static readonly LIMITS: Record<string, [number, number]> = {
    slaFirstReviewHours: [0, 24 * 365],
    slaFinalReviewHours: [0, 24 * 365],
    scanIntervalMs: [30_000, 24 * 3600_000],
    scanPageSize: [10, 2000],
    remindCooldownHours: [0, 24 * 30],
  };

  private cache: { row: OpsRow | null; expires: number } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  /** 读取数据库覆盖行（带 TTL 缓存）；缺行返回 null（调用方回落环境变量） */
  private async loadRow(): Promise<OpsRow | null> {
    const cached = this.cache;
    if (cached && cached.expires > Date.now()) return cached.row;
    const row = await this.prisma.qualificationOperationalConfig.findUnique({ where: { id: 'global' } });
    this.cache = { row: row ?? null, expires: Date.now() + QualificationOperationalConfigService.CACHE_TTL_MS };
    return row ?? null;
  }

  /** 合并后的有效配置：环境变量基线 + 数据库覆盖 */
  async getEffective(): Promise<EffectiveSlaConfig> {
    const row = await this.loadRow();
    return {
      slaHours: {
        ...baseCfg.slaHours,
        FIRST_REVIEW: row ? row.slaFirstReviewHours : baseCfg.slaHours.FIRST_REVIEW,
        FINAL_REVIEW: row ? row.slaFinalReviewHours : baseCfg.slaHours.FINAL_REVIEW,
      },
      scanEnabled: row ? row.scanEnabled : baseCfg.scanEnabled,
      scanIntervalMs: row ? row.scanIntervalMs : baseCfg.scanIntervalMs,
      scanPageSize: row ? row.scanPageSize : baseCfg.scanPageSize,
      escalateToAdmin: row ? row.escalateToAdmin : baseCfg.escalateToAdmin,
      remindCooldownHours: row ? row.remindCooldownHours : baseCfg.remindCooldownHours,
      overridden: !!row,
      updatedAt: row?.updatedAt?.toISOString?.() ?? null,
      updatedBy: row?.updatedBy ?? null,
    };
  }

  private validate(patch: OpsConfigPatch): void {
    for (const key of Object.keys(patch) as (keyof OpsConfigPatch)[]) {
      const v = patch[key];
      if (key === 'scanEnabled' || key === 'escalateToAdmin') {
        if (typeof v !== 'boolean') throw new BadRequestException(`运营配置项 ${key} 必须为布尔值`);
        continue;
      }
      const num = Number(v);
      if (!Number.isFinite(num)) throw new BadRequestException(`运营配置项 ${key} 必须为数字`);
      const limit = QualificationOperationalConfigService.LIMITS[key];
      if (limit && (num < limit[0] || num > limit[1])) {
        throw new BadRequestException(`运营配置项 ${key} 超出允许范围 [${limit[0]}, ${limit[1]}]`);
      }
    }
  }

  /** 部分更新（与环境变量基线合并后整行 upsert，避免漏写未改字段） */
  async update(
    patch: OpsConfigPatch,
    actor?: { id?: string; name?: string } | null,
  ): Promise<EffectiveSlaConfig> {
    this.validate(patch);
    const current = await this.getEffective();
    const next = {
      slaFirstReviewHours: patch.slaFirstReviewHours ?? current.slaHours.FIRST_REVIEW,
      slaFinalReviewHours: patch.slaFinalReviewHours ?? current.slaHours.FINAL_REVIEW,
      scanEnabled: patch.scanEnabled ?? current.scanEnabled,
      scanIntervalMs: patch.scanIntervalMs ?? current.scanIntervalMs,
      scanPageSize: patch.scanPageSize ?? current.scanPageSize,
      escalateToAdmin: patch.escalateToAdmin ?? current.escalateToAdmin,
      remindCooldownHours: patch.remindCooldownHours ?? current.remindCooldownHours,
      updatedBy: actor?.id ?? actor?.name ?? null,
    };
    await this.prisma.qualificationOperationalConfig.upsert({
      where: { id: 'global' },
      create: { id: 'global', ...next },
      update: next,
    });
    this.cache = null;
    this.logger.log(`运营配置已更新 by ${actor?.id ?? actor?.name ?? '?'}：${JSON.stringify(patch)}`);
    return this.getEffective();
  }

  /** 回落环境变量默认值（删除覆盖行） */
  async reset(actor?: { id?: string; name?: string } | null): Promise<EffectiveSlaConfig> {
    await this.prisma.qualificationOperationalConfig.deleteMany({ where: { id: 'global' } });
    this.cache = null;
    this.logger.log(`运营配置已回落环境变量默认值 by ${actor?.id ?? actor?.name ?? '?'}`);
    return this.getEffective();
  }
}

interface OpsRow {
  id: string;
  slaFirstReviewHours: number;
  slaFinalReviewHours: number;
  scanEnabled: boolean;
  scanIntervalMs: number;
  scanPageSize: number;
  escalateToAdmin: boolean;
  remindCooldownHours: number;
  updatedAt: Date;
  updatedBy: string | null;
}

export interface EffectiveSlaConfig {
  slaHours: Record<PipelineStage, number>;
  scanEnabled: boolean;
  scanIntervalMs: number;
  scanPageSize: number;
  escalateToAdmin: boolean;
  remindCooldownHours: number;
  /** 是否已存在数据库覆盖行 */
  overridden: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export type OpsConfigPatch = Partial<{
  slaFirstReviewHours: number;
  slaFinalReviewHours: number;
  scanEnabled: boolean;
  scanIntervalMs: number;
  scanPageSize: number;
  escalateToAdmin: boolean;
  remindCooldownHours: number;
}>;
