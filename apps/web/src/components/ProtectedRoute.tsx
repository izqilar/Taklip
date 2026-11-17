/**
 * 路由守卫 — 未登录用户重定向到登录页
 */
import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuthStore } from '@/store/authStore';

export default function ProtectedRoute({ children }: { children: ReactNode }) {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);

  // 最后防线：运营端角色（home.origin=admin / SP·AGENT·ADMIN）绝不允许停留在 web。
  // 正常登录/票据路径已在 store 与 bootstrap 拦截；此处兜住历史遗留会话或异常注入。
  const homeOrigin = user?.home?.origin;
  const role = user?.role;
  const isConsole =
    isAuthenticated &&
    (homeOrigin === 'admin' || role === 'ADMIN' || role === 'AGENT' || role === 'SERVICE_PROVIDER');

  useEffect(() => {
    if (isConsole) logout();
  }, [isConsole, logout]);

  if (!isAuthenticated || isConsole) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}
