import type { AuthProvider } from '@refinedev/core';
import { memberLandingPath, WAITING_GRANT_PATH, type GrantState, type MemberOrgType } from '@h5design/core';
import {
  API_URL,
  setSession,
  clearSession,
  getToken,
  getStoredUser,
  type MemberRelation,
} from '../utility';
import { getAccessInfo, invalidateAccessCache, onAuthChanged } from './accessControlProvider';
import { ROLE_MISMATCH_CODE, isIdentityDrift } from './identityDrift';

/**
 * 运营端准入角色（文档 §4.1 / §2.3）。
 * - ADMIN / AGENT：用户视角（/user/*）是「监督镜像」，可切换监督对象查看他人；
 * - SERVICE_PROVIDER：服务商视角；
 * - USER：终端用户**不进运营端** —— 改走 web 端（:5173）作为唯一功能性家。
 *
 * 🔴 入团用户身份改造（2026-11-19，文档 §7.2）：
 *   USER 平台身份 + 有效团队成员关系（login 响应 user.staff 含 ACTIVE 成员）=
 *   「入团用户」，允许从运营端入口登录，按主要成员 orgType 落点进入对应工作台。
 *   纯 USER（无成员）仍拒绝，且不桥接（按端拆分会话）。
 */
const CONSOLE_ROLES = ['ADMIN', 'AGENT', 'SERVICE_PROVIDER'];

/** 服务端下发的落点（登录响应的 home 字段，服务端 ROLE_HOME 为单一真值） */
type LoginHome = { origin?: 'web' | 'admin'; path?: string };

/**
 * 权限探测请求（accessControlProvider.can() → GET /api/auth/access）的路径特征。
 *
 * Refine 在**渲染每个资源之前**都会先跑一次权限探测，因此它是全局最频繁的请求。
 * 若把它的失败也当成「会话过期」，一次探测抖动就会把用户整页踢到登录页。
 */
const PERMISSION_PROBE_RE = /\/auth\/(access|permissions?|menus)(\?|$|\/)/;

/** 判断错误是否来自权限探测请求 */
function isPermissionProbe(error: any): boolean {
  const url: unknown =
    error?.url ?? error?.config?.url ?? error?.response?.url ?? error?.response?.config?.url;
  return typeof url === 'string' && PERMISSION_PROBE_RE.test(url);
}

