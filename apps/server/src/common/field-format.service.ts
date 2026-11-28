import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { FieldFormatContext } from '@h5design/core';

/**
 * 占位符格式化上下文加载器（server 侧）。
 *
 * 从 `PlaceholderRegistry` 读取 datetime/address 类型项的 `defaultValue` 作为格式串，
 * 构造 `FieldFormatContext` 注入 `personalizeSchema`，让导出渲染与编辑器预览套用同一规则。
 *
 * - 进程内 TTL 缓存：占位符字典是低频配置，避免每条名单记录都查库。
 * - 管理端改字典后缓存最多滞后 TTL（默认 60s）；如需即时生效可调用 `invalidate()`。
 * - 注册表读取失败 → 返回空 ctx，渲染链路原样取值（fail-open，不阻断导出）。
 */
@Injectable()
export class FieldFormatService {
  private cache: FieldFormatContext | null = null;
  private cachedAt = 0;
  private readonly ttlMs = 60_000;

  constructor(private readonly prisma: PrismaService) {}

  /** 强制清空缓存（管理端增删改占位符后可调用） */
  invalidate(): void {
    this.cache = null;
    this.cachedAt = 0;
  }

  /** 加载 key → { type, format } 映射（仅 datetime / address 参与格式化） */
  async context(): Promise<FieldFormatContext> {
    const now = Date.now();
    if (this.cache && now - this.cachedAt < this.ttlMs) return this.cache;
    try {
      const rows = await this.prisma.placeholderRegistry.findMany({
        where: { type: { in: ['datetime', 'address'] } },
        select: { key: true, type: true, defaultValue: true },
      });
      const ctx: FieldFormatContext = {};
      for (const r of rows) {
        ctx[r.key] = {
          type: r.type as 'datetime' | 'address',
          format: r.defaultValue || null,
        };
      }
      this.cache = ctx;
      this.cachedAt = now;
      return ctx;
    } catch {
      // 读取失败 → 空上下文，渲染链路保持原样（绝不因格式化配置阻断导出）
      this.cache = {};
      this.cachedAt = now;
      return {};
    }
  }
}
