import { lazy, Suspense, useEffect, useRef } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import Login from './pages/Login';
import ProtectedRoute from './components/ProtectedRoute';
import AppLayout from './components/AppLayout';
import IdentityDriftNotice from './components/IdentityDriftNotice';
import PolicyDeniedNotice from './components/PolicyDeniedNotice';
import { ensureIdentityFresh } from './store/identityDrift';
import { useAuthStore } from './store/authStore';
import { useLanguageDirection } from './hooks/useLanguageDirection';

/**
 * 资质漂移巡检（路由守卫层，全局唯一一处）。
 *
 * 挂载在 App 根节点、随路由变化触发 `ensureIdentityFresh()`（内部 30s 节流 + 单飞），
 * 覆盖「升级为代理商等不会立刻触发 403 」的资质变更：
 * USER → AGENT 时 /api/user/* 对 AGENT 仍然放行，页面不会报错，
 * 只有主动与服务端比对才能发现「本地快照已过期」。
 * 其余（403）场景由 client.ts 的响应拦截层即时发现，二者汇到同一个漂移守卫。
 */
function IdentityWatch() {
  const location = useLocation();
  useEffect(() => {
    // 每次路由变化都尝试一次（节流在函数内部）
    ensureIdentityFresh();
  }, [location.pathname]);
  return null;
}

/**
 * 会员态首屏对齐（App 根挂载一次）。
 * localStorage.user_info 只是登录瞬间的快照：运营端撤销转正、其它标签页完成转正、
 * 或跨端票据桥接写入的旧画像都会让展示条与服务端不一致。
 * 这里只在「登录态 / 账号变化时」拉取一次权威状态，不随路由轮询，避免给全站加请求量。
 */
function MemberStateWatch() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const refreshMemberState = useAuthStore((s) => s.refreshMemberState);
  const syncedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!isAuthenticated) {
      syncedFor.current = null;
      return;
    }
    const key = useAuthStore.getState().user?.id ?? 'anonymous';
    if (syncedFor.current === key) return; // StrictMode 双调用 / 同账号重复渲染只拉一次
    syncedFor.current = key;
    void refreshMemberState();
  }, [isAuthenticated, refreshMemberState]);
  return null;
}

/**
 * 编辑器（含 @h5design/editor 内核 + Konva + GSAP，约 4MB 未压缩）必须**按需加载**：
 * 静态导入会让登录页/首页/作品列表等所有页面都先下载整个画布内核，
 * 直接拖慢首屏。这里改为路由级 code-split，只在进入 /editor/:projectId 时才拉取。
 */
const Editor = lazy(() => import('./pages/Editor'));

/**
 * 登录页（/login）是绝大多数用户的第一个入口，它只应该下载「登录」本身。
 * 但此前 Home / Register / TemplateList / ProjectList / FindServices / QuickMakeWizard
 * 全部是静态导入 —— 只要 App 被求值，这些页面的代码就一起进主 chunk，
 * 实测让登录页多下载了 20+ 个模块（含 qrcode、widgetModules 等重型依赖）。
 * 这里统一改为路由级按需加载，只保留 Login 静态（首屏必需）。
 */
const Home = lazy(() => import('./pages/Home'));
const Register = lazy(() => import('./pages/Register'));
const ForgotPassword = lazy(() => import('./pages/ForgotPassword'));
const TemplateList = lazy(() => import('./pages/TemplateList'));
const ProjectList = lazy(() => import('./pages/ProjectList'));
const FindServices = lazy(() => import('./pages/FindServices'));
const QuickMakeWizard = lazy(() => import('./wizard/QuickMakeWizard'));

