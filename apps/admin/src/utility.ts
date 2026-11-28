// 后端 API 基址（与 apps/server 一致的 /api 基路径，非文档里的 /api/v1）
export const API_URL =
  (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://localhost:3000/api';

// 静态资源基址（用于 /uploads/... 等相对路径）
export const STATIC_URL = API_URL.replace(/\/api$/, '') || 'http://localhost:3000';

export const TOKEN_KEY = 'h5_admin_token';
export const USER_KEY = 'h5_admin_user';
/** 授权刷新后通知 LayerProvider 重新读取会话身份（避免 only page 局部更新） */
export const IDENTITY_REFRESH_EVENT = 'h5_admin_identity_refreshed';

// Web 端（用户端 H5）基址：运营端「返回 Web 端首页」跨端跳转、以及发布后分享二维码
// 都依赖它拼接 `WEB_BASE/p/<publishCode>`。
// 局域网/公网一键切换：通过 VITE_WEB_BASE 覆盖；不设置时回退 localhost（本机自测）。
//   - 局域网调试（手机/同网段设备扫码）：VITE_WEB_BASE=http://<本机局域网IP>:5173
//   - 生产公网：VITE_WEB_BASE=https://<你的公网域名>
export const WEB_BASE =
  (import.meta.env.VITE_WEB_BASE as string | undefined) ?? 'http://localhost:5173';

let __lanInfoCache: { value: { ip: string | null; ips: string[] }; ts: number } | null = null;

/** 向 admin dev server 取本机 LAN 候选 IP（开发期）；生产无该接口时返回空。 */
export async function fetchLanInfo(): Promise<{ ip: string | null; ips: string[] }> {
  const now = Date.now();
  if (__lanInfoCache && now - __lanInfoCache.ts < 30000) return __lanInfoCache.value;
  let info: { ip: string | null; ips: string[] } = { ip: null, ips: [] };
  try {
    const res = await fetch('/__lan_info');
    if (res.ok) {
      const data = (await res.json()) as { ip?: string | null; ips?: string[] };
      info = { ip: data?.ip ?? null, ips: data?.ips ?? (data?.ip ? [data.ip] : []) };
    }
  } catch {
    /* 生产构建无该接口 */
  }
  __lanInfoCache = { value: info, ts: now };
  return info;
}

/**
 * 解析 web 端基址。
 *  - preferIp 指定时直接用该 IP（用户在多网卡时手动选）；
 *  - 否则三层回退：VITE_WEB_BASE > /__lan_info 自动探测 > localhost。
 * fetchLanInfo 带 30s 模块级缓存，避免多卡片/弹窗重复打接口。
 */
export async function resolveWebBase(preferIp?: string): Promise<string> {
  if (preferIp) return `http://${preferIp}:5173`;
  const env = (import.meta.env.VITE_WEB_BASE as string | undefined)?.trim();
  if (env) return env;
  const { ip } = await fetchLanInfo();
  if (ip) return `http://${ip}:5173`;
  return WEB_BASE;
}

/**
 * 以 no-cors 探测基址是否可达（带超时）。no-cors 下服务器任何响应都会 resolve，
 * 只有网络层失败（DNS / 连接拒绝 / 超时）才 reject —— 正是要判定的「可达」。
 */
async function probeWebBase(base: string, timeoutMs: number): Promise<boolean> {
  if (!base) return false;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    await fetch(`${base}/favicon.ico`, { mode: 'no-cors', cache: 'no-store', signal: ctrl.signal });
    clearTimeout(timer);
    return true;
  } catch {
    return false;
  }
}

/**
 * 解析「当前设备可达」的 Web 端基址（运营端分享二维码 / 复制链接专用，2026-10-22）。
 * 候选：VITE_WEB_BASE → /__lan_info 探测的局域网 IP → localhost:5173；
 * 逐个探测取第一个可达者。VITE_WEB_BASE 写死局域网 IP，机器换网络 / DHCP 换租约后
 * 即成死链，宾客打开复制的链接会报「无法访问此网站」——探测保证链接指向可达地址。
 */
