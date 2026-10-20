# 项目长期记忆 — 庆柬云 / TAKLIP Cloud（精简版）

## 0 架构 / 角色 / 视角
- 仓库 github.com/izqilar/Taklip(main)。apps/server(:3000 NestJS+Prisma+PG+Redis)/admin(:5174 Refine+antd)/web(:5173 React18+Vite+Konva9+GSAP+i18n 6语言含RTL)。包 @h5design/core(改后必重建 dist)/editor/render/ui。
- 角色 USER/SERVICE_PROVIDER/AGENT/ADMIN；权限真相源 DataScopeInterceptor(ALL/REGION/SELF)；金额以分存。未实现功能统一「该功能即将上线」。

## 1 环境 / 启动 / 迁移(铁律)
- DB `postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform`。账号 ADMIN 13800000002 / SP 13800000001(dev123456) / USER 13900001001~003(Test123456)。
- :3000 跑 `node dist/main`，watchdog 每5s探活重启。**改 server → `pnpm --filter @h5design/server run build:compiled` → 停 :3000 进程让看门狗拉新 dist**；改 core → 重建 dist。验证 `pnpm --filter @h5design/<pkg> run typecheck`。
- 迁移铁律：`prisma migrate dev` 禁用 → 手写 migration.sql → `prisma db execute --file` → `prisma migrate resolve --applied <name>` → `prisma generate`。**generate 遇 query_engine EPERM → 先停 watchdog+node dist/main**。⚠️ 历史坑：部分迁移曾被 `migrate resolve` 标记 applied 但 SQL 从未在库执行 → 库结构与 schema 漂移；新增/改列后用 `prisma migrate diff --from-url <DB> --to-schema-datamodel schema.prisma --script` 核对缺口。

## 2 字体(RTL)
- 字体三管线真值 apps/server/src/console/font-catalog.ts(目录扫描)；core buildFontFamilyStack 文本含维文且 !coverage.uyghur 整段回退 NotoNaskhArabic-Regular。

## 3 编辑器 / 渲染铁律
- 只认扁平属性、不读 el.props；仅 visible===false 隐藏。填充 core fill.ts 六类型分槽；切回单色须 clearedFillProps()。
- 图片裁剪三端逐行等价；DOM 须内联 maxWidth/Height:'none'(否则被 tailwind preflight 压回框宽)。图片 resize 橡皮筋：非文本元素走「组缩放复位+尺寸落数据层」。图片填充几何 core imageFillGeometry 三端唯一真值；文本按元素自身 w/h。
- 图片形状裁剪(clip.shape!=='none')：边框须沿轮廓描边 + 阴影放无 clip-path 外层 wrapper(drop-shadow)；改形状边框/阴影必动 core+EditorCanvas+KonvaElement+SchemaRenderer 四处。
- 暗色主题：html.dark 集中式覆盖层；Portal 到 body 浮层须自带 light+dark 双份 CSS。

## 4 导出
图片=服务端 /export/prepare(puppeteer+ffmpeg)；视频/GIF=客户端。付费字体授权决定分辨率/水印。

## 5 通用坑(铁律)
- i18n 文件 apps/*/i18n/locales/**/*.json 是 CRLF；Edit/Write 整文件转 LF 致 diff 暴涨 → 按字节插入；4 个非中英语言包勿全量重写。t(x,{defaultValue}) 勿 t(x)||''。
- 颜色选择器色相条「位置↔色相」三处同源(hueFromNorm/normFromHue/HUE_TRACK_BG)。自写 fetch JSON 须显式 Content-Type；前端问题须真实浏览器复现。

## 6 UI / 登录 / 入驻
- web 个人中心 grid md:grid-cols-[240px_1fr] 禁居中。统一登录落点 USER→web /user/works；SP→admin /sp/studio；AGENT/ADMIN→admin dashboard。入驻：注册只建 USER；role/providerStatus 变更仅总台终审。

## 7 图库(私有存储/配额)
- 私有存储 private-assets/users/{userId}/imgs/{cuid}.webp(须 gitignore)。防跨用户泄露：行级 WHERE userId=:me+404+cuid。配额 AGENT/SP→TIER_GALLERY_LIMIT[tier]=[10,16,20,26,30]；USER→USER_GALLERY_LIMIT[vip]=[4,6,10,16]，超限 429。并发锁 pg_advisory_xact_lock(hashtext(userId)) 须 $executeRaw(void 不可 $queryRaw)。