/** 用户中心（Phase 2 · 2.4）：终端用户的唯一功能性家。各模块路由级按需加载。 */
const UserCenterLayout = lazy(() => import('./user/UserCenterLayout'));
const UserOverview = lazy(() => import('./user/Overview'));
const UserOrders = lazy(() => import('./user/Orders'));
const UserWallet = lazy(() => import('./user/Wallet'));
const UserCoupons = lazy(() => import('./user/Coupons'));
const UserReviews = lazy(() => import('./user/Reviews'));
const UserFeedback = lazy(() => import('./user/Feedback'));
const UserProviders = lazy(() => import('./user/Providers'));
const UserMessages = lazy(() => import('./user/Messages'));
const UserNotices = lazy(() => import('./user/Notices'));
const UserFlowTickets = lazy(() => import('./user/FlowTickets'));
const UserAccount = lazy(() => import('./user/Account'));
const UserApply = lazy(() => import('./user/Apply'));
// 业务申请表单：原「申请方式」+「申请说明」合并打包而成的独立页
const UserApplyForm = lazy(() => import('./user/ApplyForm'));
const UserGallery = lazy(() => import('./user/Gallery'));
// 批量请柬（§16.4 用户端入口）：名单列表 / 在线编辑 / 生成任务
const UserGuestLists = lazy(() => import('./user/GuestLists'));
const UserGuestListEditor = lazy(() => import('./user/GuestListEditor'));
const UserInvitationJobs = lazy(() => import('./user/InvitationJobs'));
// 模板字段设计（§16.4 入口 A：批量请柬分组，与 admin 共用 @h5design/ui 组件）
const WebTemplateFieldDesign = lazy(() => import('./user/TemplateFieldDesignPage'));
// 社交圈体系（2026-10-19）：我的社交圈 / 创建社交圈 / 圈详情名单页 / 发起活动 / 活动详情
const UserSocialCircles = lazy(() => import('./user/SocialCircles'));
const UserNewSocialCircle = lazy(() => import('./user/NewSocialCircle'));
const UserSocialCircleDetail = lazy(() => import('./user/SocialCircleDetail'));
const UserNewSocialActivity = lazy(() => import('./user/NewSocialActivity'));
const UserSocialActivityDetail = lazy(() => import('./user/SocialActivityDetail'));
// 「社交圈名单共享」详情页（2026-10-23：由共享弹窗改为页面，Feature A 代客制作）
const ShareCirclePage = lazy(() => import('./user/ShareCirclePage'));
// 回收站（2026-10-20）：查看/恢复已删除社交圈、查看隐藏成员名单、彻底删除
const UserRecycle = lazy(() => import('./user/Recycle'));
const UserUpgrade = lazy(() => import('./user/Upgrade'));
const NoticeDetailPage = lazy(() => import('./user/NoticeDetailPage'));
const NoticeFillPage = lazy(() => import('./user/NoticeFillPage'));
const Onboarding = lazy(() => import('./pages/Onboarding'));

/**
 * 发布页（/p/:publishCode）需要注入 GSAP 动画播放器，会额外带上 gsap（约 166KB 未压缩）。
 * 它并不属于登录/首页/作品列表等常规首屏，故同样做路由级 code-split，
 * 避免把 gsap 打进主 chunk 拖慢所有页面。
 * 注意：发布页本身就有全屏 loading（要先拉 schema），Suspense 兜底与之一致，视觉无跳变。
 */
const PublishedPage = lazy(() => import('./pages/PublishedPage'));

/**
 * 公开 H5 邀请落地页（/i/:activityId/:inviteCode）：浏览器可直接访问、无登录。
 * 与发布页同理做路由级 code-split；数据源走无鉴权的 /api/i/:activityId/:inviteCode/preview。
 */
const GuestInvitePage = lazy(() => import('./user/GuestInvitePage'));

/**
 * 服务端导出渲染页（/export-render）—— 无登录态、无导航壳。
 * 只在服务端导出模块以无头浏览器打开时使用，普通用户不会访问到。
 */
const ExportRenderPage = lazy(() => import('./pages/ExportRenderPage'));

// 注意：原 web 端「我的订单 / 我的消息 / 账户详情 / 账号设置 / 我的收藏 /
// 代理商工作台 / 审核台 / 服务商后台」等页面与运营端（:5174）同类内容重复，
// 已按需求从 web 端彻底移除，统一到运营端处理。以下仅保留 web 端自有内容。

/** 懒加载路由的统一占位：与页面自身的 loading 态保持一致，避免闪烁跳变。 */
function RouteFallback({ label = '…' }: { label?: string }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-900 text-gray-400">
      {label}
    </div>
  );
}

