/**
 * 跨端登录态桥接（Web 端 5173 → 运营端 5174）。
 *
 * Web 端登录后，对需进运营端的账号（运营角色 / 选「管理员」的入团用户）用一次性票据
 * 携带目标工作台 path 跳来：ADMIN_BASE/<工作台>?ticket=<一次性票据>。
 * 本模块在应用启动最早阶段用票据调 /api/auth/exchange 换取登录令牌，写入运营端(5174)
 * 会话（h5_admin_token / h5_admin_user），从而**免二次登录直达对应独立工作台**。
 * URL 里只有一次性票据（45s 单次有效），不是明文 JWT。
 *
 * 必须是 async 并在 App 渲染前 await，故由 main.tsx 最先调用并等待完成。
 *
 * 🔴 边界（用户拍板 2026-11-19）：
 *  - 票据身份为运营角色（ADMIN/AGENT/SERVICE_PROVIDER）→ 落库，落点用服务端 home.path；
 *  - 入团用户（USER + ACTIVE 成员）→ 落库，但服务端 home 恒为 web ⇒ 用 staff.orgType
 *    按 STAFF_HOME 重算 admin 落点覆盖，确保直达其团队层工作台；
 *  - 纯 USER（无成员）→ 拒绝落库（阻止普通用户穿越运营端）；
 *  - 无票票据兑换失败 → 按未登录处理，由 App 的 Authenticated → /login 接管。
 */
import { API_URL, TOKEN_KEY, USER_KEY } from './utility';

/** 团队岗位落点（与 server common/identity/role-home.ts STAFF_HOME、admin authProvider 一致） */
const STAFF_HOME: Record<string, string> = {
  PROVIDER: '/sp/studio',
  AGENT: '/agent/dashboard',
  CONSOLE: '/admin/dashboard',
};
const ORG_RANK: Record<string, number> = { CONSOLE: 3, AGENT: 2, PROVIDER: 1 };

type StaffCtx = { orgType?: string };

/** 从票据兑换响应的 staff 推导入团用户的运营端工作台；无成员返回 null */
function consoleHomeForMember(staff: StaffCtx[] | undefined): string | null {
  const list = Array.isArray(staff) ? staff.filter((s) => s?.orgType) : [];
  if (!list.length) return null;
  const top = list.slice().sort((a, b) => (ORG_RANK[b.orgType!] ?? 0) - (ORG_RANK[a.orgType!] ?? 0))[0];
  return STAFF_HOME[top.orgType!] ?? null;
}

export async function consumeBridgeSession(): Promise<void> {
  try {
    const params = new URLSearchParams(window.location.search);
    const ticket = params.get('ticket');
    if (!ticket) return;

    try {
      const res = await fetch(`${API_URL}/auth/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.accessToken) {
        const role: string | undefined = data.user?.role;
        const staff = (data.user as { staff?: StaffCtx[] } | undefined)?.staff;
        const isConsoleRole = role === 'ADMIN' || role === 'AGENT' || role === 'SERVICE_PROVIDER';
        const memberHome = role === 'USER' ? consoleHomeForMember(staff) : null;
        const isStaffLogin = role === 'USER' && !!memberHome;

        // 边界：仅运营角色 / 入团用户可落库；纯 USER 一律拒绝（阻止穿越运营端）
        if (isConsoleRole || isStaffLogin) {
          // 服务端 home 对 USER 恒为 web ⇒ 入团用户用团队层落点覆盖为 admin
          const effectiveHome = isStaffLogin
            ? { origin: 'admin', path: memberHome! }
            : data.home;
          localStorage.setItem(TOKEN_KEY, data.accessToken);
          localStorage.setItem(
            USER_KEY,
            JSON.stringify({ ...(data.user ?? {}), home: effectiveHome }),
          );
        }
      }
    } catch {
      // 兑换失败按未登录处理
    } finally {
      // 清理 URL ticket，避免刷新重复触发或泄漏到日志；保留 pathname（目标工作台）
      const url = new URL(window.location.href);
      url.searchParams.delete('ticket');
      window.history.replaceState({}, '', url.pathname + url.search + url.hash);
    }
  } catch {
    // 解析失败则忽略，按未登录处理
  }
}