## 8 批量请柬 / 诚邀名单(真值文档见 docs/)
- 配额真值 projectView()：FREE_SAMPLE_CAP=3 + purchasedHeadcount=totalRenderable；remaining=totalRenderable−alreadyRendered（「可用生成次数」唯一真值=remaining）。达上限再生成 per-record RERENDER_LIMIT=5，越限消耗 1 全局额度(paidRendered+=1)并 renderCounts[id] 重置为 1。
- 记账铁律：batchGenerate 写 freeRendered/paidRendered/renderCounts 必须落事务内；pg_advisory_xact_lock 是事务级锁、提交即释放，事务外覆写会刷回已写值+并发丢更新。
- 名单编辑器不变量：临时行 tmp_ 仅本地占位、saveRow 首行 `if(row.id.startsWith('tmp_')) return` 守卫必保留；新建名单 POST 带 templateId→createList 快照 columnDefs；名称回填须另 GET /:id；「返回」改「保存并返回」防重入。

## 9 运营端接 web 端：原生开发(禁止 iframe)
- subject 监督口径：ADMIN 取 objectScope.id 作 subject；服务端 subjectId(req,subject) 范式。前端 GET withSubj 拼 ?subject=、POST subjBody 展开进 body。只读闸门 readonly 默认 true。
- 菜单/三模块对齐真值：web USER_CENTER_NAV ↔ admin config/resources.tsx；请柬事务中心 key invitationcenter。

## 10 登录模块改造(✅ 已实现并验证)
- 文档 docs/登录入口多方式登录与密码找回改造开发文档.md（v1.0.0 已实施）。第12章决策 D1–D8 全部落地：
  - 多方式登录：LoginDto 显式 type(phone/email/userId/username, username→nickname) + password；D2 nickname 强制唯一、D3 realName 不入登录标识、D7 运营端亦支持 email/username。
  - 密码找回：方案A resetTokenHash/Expiry/Used(sha256+30min 单次)；D1 无邮件/SMS 通道→模拟送达回带 devCode；防枚举统一文案。
  - 微信/QQ 扫码：qrStart(state+二维码URL)/qrStatus(轮询 done 一次性令牌)/qrCallback(重定向)/qrDevScan(开发态模拟)；qqOpenid 新增 @unique。
  - 客户端：web Login.tsx 多 Tab(密码/短信占位/D端二维码)、ForgotPassword.tsx 两步；admin Login.tsx 支持 type 选择。
- 验证：scripts/verify_login_multimethod.mjs 端到端 18/18 通过；三端 typecheck 0。
- ⚠️ 实施期踩坑：User.wxOpenid 库内为 camelCase 但 schema @map("wx_openid")→经两次迁移(20261012140000 误重命名为 wx_open_id，20261012150000 纠正为 wx_openid)修复；qq_openid 由 20261012130000 新增；DDL 与 schema 漂移须核对。

## 11 git 推送
7890 代理可用。TK=$(sed -nE 's#^https://[^:]*:([^@]*)@github\.com.*#\1#p' ~/.git-credentials|head -1)；GIT_TERMINAL_PROMPT=0 git -c http.proxy=http://127.0.0.1:7890 -c credential.helper= push ...

## 12 歧义键统一 + 营销分组(✅ 已实现并验证，未 commit)
- **歧义键**：12 旧键(Gentleman/Gentlewoman/gentleman/gentlewoman/guest_husband/guest_wife/ext_husband/ext_wife/d_h/d_w/Male/Female)全量迁到 husband_name/wife_name；三层防线=数据迁移(M1–M8)+读时兼容 `GUEST_FIELD_KEY_ALIASES`(core guest-fields.ts，新→旧反向索引 OLD_KEYS_BY_STANDARD)+写入收紧 KEY_RE `^[a-z]`(ui TemplateFieldDesign)。代码层零硬编码，全数据驱动。core 27/27、四端 typecheck 0、E2E 13/13。
- **营销分组**（真值 docs/营销分组-功能策划建议.md v1.0，决策 2/7/9/10 按建议落地，决策 4 群发暂缓）：`MarketingGroup.projectId` 1:1 绑定投放句柄(不用 BATCH_PROJECT 成员)；`POST /:id/generate` 第 0 步归属预检顺序不可颠倒；GUEST_LIST 展开+跨名单 recordId 并集；错误人话(EMPTY_GROUP/402 带 remaining/409)。
- 🔴 **effectiveUser 铁律**：凡 service 用 `resolveScope(user,...)` 且下游依赖 `scope.userId`(模板归属 `Project.userId===scope.userId`、createProject 落主)，ADMIN+subject 必须先 `{...user, id: subject}` 改写——orgId 对不代表 userId 对（本轮 generate 恒 400 TEMPLATE_INVALID 根因）。范式 invitation.controller.ts:50-56。
- **字段预检三段式**(§3.6/决策9 只警告不阻断)：`invitation.service.ts precheckFields(scope,templateId,listIds,opts)` ①columnDefs ②data 并集兜底(36% 名单常态) ③PlaceholderRegistry(record+requiredDef，实测 3 条)；绑定项目 variableMapping/elementBindings 必传 opts；`POST /:id/precheck` 前端 Modal 自动预检按名单分行。后端 44/44、前端 typecheck 0。
- **purchase 闸门**(决策10)：POST /api/invitations/purchase 环境闸门 INVITATION_PURCHASE_MODE=mock(默认关，403 码 PURCHASE_DISABLED「支付通道建设中，请稍后再试」)；.env 开 mock、.env.example 注释项。E2E 4/4(关时零额度变动)。
- EMPTY_SELECTION 文案已改「勾选人员不存在或已被删除」(码不动；:658「请至少勾选 1 人」勿动)。
- 验证脚本 scripts/_{_fix_effuser_generate,_precheck_e2e,_purchase_gate_e2e,_qa_frontend_gen_smoke}.cjs 可重复执行。git 基线 7b0dc4f 未提交。

