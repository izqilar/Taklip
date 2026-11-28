/**
 * 角色落点单一真值源（Server）。
 *
 * 抽取自 auth/auth.service.ts，供以下场景共享（此前 auth.service 内的私有常量无法被守卫复用）：
 *  - 登录 / 刷新令牌：计算并下发 `home`；
 *  - RolesGuard：403 响应体里回带「当前权威身份」，使前端能零额外请求比对出资质漂移。
 *
 * `origin` 是逻辑端标识（web = 用户端 :5173；admin = 运营端 :5174），由各自前端映射为基址，
 * 服务端不硬编码域名。改这张表即可改变任意角色的落点，前端无需改动。
 *
 * 🔴 入团用户身份改造（2026-11-19，文档 §7）：平台身份 USER 的落点恒为 web；
 * 「入团用户」不因成员关系改变 home.origin（入口决定工作台，而非身份决定）。
 * 运营端不再由 home 推导落点，改由运营端登录页按成员 orgType 用 STAFF_HOME 独立计算。
 */
import { MEMBER_HOME_PATH } from '@h5design/core';

export const ROLE_HOME: Record<string, { origin: 'web' | 'admin'; path: string }> = {
  USER: { origin: 'web', path: '/user/works' },
  SERVICE_PROVIDER: { origin: 'admin', path: '/sp/studio' },
  AGENT: { origin: 'admin', path: '/agent/dashboard' },
  ADMIN: { origin: 'admin', path: '/admin/dashboard' },
};

/**
 * 运营端「团队成员落点」映射（仅运营端 authProvider 消费；不参与服务端 home 下发）。
 *
 * 🔴 文档 v2.1.0 §3.3（M-01 / M-14）：入团用户（USER 平台身份 + ACTIVE 成员）从运营端
 * 入口登录后落**成员工作台**（三层各一条精简工作台），而不是拥有者经营总览
 * （`/admin/dashboard`、`/agent/dashboard`、`/sp/studio`）—— 二者数据源分离（R-06）。
 * 未授权（UNSET / REVOKED）或待接收（PENDING）则落 `WAITING_GRANT_PATH`，零团队数据（R-04）。
 *
 * 落点表唯一真源在 `@h5design/core`（`member-landing.ts`），服务端只做 re-export，
 * 避免前端另算一份导致漂移（R-09 真源复用）。
 */
export const STAFF_HOME: Record<'PROVIDER' | 'AGENT' | 'CONSOLE', { origin: 'web' | 'admin'; path: string }> = {
  PROVIDER: { origin: 'admin', path: MEMBER_HOME_PATH.PROVIDER },
  AGENT: { origin: 'admin', path: MEMBER_HOME_PATH.AGENT },
  CONSOLE: { origin: 'admin', path: MEMBER_HOME_PATH.CONSOLE },
};

export { MEMBER_HOME_PATH, WAITING_GRANT_PATH, memberLandingPath } from '@h5design/core';

interface StaffLike {
  orgType?: string;
}

/**
 * 计算某平台身份当前应落地的工作台（服务端 home 唯一真值）。
 *
 * 🔴 改造后：USER 恒返回 web，不再消费 staff（保留形参仅为兼容调用方签名）。
 * 入团用户的运营端落点由运营端 authProvider 自行按 orgType 计算，不走本函数。
 * 未知角色兜底为终端用户（web），与登录/刷新令牌保持同一口径。
 */
export function homeForRole(role: string | undefined | null, _staff?: StaffLike[] | null): {
  origin: 'web' | 'admin';
  path: string;
} {
  return ROLE_HOME[role ?? 'USER'] ?? ROLE_HOME.USER;
}
