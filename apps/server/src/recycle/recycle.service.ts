/**
 * 通用回收站服务（2026-10-23）
 *
 * 定位：回收站的唯一编排层 —— 列表 / 恢复 / 彻底删除，按 contentType 分发到
 * 各内容服务的 restore/purge 实现（逻辑单一真值留在内容所属模块，不在此重复）。
 *
 * 隔离纪律（与名单/圈子/批量同一把尺）：
 *  - 作用域解析复用 GuestListService.resolveScope（SELF=userId；ORG/CLIENT=组织域）；
 *  - ADMIN 监督窗口携带 subject 时以被视察者身份读写（effectiveUser 先改写 userId）；
 *  - RecycleItem 行查不到（不属于本作用域）一律 404，不暴露存在与归属。
 *
 * 与旧「社交圈回收站」的关系：SocialCircle.deletedAt 仍是圈子软删的真相源，
 * RecycleItem 是站内登记行；两者由 recordRecycleItem / clearRecycleItem 保持同步，
 * 既有社交圈软删数据已在迁移 20261023100000 中补写登记行（兼容）。
 */
import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { GuestListService, type OwnerScope } from '../guest-list/guest-list.service';
import { SocialCircleService } from '../social-circle/social-circle.service';
import { InvitationService } from '../invitation/invitation.service';
import { ProjectService } from '../project/project.service';
import type { JwtUser } from '../common/types/jwt-user';
import {
  RECYCLE_CONTENT_TYPES,
  type RecycleContentType,
} from './recycle-writer';

/** 回收站条目视图（meta 为类型特有快照，前端按 contentType 取用） */
export interface RecycleItemView {
  id: string;
  contentType: RecycleContentType;
  contentId: string;
  contentName: string;
  deletedAt: Date;
  meta: Record<string, unknown>;
}

const err404 = () =>
  new NotFoundException({ code: 'NOT_FOUND', message: '回收站条目不存在或已无权访问' });

@Injectable()
export class RecycleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly guestLists: GuestListService,
    private readonly socialCircles: SocialCircleService,
    private readonly invitations: InvitationService,
    private readonly projects: ProjectService,
  ) {}

  /** 归属解析委托给名单模块（单一真值源，不另写角色判定） */
  resolveScope(user: JwtUser, ownerType?: string, clientId?: string, subject?: string): OwnerScope {
    return this.guestLists.resolveScope(user, ownerType, clientId, subject);
  }

  /** ADMIN 监督窗口：下游一律以被视察者身份落主 */
  effectiveUser(user: JwtUser, subject?: string): JwtUser {
    return user.role === 'ADMIN' && subject ? { ...user, id: subject } : user;
  }

  /**
   * 登记行作用域条件（与 GuestListService.listWhere 同口径）。
   * 注意 PROJECT 行恒为 ownerType='SELF' + ownerId=userId（作品归属只有 userId 维度），
   * 已在 SELF 分支内；ORG/CLIENT 分支看不到 SELF 行，与各内容列表现行行为一致。
   */
  private itemWhere(scope: OwnerScope): Record<string, unknown> {
    if (scope.ownerType === 'SELF') return { ownerId: scope.userId, ownerType: 'SELF' };
    return {
      ownerType: scope.ownerType,
      orgId: scope.orgId,
      ...(scope.ownerType === 'CLIENT' ? { clientId: scope.clientId } : { clientId: null }),
    };
  }

  /** 回收站列表（本作用域全部类型，入站时间倒序） */
  async list(scope: OwnerScope): Promise<{ items: RecycleItemView[] }> {
    const rows = await this.prisma.recycleItem.findMany({
      where: this.itemWhere(scope),
      orderBy: { deletedAt: 'desc' },
    });
    return {
      items: rows.map((r) => ({
        id: r.id,
        contentType: r.contentType as RecycleContentType,
        contentId: r.contentId,
        contentName: r.contentName,
        deletedAt: r.deletedAt,
        meta: (r.meta ?? {}) as Record<string, unknown>,
      })),
    };
  }

  /** 站内条目校验（作用域隔离；越权/不存在 404） */
  private async mustGetItem(scope: OwnerScope, id: string) {
    const item = await this.prisma.recycleItem.findFirst({
      where: { id, ...this.itemWhere(scope) },
    });
    if (!item) throw err404();
    return item;
  }

  /**
   * 恢复：源内容重新可见（登记行由各内容服务的 restore 在同事务内清除）。
   * 源行已被物理删除（异常路径）→ 404，引导用户改走「彻底删除」清理僵尸条目。
   */
  async restore(scope: OwnerScope, id: string) {
    const item = await this.mustGetItem(scope, id);
    switch (item.contentType as RecycleContentType) {
      case 'CIRCLE':
        return this.socialCircles.restore(scope, item.contentId);
      case 'GUEST_LIST':
        return this.guestLists.restoreList(scope, item.contentId);
      case 'PAIR_RECORD':
        return this.invitations.restoreProject(scope, item.contentId);
      case 'PROJECT':
        return this.projects.restore(item.contentId, scope.userId);
      default:
        throw err404();
    }
  }

  /**
   * 彻底删除（仅回收站内）：物理删除源内容及其全部关联数据，不可恢复。
   * 源行已缺失（僵尸登记行）时由各内容服务的 purge 幂等清理登记行。
   */
  async purge(scope: OwnerScope, id: string) {
    const item = await this.mustGetItem(scope, id);
    switch (item.contentType as RecycleContentType) {
      case 'CIRCLE':
        return this.socialCircles.purge(scope, item.contentId);
      case 'GUEST_LIST':
        return this.guestLists.purgeList(scope, item.contentId);
      case 'PAIR_RECORD':
        return this.invitations.purgeProject(scope, item.contentId);
      case 'PROJECT':
        return this.projects.purge(item.contentId, scope.userId);
      default:
        throw err404();
    }
  }

  /** 内容类型注册表（供前端/文档对齐；新类型在此登记即可被前端识别） */
  get contentTypes() {
    return RECYCLE_CONTENT_TYPES;
  }
}
