/**
 * Auth Store — 管理当前用户登录状态与 JWT token
 */
import { create } from 'zustand';
import {
  api,
  setTokens,
  clearTokens,
  getStoredUser,
  setStoredUser,
  issueBridgeTicket,
  isConsoleLogin,
  ADMIN_BASE,
  type UserInfo,
  type ServiceRole,
  type MemberStateSummary,
  type AuthResponse,
} from '@/api/client';

interface AuthState {
  user: UserInfo | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  /** 是否为服务商（可发布模板，进审核） */
  isProvider: boolean;
  /** 服务商资质是否已通过审核（混合审核模型：付费模板需 APPROVED 才可观） */
  isProviderApproved: boolean;
  /** 是否为管理员（可审核模板、巡查内容、管理角色） */
  isAdmin: boolean;
  /** 是否为代理商（区域管辖，仅管理辖区内用户/服务商） */
  isAgent: boolean;
  /**
   * 错误信息以 i18n key 形式存储（如 'errors:error.loginFailed'），
   * store 层不持有任何语言文案，由视图层 t() 翻译。
   */
  error: string | null;
  /**
   * 角色层登录分流：若登录账号属于运营端（home.origin=admin，即 SP/AGENT/ADMIN），
   * 本端**不落任何会话**，仅记录带一次性票据的运营端目标 URL，由 Login 页立即跳转。
   * 与运营端 authProvider 对 USER 的桥接处理严格对称（v2 §4.1 / 角色边界铁律）。
   */
  redirectToConsole: string | null;
  /** 整型会员状态：0=PRE_ACTIVE 预备会员 / 1=ACTIVE 正式会员 */
  memberState: number | null;
  /** 会员状态摘要（转正缺失项 + 展示层能力矩阵），转正成功后刷新 */
  membership: MemberStateSummary | null;
  /** 刷新会员状态与权限（转正 / 材料校验成功后调用） */
  refreshMemberState: () => Promise<MemberStateSummary | null>;

  register: (
    phone: string,
    password: string,
    nickname?: string,
    extra?: {
      realName?: string;
      regionId?: string;
      intent?: 'user' | 'provider' | 'agent';
      role?: 'USER' | 'SERVICE_PROVIDER' | 'AGENT';
    },
  ) => Promise<boolean>;
  /** 多方式登录（D6 显式 type：phone | email | userId | username） */
  login: (
    type: 'phone' | 'email' | 'userId' | 'username',
    account: string,
    password: string,
  ) => Promise<boolean>;
  logout: () => void;
  /**
   * 忘记密码：
   *  - delivered=true  → 凭证已下发（模拟模式带 devCode / 真实渠道已发送）
   *  - delivered=false → 模拟模式下未下发 ⇒ 账户不存在或已被停用（前端据此明确提示）
   *  - null            → 请求失败（限流 / 服务端异常）
   */
  forgotPassword: (identifier: string) => Promise<{
    devChannel?: string;
    devCode?: string;
    simulated?: boolean;
    delivered: boolean;
  } | null>;
  /** 重置密码：成功返回 true */
  resetPassword: (token: string, newPassword: string) => Promise<boolean>;
  /** 轮询扫码登录状态；done 时落地登录态并返回 true */
  pollQrLogin: (provider: 'wechat' | 'qq', state: string) => Promise<boolean>;
  clearError: () => void;
  /**
   * 从 localStorage 重新同步登录态到 store。
   * 用于跨端桥接场景：bootstrap 在 App 渲染前异步写入 user_info 后，
   * 模块顶层缓存的 store 状态已过时，需手动刷新一次（避免首屏误判未登录停在 /login）。
   */
  rehydrate: () => void;
  /**
   * 申请入驻服务商（复合服务子角色多选）。
   * ⚠️ 语义变更：仅提交资格申请进入两段审管线，不再即时升级身份
   *（身份变更在总台终审 APPROVED 时落地）。
   */
  applyForProvider: (serviceRoles: ServiceRole[]) => Promise<boolean>;
  // ⚠️ submitProviderReview 已下线（后端自助审批端点移除），资质审核改由总台终审落地。
  /** 已通过审核的服务商申请扩展业务（增加服务子角色） */
  expandServices: (serviceRoles: ServiceRole[]) => Promise<boolean>;
  /** 管理员批准服务商的 pendingServiceRoles */
  approveServiceRoles: (userId: string) => Promise<boolean>;
  /** 更新账户资料（昵称 / 头像 / 手机 / 真实姓名 / 个人简介 / 邮箱） */
  updateProfile: (
    dto: {
      nickname?: string;
      avatar?: string;
      phone?: string;
      realName?: string;
      bio?: string;
      email?: string;
      /** 身份证号 + 证件影像（人像面 / 国徽面）：账户详情「身份认证资料」区块 */
      idCard?: string;
      idCardFront?: string;
      idCardBack?: string;
      /** 账户详情「编辑」共用字段：性别 / 所在地 / 通讯地址 */
      gender?: string;
      regionId?: string;
      contactAddress?: string;
      /** 身份证人像面识别 / 手填的结构化字段 */
      nation?: string;
      idCardBirthDate?: string;
      idCardAddress?: string;
      /** 「身份认证资料」有效期至 / 长期有效 */
      idCardExpire?: string;
      idCardLongTerm?: boolean;
    },
  ) => Promise<boolean>;
  /** 修改密码 */
  changePassword: (oldPassword: string, newPassword: string) => Promise<boolean>;
}

