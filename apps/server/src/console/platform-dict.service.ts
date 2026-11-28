import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import type { JwtUser } from '../common/types/jwt-user';
import { CreatePlatformDictDto, UpdatePlatformDictDto } from './dto/platform-dict.dto';

/**
 * 平台标准字典（总台 ADMIN 唯一真源）。
 * 四类同表同入口：部门名称 / 角色名称 / 岗位名称 / 键值对。
 * 🔴 四类稳定标识统一取名称本身：岗位名称只是规范化命名源，不再带 `{层代号}::` 前缀；
 *    岗位设在哪个角色层、岗位编码由「岗位管理」创建岗位时按层生成，字典不承载分层。
 * 🔴 四类均不设适用层：字典只维护标准名称/键值对，分层归属由各业务模块负责；写操作一律清空 orgType。
 * 🔴 code / category 创建后不可变；所有写操作写审计。
 */
@Injectable()
export class PlatformDictService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(params: { category?: string; keyword?: string; status?: string }) {
    const where: any = {};
    if (params.category) where.category = params.category;
    if (params.status) where.status = params.status;
    if (params.keyword) {
      const kw = params.keyword.trim();
      where.OR = [
        { name: { contains: kw, mode: 'insensitive' } },
        { code: { contains: kw, mode: 'insensitive' } },
        { value: { contains: kw, mode: 'insensitive' } },
      ];
    }
    const rows = await this.prisma.platformDict.findMany({
      where,
      orderBy: [{ category: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map((r) => this.view(r));
  }

  async create(actor: JwtUser, dto: CreatePlatformDictDto) {
    const name = (dto.name ?? '').trim();
    if (!name) throw new BadRequestException('字典名称必填');
    // 🔴 四类字典均不设适用层：忽略前端任何 orgType 传值，统一清空
    const code = this.resolveCode(dto.category, name, dto.code);
    const dup = await this.prisma.platformDict.findUnique({
      where: { category_code: { category: dto.category, code } },
    });
    if (dup) throw new ConflictException(`字典标识已存在：${code}`);

    if (dto.category === 'KEY_VALUE' && !(dto.value ?? '').trim()) {
      throw new BadRequestException('键值对的「值」必填');
    }

    const created = await this.prisma.platformDict.create({
      data: {
        category: dto.category,
        code,
        name,
        value: dto.value?.trim() || null,
        orgType: null,
        status: dto.status ?? 'ACTIVE',
        remark: dto.remark || null,
      },
    });
    await this.audit.log({
      actor,
      action: 'PLATFORM_DICT_CREATE',
      targetType: 'PLATFORM_DICT',
      targetId: created.id,
      reason: dto.remark,
      after: this.view(created),
    });
    return this.view(created);
  }

  async update(actor: JwtUser, id: string, dto: UpdatePlatformDictDto) {
    const before = await this.ensureExists(id);
    if (dto.name !== undefined && !(dto.name ?? '').trim()) {
      throw new BadRequestException('字典名称必填');
    }
    if (before.category === 'KEY_VALUE' && dto.value !== undefined && !(dto.value ?? '').trim()) {
      throw new BadRequestException('键值对的「值」必填');
    }
    // 🔴 code / category 是稳定标识，忽略前端传入，永不改写
    const updated = await this.prisma.platformDict.update({
      where: { id },
      data: {
        name: dto.name?.trim() ?? before.name,
        value: dto.value !== undefined ? (dto.value.trim() || null) : before.value,
        // 🔴 四类字典均不设适用层：忽略传入并清空历史值
        orgType: null,
        status: dto.status ?? before.status,
        remark: dto.remark !== undefined ? (dto.remark || null) : before.remark,
      },
    });
    await this.audit.log({
      actor,
      action: 'PLATFORM_DICT_UPDATE',
      targetType: 'PLATFORM_DICT',
      targetId: id,
      reason: dto.remark,
      before: this.view(before),
      after: this.view(updated),
    });
    return this.view(updated);
  }

  async remove(actor: JwtUser, id: string) {
    const before = await this.ensureExists(id);
    await this.prisma.platformDict.delete({ where: { id } });
    await this.audit.log({
      actor,
      action: 'PLATFORM_DICT_DELETE',
      targetType: 'PLATFORM_DICT',
      targetId: id,
      reason: `删除字典项：${before.name}（${before.code}）`,
      before: this.view(before),
    });
    return { id };
  }

  /** 四类留空标识统一以名称作稳定标识；分层/编码已在「岗位管理」生成，字典不再承载分层。 */
  private resolveCode(category: string, name: string, provided?: string) {
    const explicit = (provided ?? '').trim();
    if (explicit) return explicit;
    return name;
  }

  private async ensureExists(id: string) {
    const row = await this.prisma.platformDict.findUnique({ where: { id } });
    if (!row) throw new NotFoundException(`字典项不存在：${id}`);
    return row;
  }

  private view(r: any) {
    return {
      id: r.id,
      category: r.category,
      code: r.code,
      name: r.name,
      value: r.value,
      orgType: r.orgType,
      status: r.status,
      remark: r.remark,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }
}
