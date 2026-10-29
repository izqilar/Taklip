/**
 * 视察视角（任务 T08 —— 对应文档 §10.4）。
 *
 * 语义沿用既有实现 `social-circle.service.ts:330` 的 `effectiveUserAsRole()`：
 * ADMIN 打开「代某用户看一眼」窗口时，**不能只改 `id`** ——
 * 下游的席位判定（`seats.resolveSeats`）与管线业务逻辑按 `role` 做校验，
 * 只改 id 会让 ADMIN+subject 被当作 ADMIN 继续走到超席分支，
 * 既绕过席位约束，也会让留痕里的 actorRole 失真。因此必须同时按被视察者**真实角色**落地。
 *
 * 本文件是 flow 模块内部的轻量接入：
 *   · 不改动既有 social-circle 实现（避免牵一发动全身）；
 *   · 与其保持逐字一致的行为：被视察用户不存在时仍改写 id，由下游查询自然落空。
 * TODO(重构 debt)：待更多模块需要该语义时，提取为 `common/utils/effective-user.ts` 并由两处共用。
 */
import type { Prisma } from '../../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import type { JwtUser } from '../common/types/jwt-user';

/**
 * 把 req.user 折算为「实际生效的操作者」。
 * @param subject 可选；非 ADMIN 或无 subject 时原样返回
 */
export async function effectiveActorAsRole(
  prisma: PrismaService | Prisma.TransactionClient,
  user: JwtUser,
  subject?: string,
): Promise<JwtUser> {
  if (user.role !== 'ADMIN' || !subject) return user;
  const target = await prisma.user.findUnique({
    where: { id: subject },
    select: { role: true },
  });
  // 即便查不到也要改 id：让下游按「被视察者」口径查询并自然为空，而非退回 ADMIN 全量可见
  return target ? { ...user, id: subject, role: target.role } : { ...user, id: subject };
}

/** 当前请求是否为「代位视察」（仅供留痕与审计判定使用） */
export function isActingFor(user: JwtUser, original: JwtUser): boolean {
  return original.id !== user.id;
}
