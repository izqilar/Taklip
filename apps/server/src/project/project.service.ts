import { Injectable, NotFoundException, HttpException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { Project } from '@h5design/core';
import { createProject, sanitizeSchema, effectiveSchema } from '@h5design/core';
import { recordRecycleItem, clearRecycleItem } from '../recycle/recycle-writer';

@Injectable()
export class ProjectService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * 模板样式冻结闸门（批量生成绑定）：某 Project.id 被任一 state !== 'DRAFT' 的
   * BatchRenderProject 以 templateId 引用 → 该作品已进入批量生成期。
   * 渲染时实时读 draftSchema ?? schema（RenderSnapshot 不存 schema），
   * 绑定后改模板样式会污染后续重渲/续渲，故一律 409 PROJECT_FROZEN 拦截。
   * message 可按场景覆写（如删除场景）。
   */
  private async assertTemplateNotFrozen(
    projectId: string,
    message = '该作品已进入批量生成期，不可修改（如需调整请新建批量任务）',
  ) {
    const ref = await this.prisma.batchRenderProject.findFirst({
      where: { templateId: projectId, state: { not: 'DRAFT' } },
    });
    if (ref) {
      throw new HttpException({ code: 'PROJECT_FROZEN', message }, 409);
    }
  }

  async create(userId: string, dto: { title?: string; schema?: Project }) {
    const schema = dto.schema ?? createProject(dto.title);
    return this.prisma.project.create({
      data: {
        userId,
        title: dto.title ?? schema.title ?? '未命名作品',
        schema: schema as object,
      },
    });
  }

  /**
   * 复制作品（「创建副本」）：基于源作品当前有效内容（draftSchema ?? schema）生成一件
   * 全新、独立的作品。用于批量生成期作品「不想动原稿」的替代路径。
   *
   * 数据流向与不变量：
   * - 新 Project：新 id、同 userId、status='draft'（副本永远是未发布草稿）、
   *   publishCode=null（唯一约束，绝不能沿袭）、viewCount/version 归零、draftSchema=null
   *   （源稿的草稿已合并进 schema，副本从干净的一份线上 schema 开始）。
   * - schema = 源作品有效 schema 过 sanitizeSchema 消毒（与创建路径同口径）。
   * - templateId 沿袭：保留字体授权溯源（付费模板字体使用权不因复制丢失）。
   * - 副本**不继承任何批量绑定**（BatchRenderProject.templateId 不会指向副本），
   *   因此副本不受冻结闸门约束，可正常编辑/保存/发布。
   */
  async copy(userId: string, id: string) {
    const src = await this.prisma.project.findFirst({ where: { id, userId, deletedAt: null } });
    if (!src) throw new NotFoundException('作品不存在');
    const effective =
      src.draftSchema && typeof src.draftSchema === 'object' ? src.draftSchema : src.schema;
    const baseTitle = (src.title ?? '').trim() || '未命名作品';
    const title = /副本$/.test(baseTitle) ? baseTitle : `${baseTitle} 副本`;
    return this.prisma.project.create({
      data: {
        userId,
        title,
        cover: src.cover,
        templateId: src.templateId,
        schema: sanitizeSchema(effective as unknown as Project) as object,
      },
      select: {
        id: true, title: true, cover: true, status: true, version: true,
        createdAt: true, updatedAt: true, publishCode: true, schema: true,
      },
    });
  }

  async findAll(userId: string) {
    const rows = await this.prisma.project.findMany({
      where: { userId, deletedAt: null },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        title: true,
        cover: true,
        status: true,
        version: true,
        updatedAt: true,
        publishCode: true,
        schema: true,
        draftSchema: true,
      },
    });
    // 冻结标记（批量生成期）：任一批量任务（state !== 'DRAFT'以 templateId 引用本作品即是。
    // 一次批量查询覆盖整页，避免 N+1。前端作品列表据此在「编辑」时先弹编辑提示对话框，
    // 而不是等保存/退出时才被 409 挡住。
    const frozenIds = await this.frozenTemplateIds(rows.map((r) => r.id));
    // 方案 A draft/live：列表/缩略图须与编辑器一致——优先展示草稿（若有）。
    // 否则编辑器保存后缩略图仍显示旧版 live schema，用户看到"修改没生效"。
    return rows.map((p) => ({
      ...p,
      schema: effectiveSchema(p.draftSchema, p.schema) as unknown as Project,
      frozen: frozenIds.has(p.id),
    }));
  }

  /** 批量判定作品是否已进入批量生成期（被非 DRAFT 批量任务引用） */
  private async frozenTemplateIds(projectIds: string[]): Promise<Set<string>> {
    if (projectIds.length === 0) return new Set();
    const refs = await this.prisma.batchRenderProject.findMany({
      where: { templateId: { in: projectIds }, state: { not: 'DRAFT' } },
      select: { templateId: true },
    });
    return new Set(refs.map((r) => r.templateId));
  }

  async findOne(id: string, userId: string) {
    const project = await this.prisma.project.findFirst({
      where: { id, userId, deletedAt: null },
    });
    if (!project) throw new NotFoundException('作品不存在');
    // 方案 A draft/live：编辑器以 draftSchema 为工作副本，发布才原子替换线上 schema。
    // 因此加载时优先返回 draftSchema（存在草稿则取草稿），并附带 hasDraft 标记。
    const effective =
      project.draftSchema && typeof project.draftSchema === 'object'
        ? project.draftSchema
        : project.schema;
    // 冻结标记（批量生成期）：信息性字段。作品编辑已按产品决策放行（列表页
    // 「编辑提示」对话框警示后由用户自担风险），此处保留供前端展示/排障。
    const frozen = !!(await this.prisma.batchRenderProject.findFirst({
      where: { templateId: id, state: { not: 'DRAFT' } },
      select: { id: true },
    }));
    return {
      ...project,
      schema: effective as unknown as Project,
      hasDraft: !!project.draftSchema,
      frozen,
    };
  }

  /**
   * 保存草稿（方案 A draft/live）—— 仅写 draftSchema，不动线上 schema。
   * snapshot=true 时额外写入一份版本快照（与历史手动保存行为一致）。
   *
   * 冻结期作品**允许保存**（产品决策）：批量渲染在每次 job 开始时实时读
   * draftSchema ?? schema，RenderSnapshot 只存 recordIds/variableMapping 不存 schema——
   * 只要不改变占位符 key 名称，既有映射与后续重渲/续渲仍有效；改 key 才会让
   * variableMapping 落空（即前端编辑提示对话框警告的「部分自动化内容可能会失效」）。
   * 已进入批量生成期的作品在列表/详情页带 frozen 标记，前端弹窗警示后由用户自担风险。
   */
  async saveDraft(
    id: string,
    userId: string,
    dto: { schema?: Project; title?: string; snapshot?: boolean },
  ) {
    await this.findOne(id, userId);
    const data: { draftSchema?: object; title?: string } = {};
    // 草稿闸口（双闸口之一）：写入草稿前统一消毒，防御 web 内核未消毒或越权直写。
    if (dto.schema !== undefined) data.draftSchema = sanitizeSchema(dto.schema as unknown as Project) as object;
    if (dto.title !== undefined) data.title = dto.title;
    const updated = await this.prisma.project.update({ where: { id }, data });
    if (dto.snapshot && dto.schema) {
      await this.prisma.projectVersion.create({
        data: { projectId: id, schema: dto.schema as object },
      });
      const count = await this.prisma.projectVersion.count({ where: { projectId: id } });
      if (count > 30) {
        const old = await this.prisma.projectVersion.findMany({
          where: { projectId: id },
          orderBy: { createdAt: 'asc' },
          take: count - 30,
          select: { id: true },
        });
        await this.prisma.projectVersion.deleteMany({
          where: { id: { in: old.map((v) => v.id) } },
        });
      }
    }
    return updated;
  }

  async update(
    id: string,
    userId: string,
    dto: { title?: string; cover?: string; status?: string; schema?: Project; snapshot?: boolean },
  ) {
    await this.findOne(id, userId);
    // 冻结闸门：仅 schema 变更触发（只改 title/cover/status 不拦）
    if (dto.schema !== undefined) await this.assertTemplateNotFrozen(id);
    const updated = await this.prisma.project.update({
      where: { id },
      data: {
        title: dto.title,
        cover: dto.cover,
        status: dto.status,
        // 直接写 live schema 的路径同样过消毒闸口。
        schema: dto.schema !== undefined ? (sanitizeSchema(dto.schema) as object) : undefined,
        version: { increment: 1 },
      },
    });

    // 手动保存时创建版本快照（仅保留最近 30 个）
    if (dto.snapshot) {
      await this.prisma.projectVersion.create({
        data: { projectId: id, schema: (dto.schema ?? updated.schema) as object },
      });
      const count = await this.prisma.projectVersion.count({ where: { projectId: id } });
      if (count > 30) {
        const old = await this.prisma.projectVersion.findMany({
          where: { projectId: id },
          orderBy: { createdAt: 'asc' },
          take: count - 30,
          select: { id: true },
        });
        await this.prisma.projectVersion.deleteMany({
          where: { id: { in: old.map((v) => v.id) } },
        });
      }
    }
    return updated;
  }

  /** 版本快照列表（最新优先，不含 schema 以控制体积） */
  async listVersions(projectId: string, userId: string) {
    await this.findOne(projectId, userId);
    return this.prisma.projectVersion.findMany({
      where: { projectId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, createdAt: true },
    });
  }

  /** 回滚到指定版本 —— 方案 A：回滚写入草稿（draftSchema），不直接覆盖线上 schema。
   *  前端历史弹窗读取返回 schema 重新装载编辑器后，再显式保存/发布才会生效。 */
  async rollback(projectId: string, userId: string, versionId: string) {
    await this.findOne(projectId, userId);
    // 冻结闸门：回滚写 draftSchema，等同改模板样式
    await this.assertTemplateNotFrozen(projectId);
    const version = await this.prisma.projectVersion.findFirst({
      where: { id: versionId, projectId },
    });
    if (!version) throw new NotFoundException('版本不存在');
    const updated = await this.prisma.project.update({
      where: { id: projectId },
      data: {
        draftSchema: version.schema as object,
      },
      select: { id: true, draftSchema: true },
    });
    return {
      id: updated.id,
      schema: updated.draftSchema as unknown as Project,
    };
  }

  /**
   * 删除作品（2026-10-23 起为软删）：移入通用回收站，可恢复 / 可在站内彻底删除。
   * 冻结闸门保留：被任一 state !== 'DRAFT' 批量任务引用的作品不可删除
   * （删了会让进行中的批量任务失去模板真相源），仍 409 PROJECT_FROZEN。
   */
  async remove(id: string, userId: string) {
    await this.findOne(id, userId);
    // 冻结闸门：删作品会导致批量任务 job FAILED / 健康检查 404
    await this.assertTemplateNotFrozen(id, '该作品已进入批量生成期，不可删除');
    const row = await this.prisma.project.findFirstOrThrow({
      where: { id, userId },
      select: { title: true, status: true },
    });
    await this.prisma.$transaction(async (tx) => {
      await tx.project.update({ where: { id }, data: { deletedAt: new Date() } });
      await recordRecycleItem(tx, {
        contentType: 'PROJECT',
        contentId: id,
        contentName: row.title || '未命名作品',
        // 作品归属恒为 userId 维度（ORG/CLIENT 域的作品同样挂在创建者 userId 下）
        owner: { userId, ownerType: 'SELF' },
        meta: { status: row.status },
      });
    });
    return { id, recycled: true };
  }

  /** 回收站恢复：作品重新出现在作品列表（登记行同事务清除） */
  async restore(id: string, userId: string) {
    const row = await this.prisma.project.findFirst({
      where: { id, userId, deletedAt: { not: null } },
      select: { id: true },
    });
    if (!row) throw new NotFoundException('作品不存在');
    await this.prisma.$transaction(async (tx) => {
      await tx.project.update({ where: { id }, data: { deletedAt: null } });
      await clearRecycleItem(tx, 'PROJECT', id);
    });
    return { id, restored: true };
  }

  /**
   * 回收站彻底删除：物理删除作品（ProjectVersion 有 FK 级联，随行清除）。
   * 仅回收站内可入口（未软删 → 404）；源行已缺失时幂等清理僵尸登记行。
   */
  async purge(id: string, userId: string) {
    const row = await this.prisma.project.findFirst({
      where: { id, userId },
      select: { id: true, deletedAt: true },
    });
    if (row && !row.deletedAt) throw new NotFoundException('作品不存在');
    await this.prisma.$transaction(async (tx) => {
      if (row) await tx.project.delete({ where: { id } });
      await clearRecycleItem(tx, 'PROJECT', id);
    });
    return { id, purged: true };
  }
}