function roleFlags(user: UserInfo | null) {
  return {
    isProvider: user?.role === 'SERVICE_PROVIDER',
    isProviderApproved: user?.role === 'SERVICE_PROVIDER' && user?.providerStatus === 'APPROVED',
    isAdmin: user?.role === 'ADMIN',
    isAgent: user?.role === 'AGENT',
  };
}

/**
 * 角色层登录分流（web 端 ↔ 运营端对称门禁）。
 *
 * 服务端 ROLE_HOME 规定 SP/AGENT/ADMIN 的落点是运营端（:5174）。若这些账号从 web 入口登录，
 * 绝不能在本端落库会话（否则会在 :5173 暴露其明文 ID/手机号，且越权访问 web 数据）。
 * 正确做法与运营端 authProvider 对 USER 的处理镜像：用刚拿到的 token 申请一次性票据，
 * 记录运营端目标 URL，由 Login 页 token 落库前立即跳转（URL 无明文 JWT）。
 *
 * @returns true 表示已识别为运营端账号并已设置 redirectToConsole（调用方须停止本端登录流程）
 */
async function divertConsoleLogin(
  res: AuthResponse,
  set: (partial: Partial<AuthState>) => void,
): Promise<boolean> {
  const home = res.home;
  if (!isConsoleLogin(home, res.user?.role)) return false;
  const ticket = await issueBridgeTicket(res.accessToken);
  const target = home?.path ?? '/sp/studio';
  const url = ticket
    ? `${ADMIN_BASE}${target}?ticket=${encodeURIComponent(ticket)}`
    : `${ADMIN_BASE}/login`;
  set({ redirectToConsole: url, isLoading: false, error: null });
  return true;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: getStoredUser(),
  isAuthenticated: !!getStoredUser(),
  isLoading: false,
  isProvider: roleFlags(getStoredUser()).isProvider,
  isProviderApproved: roleFlags(getStoredUser()).isProviderApproved,
  isAdmin: roleFlags(getStoredUser()).isAdmin,
  isAgent: roleFlags(getStoredUser()).isAgent,
  error: null,
  redirectToConsole: null,
  memberState: getStoredUser()?.memberState ?? null,
  membership: null,

  register: async (phone, password, nickname, extra) => {
    set({ isLoading: true, error: null, redirectToConsole: null });
    try {
      const res = await api.register(phone, password, nickname, extra);
      // 🔴 角色层门禁：运营端角色（extra.role=SP/AGENT）经注册入口 → 桥接回 :5174
      if (await divertConsoleLogin(res, set)) return false;
      // 服务端把落点 home 与 user 平级下发；注册后统一为预备会员(memberState=0)，一并落盘
      const user = {
        ...(res.home ? { ...res.user, home: res.home } : res.user),
        memberState: res.memberState ?? 0,
      };
      setTokens(res.accessToken, res.refreshToken);
      setStoredUser(user);
      set({
        user,
        isAuthenticated: true,
        isLoading: false,
        memberState: res.memberState ?? 0,
        membership: null, // 切换身份时清空上一账号的能力矩阵快照
        ...roleFlags(user),
      });
      return true;
    } catch (err) {
      if (import.meta.env.DEV) console.error('[auth] register failed:', err);
      set({ error: 'errors:error.registerFailed', isLoading: false });
      return false;
    }
  },

  login: async (type, account, password) => {
    set({ isLoading: true, error: null, redirectToConsole: null });
    try {
      const res = await api.login(type, account, password);
      // 🔴 角色层门禁：运营端账号走了 web 入口 → 不落本端会话，票据桥接回 :5174
      if (await divertConsoleLogin(res, set)) return false;
      // 同上：把服务端下发的落点 home 并入 user（统一登录入口按 home.origin 分流）
      const user = res.home ? { ...res.user, home: res.home } : res.user;
      setTokens(res.accessToken, res.refreshToken);
      setStoredUser(user);
      set({
        user,
        isAuthenticated: true,
        isLoading: false,
        memberState: res.user?.memberState ?? null,
        membership: null,
        ...roleFlags(user),
      });
      return true;
    } catch (err) {
      if (import.meta.env.DEV) console.error('[auth] login failed:', err);
      // 按「状态码 + 服务端错误码」给出精确文案，避免把「限流 / 账户停用 / 服务端异常」
      // 一律误报成「账号密码错误」：
      //  - 429：登录接口限流（RateLimitGuard 20 次/分钟/IP），提示稍后再试；
      //  - ACCOUNT_DISABLED：账户被停用（回收站软删除 / 服务商挂起），密码本身是对的，
      //    必须明确告知「联系客服或管理员恢复」，否则用户会反复核对手机号与密码；
      //  - 401/400/422：账号或密码错误（含服务端「ACCOUNT_OR_PASSWORD_INVALID」等）；
      //  - 其它（5xx / 网络断开）：统一服务端异常文案。
      const status = (err as { statusCode?: number })?.statusCode;
      const serverCode = (err as { body?: { code?: string } })?.body?.code;
      let key: string;
      if (status === 429) key = 'errors:error.tooManyRequests';
      else if (serverCode === 'ACCOUNT_DISABLED') key = 'errors:error.accountDisabled';
      else if (status === 401 || status === 400 || status === 422) key = 'errors:error.loginFailed';
      else key = 'errors:error.loginServerError';
      set({ error: key, isLoading: false });
      return false;
    }
  },

  forgotPassword: async (identifier) => {
    set({ isLoading: true, error: null });
    try {
      const res = await api.forgotPassword(identifier);
      set({ isLoading: false });
      // D1 模拟送达：回带验证码与渠道，由找回页弹窗展示
      // simulated=true 且无 devCode ⇒ 账户不存在或已停用（服务端未发放凭证）
      return {
        devChannel: res.devChannel,
        devCode: res.devCode,
        simulated: res.simulated,
        delivered: !!res.devCode || !res.simulated,
      };
    } catch (err) {
      if (import.meta.env.DEV) console.error('[auth] forgotPassword failed:', err);
      const status = (err as { statusCode?: number })?.statusCode;
      set({ error: status === 429 ? 'errors:error.tooManyRequests' : 'errors:error.loginServerError', isLoading: false });
      return null;
    }
  },

  resetPassword: async (token, newPassword) => {
    set({ isLoading: true, error: null });
    try {
      await api.resetPassword(token, newPassword);
      set({ isLoading: false });
      return true;
    } catch (err) {
      if (import.meta.env.DEV) console.error('[auth] resetPassword failed:', err);
      const status = (err as { statusCode?: number })?.statusCode;
      const serverCode = (err as { body?: { code?: string } })?.body?.code;
      // ACCOUNT_DISABLED：账户被停用（令牌有效也不允许改密码，避免「重置成功却登不上」）
      // 400 = 令牌无效/过期（RESET_TOKEN_INVALID）；其它 = 服务端异常
      set({
        error:
          serverCode === 'ACCOUNT_DISABLED'
            ? 'errors:error.accountDisabled'
            : status === 400
              ? 'errors:error.resetTokenInvalid'
              : 'errors:error.loginServerError',
        isLoading: false,
      });
      return false;
    }
  },

  pollQrLogin: async (provider, state) => {
    try {
      const res = await api.qrStatus(provider, state);
      if (res.status === 'done' && res.token) {
        const t = res.token;
        // 🔴 角色层门禁：扫码命中的是运营端账号 → 不落本端会话，桥接回 :5174
        if (await divertConsoleLogin(t, set)) return false;
        const user = t.home ? { ...t.user, home: t.home } : t.user;
        setTokens(t.accessToken, t.refreshToken);
        setStoredUser(user);
        // 扫码登录与密码/注册是并列的入口：必须同样落地会员态，
        // 否则预备会员扫码登录后 store.memberState 仍为 null，全站展示条不会出现。
        set({
          user,
          isAuthenticated: true,
          isLoading: false,
          memberState: user?.memberState ?? null,
          membership: null,
          ...roleFlags(user),
        });
        return true;
      }
      return false;
    } catch {
      return false;
    }
  },

  logout: () => {
    clearTokens();
    localStorage.removeItem('user_info');
    set({
      user: null, isAuthenticated: false,
      isProvider: false, isProviderApproved: false, isAdmin: false, isAgent: false,
      error: null, redirectToConsole: null, memberState: null, membership: null,
    });
  },

  clearError: () => set({ error: null }),

  /**
   * 刷新会员状态与权限摘要：转正成功 / 身份材料校验通过后必须调用，
   * 使前端展示、按钮禁用与后端策略判定保持同一步调。
   */
  refreshMemberState: async () => {
    try {
      const membership = await api.getMemberState();
      const current = getStoredUser();
      const merged = current
        ? {
            ...current,
            memberState: membership.memberState,
            identityMaterialVerified: membership.identityMaterialVerified,
          }
        : null;
      if (merged) setStoredUser(merged);
      set({
        membership,
        memberState: membership.memberState,
        ...(merged ? { user: merged } : {}),
      });
      return membership;
    } catch {
      return null;
    }
  },

  rehydrate: () => {
    const user = getStoredUser();
    set({ user, isAuthenticated: !!user, memberState: user?.memberState ?? null, ...roleFlags(user) });
  },

  applyForProvider: async (serviceRoles) => {
    set({ isLoading: true, error: null });
    try {
      // 仅提交资格申请：身份此时不变，故不刷新本地 user（待总台终审通过后生效）
      await api.applyForProvider(serviceRoles);
      set({ isLoading: false });
      return true;
    } catch (err) {
      if (import.meta.env.DEV) console.error('[auth] applyForProvider failed:', err);
      set({ error: 'errors:error.applyProviderFailed', isLoading: false });
      return false;
    }
  },

  // ⚠️ submitProviderReview 实现已移除（后端自助审批端点下线，禁止自助通过资质审核）。

  expandServices: async (serviceRoles) => {
    set({ isLoading: true, error: null });
    try {
      const updated = await api.expandServices(serviceRoles);
      setStoredUser(updated);
      set({ user: updated, isLoading: false, ...roleFlags(updated) });
      return true;
    } catch (err) {
      if (import.meta.env.DEV) console.error('[auth] expandServices failed:', err);
      set({ error: 'errors:error.expandServicesFailed', isLoading: false });
      return false;
    }
  },

  approveServiceRoles: async (userId) => {
    set({ isLoading: true, error: null });
    try {
      const updated = await api.approveServiceRoles(userId);
      setStoredUser(updated);
      set({ user: updated, isLoading: false, ...roleFlags(updated) });
      return true;
    } catch (err) {
      if (import.meta.env.DEV) console.error('[auth] approveServiceRoles failed:', err);
      set({ error: 'errors:error.approveServiceRolesFailed', isLoading: false });
      return false;
    }
  },

  updateProfile: async (dto) => {
    set({ isLoading: true, error: null });
    try {
      const updated = await api.updateProfile(dto);
      setStoredUser(updated);
      set({ user: updated, isLoading: false, ...roleFlags(updated) });
      return true;
    } catch (err) {
      if (import.meta.env.DEV) console.error('[auth] updateProfile failed:', err);
      set({ error: 'errors:error.updateProfileFailed', isLoading: false });
      return false;
    }
  },

  changePassword: async (oldPassword, newPassword) => {
    set({ isLoading: true, error: null });
    try {
      await api.changePassword(oldPassword, newPassword);
      set({ isLoading: false });
      return true;
    } catch (err) {
      if (import.meta.env.DEV) console.error('[auth] changePassword failed:', err);
      set({ error: 'errors:error.changePasswordFailed', isLoading: false });
      return false;
    }
  },
}));
