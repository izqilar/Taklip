import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import type { JwtUser } from '../common/types/jwt-user';
import {
  CreateProfileTagDto,
  UpdateProfileTagDto,
  SetProfileTagStatusDto,
} from './dto/profile-tag.dto';

const LOCALES = ['zh-CN', 'en', 'kk-CN', 'ky-CN', 'ug', 'uz-CN'];

/**
 * 用户画像标签字典服务（总台唯一真源）。
 * 铁律：停用不删除；口径变更升版本并写快照；任何变更写审计；
 *       code 稳定不可变（改名 = 新建 + 旧停用 + 映射，由调用方维护映射）。
 * 只读下发：listActive() 供四视角消费，ADMIN 之外不可写。
 */
@Injectable()
export class ProfileTagService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** 全量列表（含 DRAFT/DISABLED），按 dimension + level + sortOrder 排序 */
  async listAll() {
    const rows = await this.prisma.profileTag.findMany({
      orderBy: [{ dimension: 'asc' }, { level: 'asc' }, { sortOrder: 'asc' }],
    });
    return rows.map((r) => this.view(r));
  }

  /** 只读下发：仅 ACTIVE 标签，供四视角消费 */
  async listActive() {
    const rows = await this.prisma.profileTag.findMany({
      where: { status: 'ACTIVE' },
      orderBy: [{ dimension: 'asc' }, { level: 'asc' }, { sortOrder: 'asc' }],
    });
    return rows.map((r) => this.view(r));
  }

  /** 单标签版本历史 */
  async versions(id: string) {
    await this.ensureExists(id);
    return this.prisma.profileTagVersion.findMany({
      where: { tagId: id },
      orderBy: { version: 'desc' },
    });
  }

  async create(actor: JwtUser, dto: CreateProfileTagDto) {
    const code = (dto.code ?? '').trim();
    if (!code) throw new BadRequestException('稳定标识 code 必填');
    this.validateLabels(dto.labels);
    this.validateViewScope(dto.viewScope);

    const dup = await this.prisma.profileTag.findUnique({ where: { code } });
    if (dup) throw new ConflictException(`标签标识已存在：${code}`);

    // 口径三要素：L2 需 definition 完整；L1/L3 不强制
    if (dto.level === 'L2') this.validateDefinition(dto.definition);

    const created = await this.prisma.profileTag.create({
      data: {
        code,
        dimension: dto.dimension,
        level: dto.level,
        parentCode: dto.parentCode || null,
        labels: dto.labels as any,
        definition: dto.definition ?? null,
        positives: (dto.positives ?? []) as any,
        negatives: (dto.negatives ?? []) as any,
        sourceType: dto.sourceType,
        sensitivity: dto.sensitivity,
        viewScope: dto.viewScope as any,
        status: dto.status ?? 'DRAFT',
        version: 1,
        sortOrder: dto.sortOrder ?? 0,
        remark: dto.reason,
        effectiveFrom: (dto.status ?? 'DRAFT') === 'ACTIVE' ? new Date() : null,
      },
    });

    // 首版快照 v1
    await this.prisma.profileTagVersion.create({
      data: {
        tagId: created.id,
        version: 1,
        snapshot: this.view(created) as any,
        reason: dto.reason,
        operatorId: actor.id,
      },
    });

    await this.audit.log({
      actor,
      action: 'PROFILE_TAG_CREATE',
      targetType: 'PROFILE_TAG',
      targetId: created.id,
      reason: dto.reason,
      after: this.view(created),
    });

    return this.view(created);
  }

  /** 口径更新：升版本 + 写快照 + 审计。status 变更请走 setStatus。 */
  async update(actor: JwtUser, id: string, dto: UpdateProfileTagDto) {
    const before = await this.ensureExists(id);

    if (dto.labels) this.validateLabels(dto.labels);
    if (dto.viewScope) this.validateViewScope(dto.viewScope);
    if (dto.definition !== undefined && (dto.definition || '').trim()) {
      this.validateDefinition(dto.definition);
    }
    if (dto.parentCode && dto.parentCode === before.code) {
      throw new BadRequestException('L3 的 parentCode 不能指向自身');
    }

    const next = await this.prisma.$transaction(async (tx) => {
      const nextVersion = before.version + 1;
      const updated = await tx.profileTag.update({
        where: { id },
        data: {
          dimension: dto.dimension ?? before.dimension,
          level: dto.level ?? before.level,
          parentCode: dto.parentCode === null ? null : (dto.parentCode ?? before.parentCode),
          labels: (dto.labels ?? before.labels) as any,
          definition: dto.definition !== undefined ? (dto.definition || null) : before.definition,
          positives: (dto.positives ?? before.positives) as any,
          negatives: (dto.negatives ?? before.negatives) as any,
          sourceType: dto.sourceType ?? before.sourceType,
          sensitivity: dto.sensitivity ?? before.sensitivity,
          viewScope: (dto.viewScope ?? before.viewScope) as any,
          sortOrder: dto.sortOrder ?? before.sortOrder,
          version: nextVersion,
          remark: dto.reason,
        },
      });
      await tx.profileTagVersion.create({
        data: {
          tagId: id,
          version: nextVersion,
          snapshot: this.view(updated) as any,
          reason: dto.reason,
          operatorId: actor.id,
        },
      });
      return updated;
    });

    await this.audit.log({
      actor,
      action: 'PROFILE_TAG_UPDATE',
      targetType: 'PROFILE_TAG',
      targetId: id,
      reason: dto.reason,
      before: this.view(before),
      after: this.view(next),
    });
    return this.view(next);
  }

  /** 启停：不升版本（口径未改），写审计；停用即置 effectiveTo */
  async setStatus(actor: JwtUser, id: string, dto: SetProfileTagStatusDto) {
    const before = await this.ensureExists(id);
    if (before.status === dto.status) return this.view(before);

    const now = new Date();
    const updated = await this.prisma.profileTag.update({
      where: { id },
      data: {
        status: dto.status,
        effectiveFrom: dto.status === 'ACTIVE' ? (before.effectiveFrom ?? now) : before.effectiveFrom,
        effectiveTo: dto.status === 'DISABLED' ? now : null,
        remark: dto.reason,
        // 注意：不升 version —— 停用/启用不改口径
      },
    });

    await this.audit.log({
      actor,
      action: `PROFILE_TAG_STATUS_${dto.status}`,
      targetType: 'PROFILE_TAG',
      targetId: id,
      reason: dto.reason,
      before: { status: before.status, version: before.version },
      after: { status: updated.status, version: updated.version },
    });
    return this.view(updated);
  }

  private async ensureExists(id: string) {
    const row = await this.prisma.profileTag.findUnique({ where: { id } });
    if (!row) throw new NotFoundException(`画像标签不存在：${id}`);
    return row;
  }

  private validateLabels(labels: Record<string, string>) {
    if (!labels || typeof labels !== 'object') {
      throw new BadRequestException('6 语显示名 labels 必填');
    }
    const missing = LOCALES.filter((l) => !(labels[l] || '').trim());
    if (missing.length) {
      throw new BadRequestException(`显示名缺少语种：${missing.join(', ')}`);
    }
  }

  private validateViewScope(scope: string[]) {
    if (!Array.isArray(scope) || scope.length === 0) {
      throw new BadRequestException('适用视角 viewScope 至少一项');
    }
    const bad = scope.filter((v) => !['U', 'S', 'A', 'M'].includes(v));
    if (bad.length) throw new BadRequestException(`非法视角：${bad.join(', ')}`);
  }

  private validateDefinition(definition?: string) {
    const text = (definition ?? '').trim();
    if (!text || !text.includes('｜') || text.split('｜').length < 3) {
      throw new BadRequestException('L2 标签口径需含三要素（适用对象｜判定条件｜排除条件）');
    }
  }

  private view(r: any) {
    return {
      id: r.id,
      code: r.code,
      dimension: r.dimension,
      level: r.level,
      parentCode: r.parentCode,
      labels: r.labels,
      definition: r.definition,
      positives: r.positives,
      negatives: r.negatives,
      sourceType: r.sourceType,
      sensitivity: r.sensitivity,
      viewScope: r.viewScope,
      status: r.status,
      version: r.version,
      effectiveFrom: r.effectiveFrom,
      effectiveTo: r.effectiveTo,
      sortOrder: r.sortOrder,
      remark: r.remark,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }
}