export const authProvider: AuthProvider = {
  login: async ({ type, account, phone, password }) => {
    // D7：运营端同步支持邮箱/用户名登录。前端提交 { type, account, password }；
    // 向后兼容：若仍是旧的 { phone, password } 形态，归并为 phone 标识。
    const loginType = type ?? (account ? 'phone' : 'phone');
    const loginAccount = account ?? phone ?? '';
    const res = await fetch(`${API_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: loginType, account: loginAccount, password }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.accessToken) {
      return { success: false, error: { message: body?.message || '登录失败', statusCode: 401 } };
    }

    // 🔴 入团用户身份改造 v2.1.0（文档 §3.2 / §3.4 / M-10 / M-13）：
    //  ① 平台运营角色（ADMIN/AGENT/SP）→ 按服务端 home 落点放行；
    //  ② 入团用户（USER + 有效成员关系）→ 放行，落点由唯一成员关系 + 逻辑授权态决定：
    //     ACTIVE+GRANTED → 对应层成员工作台；PENDING / UNSET / REVOKED → 等待授权页（零团队数据）；
    //  ③ 纯 USER（无任何成员关系）→ 拒绝，不带票据（按端拆分会话，用户需自行去 web 端登录）。
    const role: string | undefined = body?.user?.role;
    const home = body?.home as LoginHome | undefined;
    const membership = (body?.user?.membership ?? null) as MemberRelation | null;
    const grantState = (body?.user?.grantState ?? membership?.grantState ?? null) as GrantState | null;

    const isOwnerRole = CONSOLE_ROLES.includes(role ?? '');
    const isMemberLogin = role === 'USER' && !!membership;

    if (!isOwnerRole && !isMemberLogin) {
      return {
        success: false,
        error: {
          message: role === 'USER'
            ? '该账号尚未加入任何团队，请使用 web 端（:5173）登录'
            : '该账号无运营端访问权限（仅限管理员 / 代理商 / 服务商 / 团队成员）',
          statusCode: 403,
        },
      };
    }

    // 入团用户落点：成员工作台 or 等待授权页（判定表与共享包同一真源，杜绝前后端漂移）
    const memberHome = isMemberLogin
      ? memberLandingPath({ orgType: membership!.orgType as MemberOrgType, accountStatus: membership!.accountStatus, grantState: grantState ?? undefined }, grantState)
      : null;
    if (isMemberLogin && !memberHome) {
      // 未知层级：拒绝而不是兜底 /admin/dashboard（绝不默认超管落点）
      return {
        success: false,
        error: { message: '成员层级无法识别，请联系平台管理员核对团队档案', statusCode: 403 },
      };
    }

    // 会话里一并存下落点，供 HomeRedirect 优先使用（服务端缺失时按角色兜底）。
    // 入团用户用成员落点覆盖服务端 home（服务端 home 对 USER 恒为 web）。
    const effectiveHome: LoginHome | undefined = isMemberLogin
      ? { origin: 'admin', path: memberHome! }
      : home;
    setSession(body.accessToken, {
      ...(body.user ?? {}),
      membership,
      grantState,
      home: effectiveHome,
    });
    onAuthChanged();
    invalidateAccessCache();
    const target = effectiveHome?.path;
    return {
      success: true,
      ...(target && effectiveHome?.origin === 'admin' ? { redirectTo: target } : {}),
    };
  },

  logout: async () => {
    clearSession();
    onAuthChanged();
    return { success: true };
  },

  check: async () => {
    const token = getToken();
    if (!token) {
      return { authenticated: false, redirectTo: '/login' };
    }
    // 🔴 授权态轻量校验（文档 v2.1.0 M-18）：不只凭「token 存在」即放行。
    // 摘要走 accessControlProvider 的进程内缓存，不会每次路由都打后端；
    // 网络异常（info 为空）不踢人 —— 真实数据边界由服务端 403 兜底。
    const info = await getAccessInfo();
    if (info && info.role === 'USER' && !info.membership && !info.activeContext) {
      // 纯 USER 会话出现在运营端（例如平台身份被改回 USER）：清会话回登录页。
      clearSession();
      return { authenticated: false, redirectTo: '/login' };
    }
    return { authenticated: true };
  },

  getPermissions: async () => {
    const user = getStoredUser<{ role?: string }>();
    return user?.role ?? null;
  },

  getIdentity: async () => {
    return getStoredUser();
  },

  onError: async (error: any) => {
    const status = error?.statusCode ?? error?.response?.status ?? error?.status;
    // ★ 账号资质漂移：由 identityDrift 守卫统一处理（友好提示 → 清缓存 → 跳登录页）。
    // 这里必须「让路」：不要再 logout / redirectTo，否则 Refine 会在提示出现前就把页面切走，
    // 用户无缘无故被踢到登录页。错误文案也已在 dataProvider 里换成友好提示。
    if (error?.code === ROLE_MISMATCH_CODE || isIdentityDrift()) {
      return { error };
    }
    if (status === 401) {
      // 例外的例外：权限探测请求失败不登出、不跳登录页。
      // 探测结果在 accessControlProvider.can() 内部已有降级（失败 → 无权限），
      // 交给 Refine 渲染常规错误/空态即可，不能因此清空会话把用户踢出去。
      if (isPermissionProbe(error)) return { error };
      clearSession();
      return { error, logout: true, redirectTo: '/login' };
    }
    return { error };
  },
};