export default function App() {
  useLanguageDirection();

  return (
    <BrowserRouter>
      {/* 资质漂移：巡检 + 统一提示（二者均应只存在于 App 根，业务页不重复实现） */}
      <IdentityWatch />
      <MemberStateWatch />
      <IdentityDriftNotice />
      {/* 统一权限策略拒绝提示：全站唯一出口，引导一律落「账户详情」编辑态 */}
      <PolicyDeniedNotice />
      <Routes>
        {/* 全站布局：含固定顶部导航 SiteHeader */}
        <Route element={<AppLayout />}>
          {/* 公开路由 */}
          <Route path="/" element={<Home />} />
          <Route path="/templates" element={<TemplateList />} />
          <Route path="/find-services" element={<FindServices />} />
          <Route path="/quick-make" element={<QuickMakeWizard />} />

          {/* 用户中心（Phase 2 · 2.4）：订单 / 钱包 / 优惠券 / 评价 / 反馈 / 服务商 / 消息 / 公告 / 账户 / 我的作品 */}
          <Route
            path="/user"
            element={
              <ProtectedRoute>
                <UserCenterLayout />
              </ProtectedRoute>
            }
          >
            <Route index element={<UserOverview />} />
            <Route path="works" element={<ProjectList />} />
            <Route path="orders" element={<UserOrders />} />
            <Route path="wallet" element={<UserWallet />} />
            <Route path="coupons" element={<UserCoupons />} />
            <Route path="reviews" element={<UserReviews />} />
            <Route path="feedback" element={<UserFeedback />} />
            <Route path="providers" element={<UserProviders />} />
            <Route path="messages" element={<UserMessages />} />
            <Route path="notices" element={<UserNotices />} />
            <Route path="flow-tickets" element={<UserFlowTickets />} />
            <Route path="notices/:id" element={<NoticeDetailPage />} />
            <Route path="notices/fill" element={<NoticeFillPage />} />
            {/* 账户详情：注册 / 预备会员的唯一落点，完善资料在其「编辑」态完成（独立资料页已下线） */}
            <Route path="account" element={<UserAccount />} />
            {/* 请柬事务中心：我的图库（§2.2 终端用户图片管理，已并入请柬事务中心分组） */}
            <Route path="gallery" element={<UserGallery />} />
            {/* 批量请柬（§16.4 入口 A）：名单模板下载 / 导入 / 在线编辑 + 生成任务进度 */}
            <Route path="invitations/lists" element={<UserGuestLists />} />
            <Route path="invitations/lists/:listId" element={<UserGuestListEditor />} />
            <Route path="invitations/jobs" element={<UserInvitationJobs />} />
            <Route path="invitations/fields" element={<WebTemplateFieldDesign />} />
            {/* 社交圈体系：列表 / 创建 / 详情名单页 / 发起活动 / 活动详情 */}
            <Route path="social-circles" element={<UserSocialCircles />} />
            <Route path="social-circles/new" element={<UserNewSocialCircle />} />
            <Route path="social-circles/:circleId" element={<UserSocialCircleDetail />} />
            <Route path="social-circles/:circleId/share" element={<ShareCirclePage />} />
            <Route path="social-circles/:circleId/activities/new" element={<UserNewSocialActivity />} />
            <Route path="social-activities/:activityId" element={<UserSocialActivityDetail />} />
            <Route path="recycle" element={<UserRecycle />} />
            <Route path="upgrade" element={<UserUpgrade />} />
            {/* 资格申请流水（身份卡 + 我的申请） */}
            <Route path="apply" element={<UserApply />} />
            {/* 业务申请表单：独立页，承载原「申请方式」+「申请说明」合并后的完整表单 */}
            <Route path="apply-form" element={<UserApplyForm />} />
          </Route>

          {/* 旧「我的作品」独立路由：重定向到个人中心内的同名页（保留深链 / 书签兼容） */}
          <Route path="/dashboard" element={<Navigate to="/user/works" replace />} />
        </Route>

        {/* 独立路由：无顶部导航 */}
        <Route path="/login" element={<Login />} />
        <Route
          path="/register"
          element={
            <Suspense fallback={<RouteFallback />}>
              <Register />
            </Suspense>
          }
        />
        {/* 忘记密码 / 重置密码（G-4）：独立路由，无顶部导航 */}
        <Route
          path="/forgot-password"
          element={
            <Suspense fallback={<RouteFallback />}>
              <ForgotPassword />
            </Suspense>
          }
        />
        {/* 注册即入驻第二步：资料填写（需登录态；提交后进入既有入驻审核管线） */}
        <Route
          path="/onboarding"
          element={
            <ProtectedRoute>
              <Suspense fallback={<RouteFallback />}>
                <Onboarding />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/p/:publishCode"
          element={
            <Suspense fallback={<RouteFallback />}>
              <PublishedPage />
            </Suspense>
          }
        />

        {/* 公开 H5 邀请落地页：无登录（宾客专属链接浏览器直达） */}
        <Route
          path="/i/:activityId/:inviteCode"
          element={
            <Suspense fallback={<RouteFallback />}>
              <GuestInvitePage />
            </Suspense>
          }
        />

        {/* 服务端导出渲染目标页：无壳、无鉴权渲染器劫持，仅供无头浏览器截图 */}
        <Route
          path="/export-render"
          element={
            <Suspense fallback={<RouteFallback />}>
              <ExportRenderPage />
            </Suspense>
          }
        />

        {/* 编辑器：工具态，无顶部导航（懒加载，避免拖慢其它页面首屏） */}
        <Route
          path="/editor/:projectId"
          element={
            <Suspense fallback={<RouteFallback label="正在加载编辑器…" />}>
              <Editor />
            </Suspense>
          }
        />

        {/* 兜底 */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