export async function resolveReachableWebBase(timeoutMs = 1500): Promise<string> {
  const candidates: string[] = [];
  const env = (import.meta.env.VITE_WEB_BASE as string | undefined)?.trim().replace(/\/+$/, '');
  if (env) candidates.push(env);
  try {
    const { ip } = await fetchLanInfo();
    if (ip) {
      const lan = `http://${ip}:5173`;
      if (!candidates.includes(lan)) candidates.push(lan);
    }
  } catch {
    /* 生产无 /__lan_info */
  }
  const local = 'http://localhost:5173';
  if (!candidates.includes(local)) candidates.push(local);
  for (const base of candidates) {
    if (await probeWebBase(base, timeoutMs)) return base;
  }
  return candidates[0] ?? WEB_BASE;
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setSession(token: string, user: unknown) {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearSession() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

export function getStoredUser<T = any>(): T | null {
  const raw = localStorage.getItem(USER_KEY);
  return raw ? (JSON.parse(raw) as T) : null;
}

export function authHeaders(): Record<string, string> {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** 今日 MM-DD（看板「截至今日」文案统一口径） */
export function todayKey(d: Date = new Date()): string {
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 分 → ¥ 字符串（统一真值源见 @h5design/core，本处仅 re-export 以兼容既有 import） */
export { formatCents } from '@h5design/core';

export function jsonHeaders(): Record<string, string> {
  return { 'Content-Type': 'application/json', ...authHeaders() };
}

/**
 * 带鉴权的文件下载（解决 admin Vite 不代理 /api、且 `<a href>` 无法携带 Authorization 头的双重约束）。
 * 批量请柬的 Zip 打包与逐人图片均落 `private-assets`（不公开静态暴露），必须经此函数
 * 以 fetch + Blob + 本地锚点触发下载。path 可为相对 `/api/...` 或服务端回传的绝对 url。
 */
export async function downloadWithAuth(path: string, filename: string): Promise<void> {
  const url = path.startsWith('http') ? path : `${STATIC_URL}${path}`;
  const res = await fetch(url, { headers: authHeaders() });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objectUrl);
}

export interface AccessInfo {
  id: string;
  role: 'USER' | 'SERVICE_PROVIDER' | 'AGENT' | 'ADMIN';
  regionId: string | null;
  regionPath: string | null;
  scope: 'ALL' | 'REGION' | 'SELF';
  permissions: string[];
  /** P1：组织内员工成员关系（员工沿用 USER 身份，靠此进入对应层控制台） */
  staff?: StaffMembershipLite[];
  /** 入团用户身份改造 v2.1.0：逻辑授权态（GRANTED 才可进成员工作台） */
  grantState?: 'UNSET' | 'GRANTED' | 'REVOKED';
  /** 唯一成员关系（含 PENDING；纯 USER 为 null） */
  membership?: MemberRelation | null;
  /** 活动组织上下文（仅 ACTIVE 成员；工作台呈现与数据边界的唯一判定源） */
  activeContext?: ActiveContextLite | null;
}

/** 组织内员工成员关系（与服务端 getAccess / jwt.strategy 同源） */
export interface StaffMembershipLite {
  sid: string;
  orgType: 'PROVIDER' | 'AGENT' | 'CONSOLE';
  orgId: string;
  staffRole: string;
  dataScope: string;
  funcPerms: string[];
}

/** 成员工作台上下文/关系类型直接复用共享包契约（唯一真源，避免两端手写漂移） */
import type { ActiveContextLite, MemberRelation } from '@h5design/member-workspace';
export type { ActiveContextLite, MemberRelation };

/**
 * 向服务端申请一次性跨端票据（需已登录的 accessToken）。
 * 用于把登录态从该端安全带到另一端，避免把 JWT 明文放进 URL。
 * 失败返回 null（调用方降级为不带登录态跳转，让用户到对端重新登录）。
 */
export async function issueBridgeTicket(
  token: string,
  subject?: string,
): Promise<string | null> {
  if (!token) return null;
  try {
    const res = await fetch(`${API_URL}/auth/ticket`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(subject ? { subject } : {}),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.ticket ?? null;
  } catch {
    return null;
  }
}
