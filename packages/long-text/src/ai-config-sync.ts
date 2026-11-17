/**
 * AI 全局配置变更的跨页面同步（同源）。
 *
 * 背景：每个 <AiPolishProvider> 实例在 mount 时拉取一次 /ai/config 并缓存 globalEnabled。
 * 管理总台「AI接入」页改动 provider（启用/停用/增删改）后，本页靠 ctx.refresh() 即时更新；
 * 但其他**已打开**的页面/tab 各自持有独立 Provider 实例，快照不会自动刷新 ⇒ 出现
 * 「已停用全部模型，别的页面润色按钮却仍可见」的问题。
 *
 * 方案：变更后写一个 localStorage 戳（计数递增）；所有 Provider 监听 storage 事件，
 * 戳变化时重新拉取 config；同时监听 visibilitychange/focus 兜底（覆盖存储事件丢失的场景）。
 * localStorage 为同源隔离：web(:5173) 与 admin(:5174) 各自独立，互不误触发。
 */

export const AI_CONFIG_VERSION_KEY = 'h5_ai_config_version';

/** 是否处于浏览器环境（SSR/单测安全） */
const canUseStorage = (): boolean => {
  try {
    return typeof window !== 'undefined' && !!window.localStorage;
  } catch {
    return false;
  }
};

/**
 * 广播「AI 配置已变更」。在 provider 增/改/删/启用停用成功后调用。
 * 计数递增而非固定值，避免短时间内两次变更戳相同导致 storage 事件被忽略。
 */
export function broadcastAiConfigChange(): void {
  if (!canUseStorage()) return;
  try {
    const prev = Number(window.localStorage.getItem(AI_CONFIG_VERSION_KEY) ?? '0') || 0;
    window.localStorage.setItem(AI_CONFIG_VERSION_KEY, String(prev + 1));
  } catch {
    /* 隐私模式/配额限制：忽略，退化为 visibilitychange 兜底 */
  }
}

/** 读取当前配置版本号（供 Provider 记录初始快照） */
export function readAiConfigVersion(): number {
  if (!canUseStorage()) return 0;
  try {
    return Number(window.localStorage.getItem(AI_CONFIG_VERSION_KEY) ?? '0') || 0;
  } catch {
    return 0;
  }
}
