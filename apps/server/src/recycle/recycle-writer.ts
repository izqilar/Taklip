/**
 * 通用回收站 · 写站/清站纯函数（2026-10-23）
 *
 * 为什么是纯函数而不是 Provider：四个删除流（社交圈 / 宾客名单 / 配对记录 / 请柬作品）
 * 分属不同 Nest 模块，若各自注入 RecycleService 会形成 recycle ↔ 各模块的 DI 环。
 * 这里只依赖 Prisma 事务客户端（结构类型），任何模块 `import { recordRecycleItem }`
 * 即可在软删事务内原子写站，零模块耦合。
 *
 * 与 RecycleService 的分工：
 *  - 本文件：删/复时「登记行」的写入与移除（幂等）；
 *  - RecycleService：回收站列表 / 恢复 / 彻底删除的编排（按 contentType 分发到各内容服务）。
 */
import type { Prisma } from '../../prisma/prisma-client';

/** 内容类型注册表 key（与 schema RecycleItem.contentType 一一对应） */
export const RECYCLE_CONTENT_TYPES = ['CIRCLE', 'GUEST_LIST', 'PAIR_RECORD', 'PROJECT'] as const;
export type RecycleContentType = (typeof RECYCLE_CONTENT_TYPES)[number];

/** 归属维度（与 OwnerScope 对齐的最小结构） */
export interface RecycleOwner {
  userId: string;
  ownerType: string;
  orgId?: string | null;
  clientId?: string | null;
}

/**
 * 写站：软删内容登记进通用回收站。
 * 幂等 upsert（按 contentType+contentId 唯一键）：重复软删/迁移补写不产生多行；
 * deletedAt 沿用传入值（数据迁移场景保持原删除时间），缺省取当前时间。
 */
export async function recordRecycleItem(
  prisma: Prisma.TransactionClient,
  input: {
    contentType: RecycleContentType;
    contentId: string;
    contentName: string;
    owner: RecycleOwner;
    meta?: Record<string, unknown>;
    deletedAt?: Date;
  },
) {
  const now = input.deletedAt ?? new Date();
  await prisma.recycleItem.upsert({
    where: {
      contentType_contentId: { contentType: input.contentType, contentId: input.contentId },
    },
    create: {
      contentType: input.contentType,
      contentId: input.contentId,
      contentName: input.contentName,
      ownerId: input.owner.userId,
      ownerType: input.owner.ownerType,
      orgId: input.owner.orgId ?? null,
      clientId: input.owner.clientId ?? null,
      deletedAt: now,
      meta: (input.meta ?? {}) as Prisma.InputJsonValue,
    },
    update: {
      // 恢复后再次软删：刷新名称/快照/入站时间，保持站内信息与源一致
      contentName: input.contentName,
      ownerId: input.owner.userId,
      ownerType: input.owner.ownerType,
      orgId: input.owner.orgId ?? null,
      clientId: input.owner.clientId ?? null,
      deletedAt: now,
      meta: (input.meta ?? {}) as Prisma.InputJsonValue,
    },
  });
}

/** 清站：恢复 / 物理删除时移除登记行（幂等，行不存在不报错） */
export async function clearRecycleItem(
  prisma: Prisma.TransactionClient,
  contentType: RecycleContentType,
  contentId: string,
) {
  await prisma.recycleItem.deleteMany({ where: { contentType, contentId } });
}
