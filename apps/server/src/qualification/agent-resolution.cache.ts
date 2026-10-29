/**
 * 归属解析缓存（C2 残留治理）。
 *
 * `resolveAgentId` / `findRegionConflict` 每次都要 `findMany(role:'AGENT')` 全表扫 User。
 * 代理商数量增长后每次请求都多一次全表扫描，故引入模块级 TTL 缓存：
 *   - 默认 TTL 60s（可经 qualificationConfig 覆写），命中即返回，避免重复全表扫；
 *   - 写侧（代理商入驻 / 角色变更 / 辖区变更）主动 invalidateAll，把脏窗口压到最小；
 *   - 即便漏接失效点，TTL 也能在 60s 内自愈，不破坏「辖区前缀最长匹配」的正确性。
 *
 * 设计为无依赖的叶子模块（不引入 DI），其他 service 直接 import 函数即可，
 * 避免 qualification 模块与应用主模块之间的循环依赖。
 */

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const CACHE = new Map<string, CacheEntry<unknown>>();
let ttlMs = 60_000;
let maxEntries = 500;

/** 配置缓存参数（由 qualificationConfig 在模块加载时调用一次） */
export function configureAgentResolutionCache(opts: { ttlMs?: number; maxEntries?: number }): void {
  if (typeof opts.ttlMs === 'number' && opts.ttlMs >= 0) ttlMs = opts.ttlMs;
  if (typeof opts.maxEntries === 'number' && opts.maxEntries > 0) maxEntries = opts.maxEntries;
}

/** 读取缓存；命中且未过期返回 { hit:true, value }，否则 { hit:false } */
export function readAgentResolution<T>(key: string): { hit: true; value: T } | { hit: false } {
  const e = CACHE.get(key);
  if (!e) return { hit: false };
  if (e.expiresAt <= Date.now()) {
    CACHE.delete(key);
    return { hit: false };
  }
  return { hit: true, value: e.value as T };
}

export function writeAgentResolution<T>(key: string, value: T): void {
  if (CACHE.size >= maxEntries) {
    // Map 保留插入顺序，淘汰最旧的一条（近似 LRU）
    const oldest = CACHE.keys().next().value;
    if (oldest !== undefined) CACHE.delete(oldest);
  }
  CACHE.set(key, { value, expiresAt: Date.now() + ttlMs });
}

/** 主动失效：代理商入驻 / 角色变更 / 辖区变更后调用，把脏窗口压到最小 */
export function invalidateAgentResolution(): void {
  CACHE.clear();
}
