# 项目长期记忆 — 庆柬云 / TAKLIP Cloud（精简版）

## 0 架构 / 环境 / 迁移（铁律）
- 仓库 github.com/izqilar/Taklip(main)。apps/server(:3000 NestJS+Prisma+PG+Redis)/admin(:5174 Refine+antd)/web(:5173 React18+Vite+Konva9+GSAP+i18n 6语言含RTL)；包 @h5design/core(改后必重建 dist)/editor/render/ui。
- 角色 USER/SERVICE_PROVIDER/AGENT/ADMIN；权限真相源 DataScopeInterceptor(ALL/REGION/SELF)；金额以分存；未实现功能统一「该功能即将上线」。
- DB `postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform`；账号 ADMIN 13800000002/SP 13800000001(dev123456)、USER 13900001001~003(Test123456)。
- :3000 跑 `node dist/main`，watchdog 每5s探活重启。改 server → build:compiled → 停 :3000 进程让看门狗拉新 dist；改 core → 重建 dist。验证 `pnpm --filter @h5design/<pkg> run typecheck`。
- 迁移铁律：`migrate dev` 禁用 → 手写 migration.sql → `db execute --file` → `migrate resolve --applied` → `generate`；generate 遇 EPERM 先停 watchdog+node。⚠️ 曾有毒迁移被 resolve 但 SQL 未执行致库↔schema 漂移，改列后用 `migrate diff --from-url <DB> --to-schema-datamodel --script` 核对。
- 迁移漂移已审计(2026-10-17)：9 表 `updated_at DROP DEFAULT`、三个 partial 唯一索引被报 CreateIndex 均属无害噪音，勿"补"。

## 1 通用坑（铁律）
- i18n `apps/*/i18n/locales/**/*.json` 是 CRLF：整文件 Write 会转 LF 致 diff 暴涨 → **按字节插入/替换**；4 个非中英语言包勿全量重写；`t(x,{defaultValue})` 勿 `t(x)||''`。
- 编辑器只认扁平属性、不读 el.props；仅 visible===false 隐藏；图片 DOM 须内联 maxWidth/Height:'none'。
- 服务端 CORS 白名单只放行 localhost:5173/5174（main.ts）：浏览器验证 admin 必须用 `http://localhost:5174`，用 127.0.0.1 会 preflight 失败「Failed to fetch」（环境问题非缺陷）。
- web+admin 两个 build **不可并行**（资源争抢双双失败），逐个前台跑。
- git 推送：`GIT_TERMINAL_PROMPT=0 git -c http.proxy=http://127.0.0.1:7890 -c credential.helper= push`；多会话约定「修改不提交、跨轮累积」。

## 2 UI / 登录 / 运营端接 web
- web 个人中心 `grid md:grid-cols-[240px_1fr]` 禁居中；页面头 `<h2 className="mb-4 text-lg font-semibold text-gray-800">`；表格 `w-full border-collapse text-sm`+`bg-gray-50` 表头；主按钮 `bg-[#0089e6]`；运营端原生实现禁 iframe。
- 统一登录落点 USER→web /user/works；SP→admin /sp/studio；AGENT/ADMIN→admin dashboard。多方式登录+密码找回+扫码已落地（docs/登录入口多方式登录与密码找回改造开发文档.md）。
- 运营端接 web：ADMIN 取 objectScope.id 作 subject，GET 拼 ?subject=、POST subjBody；**只读闸门 readonly 默认 true**——ADMIN+subject 视角看不到「分享邀请码」等写操作按钮（canWrite=isOwnView||!readonly），须 USER 本人视角。
- 🔴 effectiveUser 铁律：service 用 resolveScope 且下游依赖 scope.userId 时，ADMIN+subject 必须先 `{...user,id:subject}` 改写（orgId 对不代表 userId 对）。

## 3 图库 / 批量请柬
- 私有存储 private-assets/users/{userId}/imgs/{cuid}.webp；行级 WHERE userId=:me+404+cuid 防跨用户泄露；配额 AGENT/SP [10,16,20,26,30]、USER [4,6,10,16] 超限 429；并发锁 pg_advisory_xact_lock 须 $executeRaw。
- 批量请柬：remaining=totalRenderable−alreadyRendered 为「可用生成次数」唯一真值；batchGenerate 记账必须落事务内（事务级锁提交即释放，事务外覆写会丢更新）；名单编辑器 tmp_ 行守卫必保留。

