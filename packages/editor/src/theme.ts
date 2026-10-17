/**
 * 共享主题模块（web 端 / 运营端 admin 唯一真值）
 * ----------------------------------------------------------------------------
 * 此前主题切换逻辑「各写各的」：web 端 EditorApp 内联 localStorage + html.dark 切换，
 * admin 端则完全缺失暗色样式（点击切换无任何反应）。本模块把切换逻辑抽象为统一实现，
 * web 与 admin 共用同一套 —— 谁引入 @h5design/editor（编辑器内核），谁就自动获得
 * 正确的主题行为，无需各自单独编写。
 *
 * 职责：
 *   1. 唯一真值：主题持久化到 localStorage['editor.theme']，并同步到
 *      document.documentElement 的 `dark` class。
 *   2. 公共 API：getThemeMode / setThemeMode / toggleThemeMode / subscribeTheme，
 *      以及 React 订阅钩子 useThemeMode()。
 *   3. 样式自携带：import 本文件即自动注入编辑器暗色样式（editor-dark.css），
 *      因此 web 与 admin 两端表现一致，且 admin 不再「点了没反应」。
 *
 * ⚠️ SSR / 非浏览器环境：所有 document/localStorage 访问都做了守卫，模块可安全导入。
 */

// 暗色样式随模块一并注入（web/admin 共用，唯一真值）
import './styles/editor-dark.css';
import { useSyncExternalStore } from 'react';

export type ThemeMode = 'light' | 'dark';

const STORAGE_KEY = 'editor.theme';

/** 读取初始主题（仅客户端，带异常兜底） */
function readInitial(): ThemeMode {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

let current: ThemeMode = readInitial();
const listeners = new Set<() => void>();

/** 把当前 mode 落到 <html> 与 localStorage（两端共用，唯一写入口） */
function apply(mode: ThemeMode): void {
  current = mode;
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    /* 持久化失败忽略 */
  }
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('dark', mode === 'dark');
  }
  listeners.forEach((l) => l());
}

/** 模块加载即对齐一次 <html>.dark，避免首屏闪白 / 与水合不一致 */
if (typeof document !== 'undefined') {
  document.documentElement.classList.toggle('dark', current === 'dark');
}

export function getThemeMode(): ThemeMode {
  return current;
}

export function setThemeMode(mode: ThemeMode): void {
  apply(mode);
}

export function toggleThemeMode(): void {
  apply(current === 'dark' ? 'light' : 'dark');
}

/** 订阅主题变化；返回取消订阅函数 */
export function subscribeTheme(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/**
 * React 订阅钩子。返回 [是否深色, 切换函数]。
 * 用 useSyncExternalStore 保证多组件（web EditorApp / admin 宿主）状态一致。
 */
export function useThemeMode(): [boolean, () => void] {
  const isDark = useSyncExternalStore(
    subscribeTheme,
    () => current === 'dark',
    () => false,
  );
  return [isDark, toggleThemeMode];
}