## 13 迁移漂移审计结论(2026-10-17，防误判)
- 上线前跑 `scripts/_release_checklist.cjs`(只读一致性核查，FAIL 退出码 1)。
- **已知无害 diff 噪音**(`prisma migrate diff --from-url <DB> --to-schema-datamodel`)：9 张表 `updated_at DROP DEFAULT`(db push 建表带库默认值，Prisma 恒显式写，无害)；`User_email_key`/`User_nickname_key`/`User_qqOpenid_key` 被报 CreateIndex——三个 partial 唯一索引实际都在且唯一性有效(登录迁移手建)，qq 索引名与 Prisma 默认命名习惯不同而已，**别当作缺索引去"补"**。
- 已修真漂移：`Message_author_id_fkey` RESTRICT→SET NULL(20261017140000；删有消息用户原本必 500)；`WorkImageRef.createdAt` 补 @map("created_at")(20261017130000 零 DDL 迁移；缺 map 时 Prisma 生成 camelCase 列名必 42703，与历史 wx_openid 同类)。
- `ProviderClient`/`ProviderClientReach` 建表迁移 20261017120000(实勘 DDL 还原；ProviderClient 时间列 camelCase、Reach 为 created_at snake 且无 updatedAt)。

## 14 社交圈能力(标准规范终版, docs/字段架构重构-标准化落地开发规范.md v2.0)
- **两端同步建设**：均在「请柬事务中心」下新增「我的社交圈」菜单，路径逐字一致
  `/user/social-circles`(列表)、`/user/social-circles/new`(创建)、
  `/user/social-circles/:circleId`(详情/名单页)、
  `/user/social-circles/:circleId/activities/new`(发起活动)、
  `/user/social-activities/:activityId`(活动详情)。
  web 真值 `apps/web/src/user/shared.tsx` USER_CENTER_NAV(group='请柬事务中心')；
  运营端真值 `apps/admin/src/config/resources.tsx`(group='invitationcenter')。
  路由注册：web `apps/web/src/App.tsx`(UserCenterLayout 子路由, 参照 :144)；
  运营端 `apps/admin/src/App.tsx`(绝对路径, 参照 :510-513)。
- **四模块**：发起活动 / 我的社交圈 / 创建社交圈 / 人员选取。
- **按钮命名**：详情页「发起活动」= 发起请柬活动；「创建社交圈」= 从既有圈人员重组新圈。不得同名。
- 🔴 **预备用户 vs 预备会员(易混, 必须分清)**：
  - 预备会员 = 有 `User` 行(微信授权建档) + `memberLevel=PROVISIONAL`；
  - 预备用户 = **不建 `User` 行**，采集信息仅存 `ActivityGuest.provisionalProfile`；
  - 升格(注册/绑手机号)须在事务内按 unionid→phone 匹配认领，并用 `pg_advisory_xact_lock` 串行化。
- **名单页字段建议**：默认 序号/姓名/称谓/性别/单位/联系电话(脱敏)/操作；
  微信号/QQ号/家庭住址 为可选列默认关闭；家庭住址仅发起人二次确认可见。
  家庭住址**复用 `address` 键、不新增 `home_address`**(防歧义键复发)。
  `wechat`/`qq` 为**需新增**的标准键(现有 `GUEST_FIELD_DEFS` 仅 8 键)。
- **新增状态机**：`CircleMember.status`(PENDING→JOINED→LEFT/REJECTED)、
  `SocialCircle.visibility`(PRIVATE|SHARED)、`ActivityGuest.pushStatus`(PENDING/SENT/FAILED/SKIPPED)。
- **人员选取是扩展不是新建**：`apps/web/src/user/PersonPickerDialog.tsx`(349行) /
  `apps/admin/src/pages/user/UserPersonPickerDialog.tsx`(480行) 已存在，
  本次扩为 CIRCLE_JOINED / CIRCLE_OWNED / GUEST_LIST 多源，跨源按 userId 去重。
- **UI 一致性基线**：`grid md:grid-cols-[240px_1fr]` 禁居中容器；页面头 `<h2 className="mb-4 text-lg font-semibold text-gray-800">`；
  表格 `w-full border-collapse text-sm` + `bg-gray-50` 表头；反馈条 red-50/amber-50/green-50；
  主按钮 `bg-[#0089e6]`；运营端原生实现禁 iframe。