## 4 社交圈链路（真值 docs/社交圈链路备忘.md，web/admin 两端同源镜像）
- 路由两端逐字一致：/user/social-circles(列表/new/:id详情/activities/new)、/user/social-activities/:activityId；菜单真值 web shared.tsx USER_CENTER_NAV ↔ admin config/resources.tsx。
- 字段联动唯一真值 core collect-fields.ts：MEMBER_FIELD_BY_COLLECT_KEY / buildMemberListColumns / buildMemberFormItems；「添加成员」弹窗、CollectFieldPreview、admin renderCollectPreviewField 三处控件口径必须一致；家庭住址复用 address 键。
- **活动级分享邀请码**：`InvitationActivity.shareCode`，`POST /:id/share-code` 幂等（旧 publish() 已删，曾重复点击 409 COLLECTING→COLLECTING）。宾客自助提交 `POST /api/i/:activityId/:code/submit`（无 guard），身份归并 JWT userId→wxOpenid→unionid→手机号→归一化姓名，事务+pg_advisory_xact_lock，同事务 upsert CircleMember(joinSource=INVITE_LINK)。
- **处理状态真值** = ActivityGuest.shareSubmittedAt（空=待处理），勿用 rsvpSubmitted。活动详情宾客表只读（无复选框/无行内按钮），「操作状态」列。
- **采集字段三处同源**：create() 未传 defs 且带 circleId → 继承圈子「活动设计」快照；effectiveCollectDefs(a)（自身→圈子→空）被 detail()(+自愈写回)/invitePreview()/submitInvite() 共用；漏一处即复现弹窗空白+EMPTY_VALUES。
- **分享链接可达性**：VITE_WEB_BASE 写死局域网 IP 换网络即死链；一律 resolveReachableWebBase()（web share.ts / admin utility.ts）每次开弹窗重解析+重生成二维码；shareCode 幂等稳定。
- **圈内名单 = 双源合流**（分享采集 submit + 外部导入 members/import）。2026-10-22 晚定稿：「列显示」复选框下拉（默认勾选 序号/姓名/工作单位/关系，敏感列仅圈主可勾选；复选框列与操作列恒显）；按钮序 列显示→添加成员→导入宾客(绿 #16a34a)→批量删除(红 #c81e42，DELETE /:id/members，发起人 409 CREATOR_LOCKED)。🔴 默认列集合初始化闸门必须用 `detail` 非空——用「列清单非空」会在动态列落位前固化缺列子集。
- **分享弹窗（对齐设计稿）**：标题「共建社交名单」+副文案「请填写以下信息，便于我们为您安排席位与接待」；无「活动详情」切换按钮；右栏顶部「新郎 ❤️ 新娘」婚礼盛宴标题行（非婚礼用活动标题）；二维码下方 复制链接(红)/下载二维码(蓝)/在浏览器打开 H5(白底红框按钮)+居中红底关闭；左栏 CollectFieldPreview editable + 绿色「确认并提交」**匿名** POST 公开 submit（代填语义不带 Authorization）；详情页 load() 须 loadedRef 仅首帧 loading（否则刷新卸载弹窗丢成功态）。
- 验证脚本：scripts/_social_share_flow_e2e.cjs（40/40）、scripts/_social_ui_verify.mjs（47/47，截图 shots/_social_ui_*.png、_wedding_dialog_design_check.png、_admin_*.png）。

## 17 从社交圈创建名单（2026-10-22，宾客名单第二建单入口）
- 入口：宾客名单页「新建名单」右侧「从社交圈创建名单」按钮；**无已加入圈子禁用**（admin 另加 canWrite）；弹窗严格对齐设计稿（深色标题栏/社交圈下拉/字段复选下拉含「已选 x / y 项」/绿创建名单/字段标签行/圈内名单表格含复选框·序号·动态列·移除；设计稿无底部按钮行）。
- 服务端 `POST /api/social-circles/:id/create-guest-list`：importMembers 反向管线；访问 = 圈主或已加入成员（越权 404）；**手机号明文映射只在服务端**（前端只传 circleId+fieldKeys+memberIds）；字段白名单 usedCircleFieldKeys（非圈主剔敏字段，勾选即 400）；键映射 = memberFromRecord 逆映射（relation→relationship、unit→work_unit、extra 原样）；createList 第 4 参 columnDefs 完全取代模板快照；记录先内存校验（问题字段置空挽救、全空跳过、零条 400 不建空头名单）；名单名缺省 = 圈名。
- 🔴 **列序铁律**：弹窗提交必须发 `visibleFields.map(f=>f.id)`（规范序 FIELD_DISPLAY_ORDER：丈夫/夫人姓名在前、社交关系在手机号后），**禁止发 Set 展开序**——用户来回勾选会漂移列序（UI 验证真实复现）。默认勾选口径：恒选 工作单位/手机号/社交关系 + 身份二择一（夫妻成对选夫妻、否则选姓名）。
- social-circle 模块 err422 返回 **400**（与 guest-list 真 422 不同口径，勿混）。
- 文件：web `user/CreateListFromCircleDialog.tsx` + `user/GuestLists.tsx`；admin `pages/user/UserCreateListFromCircleDialog.tsx` + `UserGuestLists.tsx`；i18n `guest.fromCircle.*`（zh-CN/en 字节插入保 CRLF）。
- 验证：scripts/_circle_create_list_e2e.cjs（30/30）、scripts/_circle_create_list_ui.mjs（28/28）；回归 _social_share_flow_e2e.cjs 40/40；docs/社交圈链路备忘.md §4.6。

## 18 通用回收站 + 配对记录删除（2026-10-23，真值 docs/通用回收站备忘.md）
- **RecycleItem 模型**（schema 末尾）：contentType 注册表（CIRCLE/GUEST_LIST/PAIR_RECORD/PROJECT）+ contentId + contentName 快照 + ownerId/ownerType/orgId/clientId + deletedAt 入站时间 + meta JSON；唯一键 (contentType, contentId)。迁移 20261023100000 含既有社交圈软删数据补写登记行（ON CONFLICT DO NOTHING，3 行）。软删列：BatchRenderProject.deletedAt、Project.deletedAt 新增；GuestList/SocialCircle 复用。
- **recycle 模块**（apps/server/src/recycle/）：writer 纯函数写站（recordRecycleItem/clearRecycleItem，Prisma.TransactionClient 从 ../../prisma/prisma-client 导入，勿 @prisma/client）；service switch 分发 restore/purge 到四内容服务（逻辑真值留内容模块）；controller `/api/recycle` GET + POST :id/restore + DELETE :id/permanent（subject query+body 双通道）；AGENT 无权，ADMIN 仅 subject 监督窗口。
- **配对记录删除状态分流**（DELETE /api/invitations/projects/:id）：DRAFT → 物理删四表（jobs/snapshot/selection/project）不入站；LOCKED/PAID → 软删 + 写站（meta：state/purchasedHeadcount/paidRendered/purchasedRerender/pairCount/templateTitle/listName/projectCode）。projectWhere 增 deleted:'null'|'notNull'|'any' 参数（默认 'null'）。
- **FK 级联实况**：GuestRecord→GuestList、ProjectVersion→Project 有级联；RenderJob/RenderSnapshot/GuestListSelection/CircleMember **无 FK**，purge 必须显式 deleteMany；产物文件 unlink 尽力删。僵尸登记行：restore 404 引导彻底删除，purge 幂等清站。
- 前端：web InvitationJobs 配对记录「操作」列 + 双态删除弹窗（DRAFT 硬删警告 / 已付费回收站说明+琥珀风险框含已购已渲染）；Recycle.tsx 通用化（ContentTypeBadge 四色 + 过滤 chips + CIRCLE 查看名单按需 listRecycleCircles + 已付费彻底删除风险 Modal）；admin UserInvitationCenter/UserRecycle 同源镜像（canWrite/readonly 闸门 + subject 透传）。i18n：userCenter.recycle.* + guest.batch.pairDelete.* + guest.deleteToRecycleConfirm。
- 🔴 **i18n 字节插入三坑**：①存在性判断勿用 `"recycle": {\r\n`（会误判 userCenter.circle.recycle 子块），用新块独有键 filterAll/purgePairConfirm；②锚 circle 块收尾插新块**不补尾随逗号**（rest 自带或不需要，补了产生非法尾逗号）；③guest 直属键必须锚 guest 块（锚 batch 收尾会误插进 guest.batch）。脚本：_recycle_i18n_insert.cjs / _recycle_i18n_fix_confirm_key.cjs（均幂等）。
- 验证：**_recycle_bin_e2e.cjs 64/64**、**_recycle_bin_ui.mjs 32/32**（截图 shots/_recycle_bin_ui_{1..4}_*.png）；回归 _social_share_flow_e2e.cjs 40/40、_circle_create_list_e2e.cjs 30/30；三端 typecheck 0；web/admin 生产构建均通过。
- 🔴 **构建盘符大小写坑（Vite5 Windows）**：admin/index.html 含内联 `<style>`，从 `d:\`（小写盘符）跑 `pnpm --filter @h5design/admin run build` 必报 `[vite:html-inline-proxy] No matching HTML proxy module found`（proxy key = `file.replace(config.root,'')`，盘符大小写不一致即 miss）。解法：工作目录用大写 `cd /D/MyWorkBuddy/...`，或进包目录 `pnpm exec vite build`。非代码缺陷。
- 🔴 **E2E 脚本 env**：从仓库根跑依赖 prisma-client 的脚本（如 `_social_share_flow_e2e.cjs`）需前置 `DATABASE_URL=postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform`（客户端不自动读 apps/server/.env）。
- **2026-10-23 三处优化（同弹窗/入口）**：①「取消」次级按钮 `from-circle-cancel` 在「创建名单」右侧（两者包进 `ml-auto` flex 组），点击先清空 selectedFieldIds/selectedMemberIds/removedMemberIds 再 onClose（不建单、不保留已选；重开回默认「已选 5 / 7」、被移除成员恢复）；②已选字段标签「×」`from-circle-tag-remove-${id}`：原生 button + aria-label/title「移除字段 {{field}}」+ hover 红字浅红底 + focus-visible ring，仅 toggleField(id)；🔴 **admin 全内联样式无 CSS hover → hoverCancel/hoverTag 状态 + onMouseEnter/Leave/onFocus/onBlur 驱动**（勿引入 Tailwind class 破文件约定）；③入口按钮改绿 `#16a34a/#15803d`（admin 用 hoverFromCircle 状态）。
- 验证：_from_circle_ui_tweaks.mjs 34/34、_from_circle_admin_ui_tweaks.mjs 23/23；回归 _circle_create_list_ui.mjs 28/28、_circle_create_list_e2e.cjs 30/30。i18n 新键脚本 _from_circle_i18n_add.cjs（幂等）。
- 🔴 **运营端表单外溢铁律（2026-10-23 实测）**：admin `tailwind.config.js` 关了 preflight（避免覆盖 antd），原生 `input/textarea` 因此是 **content-box**——凡 `width:100%` 的表单控件必须在 `socialCircleParts.tsx::inputStyle` 显式 `boxSizing:'border-box'`，否则外溢 22px（padding20+border2）压住相邻栅格列；`select` UA 默认 border-box 不中招（故常表现为"部分控件重叠"）。栅格一律 `repeat(2, minmax(0,1fr))`（勿用 `1fr 1fr`），多行文本 label 需 `gridColumn:'1 / -1'`（对齐 web `sm:col-span-2`），栏 padding 24 对齐 web `p-6`。
- **两端弹窗不共用组件**：「共建社交名单」web = `SocialActivityDetail.tsx::InviteShareDialog` + `collectFieldPreview.tsx`；admin = `UserSocialActivityDetail.tsx::InviteShareDialog` + 同文件 `renderCollectPreviewField()`。改布局必须两端各改，真值脚本 `scripts/_share_dialog_layout_parity.mjs`（9/9，逐字段比对 x/w/right + 溢出 + 重叠 + box-sizing）。
- 🔴 **运营端表单外溢铁律（2026-10-23 实测）**：admin `tailwind.config.js` 关了 preflight（避免覆盖 antd），原生 `input/textarea` 因此是 **content-box**——凡 `width:100%` 的表单控件必须在 `socialCircleParts.tsx::inputStyle` 显式 `boxSizing:'border-box'`，否则外溢 22px（padding20+border2）压住相邻栅格列；`select` UA 默认 border-box 不中招（故常表现为"部分控件重叠"）。栅格一律 `repeat(2, minmax(0,1fr))`（勿用 `1fr 1fr`），多行文本 label 需 `gridColumn:'1 / -1'`（对齐 web `sm:col-span-2`），栏 padding 24 对齐 web `p-6`。
- **两端弹窗不共用组件**：「共建社交名单」web = `SocialActivityDetail.tsx::InviteShareDialog` + `collectFieldPreview.tsx`；admin = `UserSocialActivityDetail.tsx::InviteShareDialog` + 同文件 `renderCollectPreviewField()`。改布局必须两端各改，真值脚本 `scripts/_share_dialog_layout_parity.mjs`（9/9，逐字段比对 x/w/right + 溢出 + 重叠 + box-sizing）。
- **菜单顺序（2026-10-23）**：「我的社交圈」两端均由「请柬事务中心」末项上移至「名单模板」与「宾客名单」之间（web `shared.tsx` USER_CENTER_NAV；admin `resources.tsx` 用户视角资源块）。运营端 sider 顺序 = resources 数组顺序；web = USER_CENTER_NAV 数组序。真值脚本 `scripts/_menu_order_verify.mjs`（13/13）。⚠️ UI 验证脚本勿并行跑（共享用户夹具计数互相干扰，已复跑排除）。
