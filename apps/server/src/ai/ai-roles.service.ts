import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { Prisma } from '../../prisma/prisma-client';
import { CreateRoleDto, UpdateRoleDto } from './ai.dto';

/** 前端 Context 使用的精简角色（供 scene → role 解析） */
export interface AiRenderRoleLite {
  key: string;
  name: string;
  scene: string;
  persona: string;
  defaultTone: string;
  constraints?: string | null;
}

@Injectable()
export class AiRolesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(): Promise<unknown[]> {
    return this.prisma.aiRenderRole.findMany({
      orderBy: [{ scene: 'asc' }, { priority: 'desc' }, { createdAt: 'asc' }],
    });
  }

  /** 管理员详情：单条（不脱敏，纯内部配置） */
  async get(id: string): Promise<unknown> {
    const row = await this.prisma.aiRenderRole.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('渲染角色不存在');
    return row;
  }

  /** 新增：key 唯一，冲突转 400 */
  async create(dto: CreateRoleDto): Promise<unknown> {
    try {
      return await this.prisma.aiRenderRole.create({
        data: {
          key: dto.key,
          name: dto.name,
          scene: dto.scene,
          persona: dto.persona,
          defaultTone: dto.defaultTone ?? 'formal',
          constraints: dto.constraints ?? null,
          enabled: dto.enabled ?? true,
          priority: dto.priority ?? 0,
        },
      });
    } catch (e) {
      if (e instanceof Error && (e as { code?: string }).code === 'P2002') {
        throw new BadRequestException(`场景键「${dto.key}」已存在，请更换`);
      }
      throw e;
    }
  }

  async update(id: string, dto: UpdateRoleDto): Promise<unknown> {
    await this.get(id);
    const data: Prisma.AiRenderRoleUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.scene !== undefined) data.scene = dto.scene;
    if (dto.persona !== undefined) data.persona = dto.persona;
    if (dto.defaultTone !== undefined) data.defaultTone = dto.defaultTone;
    if (dto.constraints !== undefined) data.constraints = dto.constraints;
    if (dto.enabled !== undefined) data.enabled = dto.enabled;
    if (dto.priority !== undefined) data.priority = Number(dto.priority);
    return this.prisma.aiRenderRole.update({ where: { id }, data });
  }

  async delete(id: string): Promise<{ id: string }> {
    await this.get(id);
    // 仅删除引用，不影响历史润色结果
    await this.prisma.aiRenderRole.delete({ where: { id } });
    return { id };
  }

  /** 前端 Context：返回所有 enabled 的角色精简数组 */
  async listEnabledLite(): Promise<AiRenderRoleLite[]> {
    const rows = await this.prisma.aiRenderRole.findMany({
      where: { enabled: true },
      orderBy: [{ scene: 'asc' }, { priority: 'desc' }],
    });
    return rows.map((r) => ({
      key: r.key,
      name: r.name,
      scene: r.scene,
      persona: r.persona,
      defaultTone: r.defaultTone,
      constraints: r.constraints,
    }));
  }

  /**
   * 解析某调用场景命中的渲染角色（优先级：显式 role > scene 映射 > 无）。
   * scene 命中多角色时取 priority 最大者；无命中返回 undefined（走通用润色）。
   */
  async resolveRole(
    scene?: string,
    roleKey?: string,
  ): Promise<AiRenderRoleLite | undefined> {
    if (roleKey) {
      const row = await this.prisma.aiRenderRole.findFirst({
        where: { key: roleKey, enabled: true },
        orderBy: { priority: 'desc' },
      });
      if (row) return this.toLite(row);
    }
    if (scene) {
      const row = await this.prisma.aiRenderRole.findFirst({
        where: { scene, enabled: true },
        orderBy: { priority: 'desc' },
      });
      if (row) return this.toLite(row);
    }
    return undefined;
  }

  private toLite(r: {
    key: string;
    name: string;
    scene: string;
    persona: string;
    defaultTone: string;
    constraints?: string | null;
  }): AiRenderRoleLite {
    return {
      key: r.key,
      name: r.name,
      scene: r.scene,
      persona: r.persona,
      defaultTone: r.defaultTone,
      constraints: r.constraints,
    };
  }
}
