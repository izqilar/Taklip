# 项目长期记忆 — 庆柬云 / TAKLIP Cloud
> 铁律 / 唯一真源。细节与验证结果见 `.workbuddy/memory/YYYY-MM-DD.md`、`docs/*`。

## 1. 架构 / 构建 / 迁移
- 仓库 `github.com/izqilar/Taklip(main)`：`apps/server`(:3000 NestJS+Prisma+PG+Redis, CJS)、`admin`(:5174 Refine+antd)、`web`(:5173 React18+Vite+Konva9+GSAP+i18n 6语含RTL)；包 `@h5design/{core,editor,render,ui,qualification,qualification-ui,flow-core,flow-ui}`。
- 🔴 包双入口：`import`→`src/index.ts`（Vite 用 src，改即生效）、`require`→`dist/index.js`（Node 用 dist，须重建）。
- 角色 USER/SERVICE_PROVIDER/AGENT/ADMIN；权限真源 `DataScopeInterceptor(ALL/REGION/SELF)`；金额以分存；未实现统一「该功能即将上线」。
- DB `postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform`；ADMIN `13800000002` / SP `13800000001` / Matao USER `13900009988`（`dev123456`）/ USER `13900001001~003`（`Test123456`）。
- :3000 跑 `node dist/main`，看门狗 `scripts/keep-server.sh` 5s 探活；改 server 先 `build:compiled` 再 kill node；`SKIP_BUILD=1` 须显式 `NODE_BIN`。
- 🔴 `tsconfig.base.json` + `apps/server/tsconfig.json` 都 `incremental:true` → tsc 只重编叶子、留陈旧 dist；改 server 或 `packages/*/src` 后必须 `rm -rf dist tsconfig.tsbuildinfo && pnpm build`。
- 🔴 验证看响应体新字段（非仅 `/health` 200），新进程启动须晚于 build。
- 迁移：`migrate dev` 禁用 → 手写 `migration.sql` → `db execute --file` → `migrate resolve --applied` → `generate`；schema 只认 `///` 注释；查 `information_schema` + `prisma migrate diff`；`generate` 撞 EPERM = server 占 DLL。
- 🔴 NestJS DI：依赖 service 须在**自己 Module 的 imports**；Prisma 字段显式 `@map("snake_case")`；类型导入 `../../prisma/prisma-client`。

## 2. 通用坑
- i18n `locales/*.json` 是 CRLF → 按行插改，勿整文件 Write；同步脚本 `_i18n_flow_sync.py` / `_i18n_flow_keys.mjs`；新文案 `t(key,{defaultValue})`。
- 🔴 `en/common.json` 缩进塌陷 → 建子块用唯一锚点行+偏移+JSON 路径断言；web `fallbackLng:'en'`，裸键名先查 en。
- CORS 只放行 `localhost:5173/5174`；admin `API_URL` 已含 `/api`；web+admin build 不可并行；根跑 prisma 脚本前置 `DATABASE_URL`；共享包 UI 一律内联 style。
- git 推送 `GIT_TERMINAL_PROMPT=0 git -c http.proxy=http://127.0.0.1:7890 -c credential.helper= push`；UI 脚本勿并行。
- E2E 防泄漏：try/finally + SIGINT/SIGTERM + 清理幂等；🔴 `process.exit()` 不执行 finally；`createRequire(apps/server/package.json)` 仅解析 puppeteer-core；localhost cookie 不按端口隔离 → 每相位 `createBrowserContext()`。
- 🔴 Vite dev 报 `SAFE_DELETE_BULK_CONFIRM_REQUIRED` → `rm -rf apps/web/node_modules/.vite/deps` 重启；注册限流 5 次/分钟/IP（429 属误判）。
- 🔴 `startup.ps1` 唯一外部命令出口 = `Invoke-External`（raw .NET Process 启 `cmd /d /s /c`），禁 `& exe` / `Invoke-Expression`（详见 `2026-11-06.md`）。
- 🔴 运营端用户视角默认只读（`layerContext.userReadonly=true`）→ 截图/代操作须点 `AccountPill .ap-mode` 切超级管理员。
- 🔴 E2E 清理：`WorkImageRef.assetId` 对 `Asset` 是 Restrict → 先删 workImageRef 再删 asset；antd Modal 截图前 `sleep(400)`。
- 🔴 截图脚本禁 JWT + `/api/auth/me` 注入（假阳性），一律真实 `POST /api/auth/login` 的 `accessToken`+`user`；web localStorage：`access_token`/`refresh_token`/`user_info`。

## 3. 资格申请 / 角色升级
- 内核 `packages/qualification`（纯 TS，禁 `type:module`）；服务端 `src/qualification/`：pipeline(transition 唯一入口)/settle(S1–S5)/timeout；控制器禁直连 `update({status})`；幂等三层 L1 单一活跃 / L2 P2002 / L3 upsert+合同号重试。
- 🔴 `ensureCode(app, tx)` 传 tx；transition 零命中抛 409；清理 Message 前先删 MessageRead。
- 两端一致基准 web `user/Apply.tsx`；真源 `region.ts` / `join-actions.ts`(`joinStatusMeta`) / `role.ts`(`roleLabelMeta`)；检索 label 取 `split('（')[0]`；dashboard profile 须带 role。
- 🔴 「申请内容」板块在「我的申请」展开区「状态」上方，流转记录仅动作/操作人/时间/意见；真源 `packages/qualification/src/apply-content.ts` `buildApplyContentFields()`，渲染唯一出口 `packages/qualification-ui/src/ApplyContentPanel.tsx`，落点 web `Apply.tsx` / admin `applyDetail.tsx` `RowDetail`。
- 🔴 撤回幂等键须随重提轮次自增（第①步幂等短路会跳过条件更新）：JOIN `JOIN_WITHDRAW:${id}:c${countTransitions(id,'JOIN_RESUBMIT')}`、SETTLE `WITHDRAW:${id}:c${cycle}`；端点再加后置校验 `status!=='WITHDRAWN'` 抛 409。铁律：多轮终止动作幂等键禁固定值。
- 🔴 **主体资质材料 ↔ 身份认证资料 = 单一数据源**（同一 `User` 表两视图，禁新表/副本）：
  - `User` 9 字段 `realName/gender/nation/idCard/idCardAddress/idCardExpire/idCardLongTerm/idCardFront/idCardBack`；迁移 `20261112000000_identity_cert_validity` 只 `ADD COLUMN IF NOT EXISTS`。
  - 字段真源 `packages/qualification/src/identity-material.ts`（`NATIONS_56`/`matchNation`/`mergeIdentityMaterial`），web `profileFields.tsx` 从此再导出，勿重复定义。
  - 前端提交只带 `identity`+`attachments`；`user-console.controller.ts` `buildIdentitySync()` 取 identity>legacy>User 现值，`isValidIdCard` 验真（非法 400），材料变更撤销 `identityMaterialVerified`。🔴 身份写入前置到「在途单去重短路」之前，`createQualification()`/`resubmitQualificationInPlace()` 两处都写 `User`；申请单材料列仅审计快照，`assemble()` 的 `identityView` 恒从 `User` 投影。
  - 🔴 登录响应须带全 9 字段（`auth.service.ts` `validateUser()` select 齐 9，`generateTokens` 返回 `user:{...validateUser(),staff}`）；双端回填用 `mergeIdentityMaterial(prev,incoming)` 逐字段补空，不覆盖用户输入；boolean 仅 incoming=true 且当前 false 时补 true。
  - 🔴 `PATCH /api/auth/me`（`whitelist:false`）静默忽略未声明字段：`UpdateProfileDto` + `auth.service.updateProfile` + `client.ts` + `authStore` 同步声明；`idCardExpire/idCardLongTerm` 三条写入入口 = `CompleteProfileDto`/`user-member.controller.ts`、`UpdateProfileDto`/`auth.service.ts`、`AdminUpdateUserProfileDto`/`admin.service.ts`，三处 `materialChanged` 均纳入两字段；boolean 用独立 `longTerm` state，变化才提交。
  - 🔴 证件图四落点统一 `packages/qualification-ui/src/CertPhotoBox.tsx`（16/10、空态虚线、hover 预览/替换/删除、`readOnly` 仅预览）：web `ApplyForm.tsx` / web `Account.tsx`（`profileFields.tsx` `CertPhotoArea` 委托）/ admin `UserApply.tsx` / admin `ProfilePage.tsx`；按钮 testid 固定 `cert-actions-${side}` / `cert-{preview,replace,remove}-${side}`。
  - 「有效期至 | 长期有效」为第 5 行、在「身份证号 | 住址」行下方（两列+中竖线），勾长期后日期 disabled；表单 UI 同构 web `ApplyForm.tsx` / admin `UserApply.tsx`（testid `panel-identity-material`），板块条件恒 `{!isJoin && (...)}`；antd `Select` 须 `width:100%`；上传 `/api/assets/upload`。

## 4. 流转中心
- `flow-domain-sync` 双写同事务 + `reconcile()` + `resyncDomain()`；`flow-scope.ts` 资源级作用域+404 不可见；mirrorOnly 单向投影、零回写、禁人工 transition。
- 菜单 100% 前端硬编码（admin `config/resources.tsx`、web `USER_CENTER_NAV`），无后端 Menu 模型；运营端 USER 视角 = 总台监视入口，web 功能须无差异映射。
- 🔴 分页参数是 `size` 不是 `take`；SP/USER 不能落 `view=handled`；默认视图按 `useLayer().view`；标题三件套 `title`+`titleKey`+`titleParams` 唯一出口 `titleLabel()`；提现文案唯一出口 `withdrawal-notice.ts`。
- 🔴 `withSubject()` GET 白名单含 `flow/`；TEAM_JOIN 镜像单 org owner=COUNTERPART、标题 `JA-*`；E2E 清理必须删镜像单。

## 5. 登录鉴权 / 密码找回
- 登录标识显式 `type`(phone|email|userId|username→nickname)；请求 `account`、响应 `accessToken`；防枚举 401 `ACCOUNT_OR_PASSWORD_INVALID`；停用 401 `ACCOUNT_DISABLED`。
- 🔴 401 是业务失败：login/register/forgot/reset 不得进「401→刷新→重试」管线（吞 `body.code`）。
- 🔴 DISABLED（回收站 isZombie / SP 挂起）拒签令牌、不发重置凭证、不允许重置密码；恢复走 `POST api/admin/zombie-users/:id/activate`。
- 无邮件/SMS → forgot 模拟送达回带 `devCode`+`simulated`；`simulated=true` 且无 devCode ⇒ 不存在/已停用。
- 🔴 NestJS `POST` 默认 **201**（验收答 200|201）。

## 6. 钱包 / 宾客名单
- `AgentWallet`/`AgentWalletLog`/`TemplateOrder.agentId|agentIncome`；`Withdrawal` 泛化 ownerType+agentId，walletId 纯字符串无 FK；🔴 `FEATURE_AGENT_SPLIT`/`FEATURE_AGENT_WITHDRAW` 默认关（待财务签字）。
- `sys_simple_guest`（gentleman/gentlewoman，seq 0）为新建名单默认；seed `seed-guest-templates.ts`。

## 7. 注册 / 会员状态机 / 账户详情
- 唯一真源 `src/policy/member-state.constants.ts`：`MEMBER_STATE`(0=PRE_ACTIVE/1=ACTIVE)+`FEATURE_CATALOG`；写入只走 `MemberStateService`（CAS，并发 409 `MEMBER_STATE_CONFLICT`）。
- `@Global PolicyModule` 的 `APP_GUARD FeaturePolicyGuard` 按 method+path 匹配；顺序 ①预备会员拦有偿 → ②功能角色 → ③高风险查 `identityMaterialVerified`；🔴 清单首个命中：具体 highRisk 规则须排前；新增路由复跑 `_policy_catalog_check.py`。
- 注册三角色一律 PRE_ACTIVE + `guide=/user/account`；转正必填 = 共同 5 项 + SP/AGENT 追加 realName/contactAddress；身份材料不是转正前置；迁移 `20261106001000_member_state_and_identity_material` 把存量升 ACTIVE。
- OCR 仅「证件材料合法性/一致性校验」非实名认证；默认 `DevOcrProvider`(simulated=true)，`IDENTITY_OCR_PROVIDER=aliyun`+AK/SK 才用 `AliyunOcrProvider`；三态 VERIFIED/QUALITY_RETRY/BLOCKED。🔴 生产缺 AK/SK 或 `NODE_ENV=production` 未配真实 provider ⇒ 启动抛错；AK/SK 只在已忽略的 `apps/server/.env`；证件材料写入三处只要值变化即撤销 `identityMaterialVerified`。
- web 唯一落点 `/user/account`；Hero「编辑」承接转正 `POST /api/user/profile/complete`；`PolicyDeniedNotice` 全站唯一 403 出口；admin `dataProvider.parse` 派发 `app:policy-denied` → `MemberPolicyNotice`；引导经 `issueBridgeTicket` 到 `/user/account?ticket=…#identity-material`。
- 🔴 `/api/user/dashboard` profile 缺字段会被空串覆盖 DB → `resolveTarget` select + profile 映射须覆盖全部身份字段。
- 🔴 字段真源 `apps/web/src/user/profileFields.tsx`：性别 DB `M/F/U`（`useGenderLabel`）；所在地 `RegionCascadeSelect`（三级、portal body、changeOnSelect+完整路径回填）；民族 `NationCombobox`（56+`matchNation`）；出生日期 `BirthDatePicker`；证件 `CertPhotoArea`→`CertPhotoBox`；证件删除须保存时显式写空串。
- 🔴 根级 `common:member.*` 85 键（12 locale，保 CRLF、锚点首行 `{`）；`_i18n_member_sync.py`/`_i18n_account_sync.py` 按行同步；web/zh-CN/common.json 有两个 `"account": {`（先定位 `userCenter`）；新增键插块首自带逗号。
- 🔴 运营端四角色账户详情对齐 web：唯一实现 `ProfilePage.tsx` `CommonSections`（四视角薄封装）；空值→`待完善`；`SectionProps` 新增字段须同步 `RoleSections` 解构 + `p` 对象 + 各 `XxxSections` `{...p}`；`canEdit = isOwnView || isSuperAdmin`；`PATCH /api/admin/users/:id/profile` reason 必填，目标 ADMIN 一律 403。
- 🔴 头像裁切两端同构（web `AvatarCropperDialog` / admin `AvatarCropperModal`）：Hero→`avatar-file-input`→弹窗→canvas 256×256 PNG→`POST /api/assets/upload`→立即落库；尺寸禁在 `useEffect([open,imageSrc])` 归零，正解 `loaded:{src,w,h}`+`ready`+惰性居中。
- 🔴 账户详情三项改造：① 暂存提示按字段标签分号分隔，`COMMON_REQUIRED_FIELDS`/`ROLE_REQUIRED_FIELDS` 的 `label` 必须纯字段名；②「经营/通讯地址」正常/编辑态均 `Cell full`；③ `RegionCascadeSelect` 路径高亮 `onPath` 优先 `isActive`，点任意层级即提交关闭。

## 8. 编辑器渲染 / 填充 / 对齐
- 三端：编辑器 Konva(`packages/editor`) / 预览+导出 DOM(`packages/render/src/SchemaRenderer.tsx`，服务端 Puppeteer 截同一渲染页)。🔴 预览与导出同一渲染器。
- 🔴 「无填充」唯一真值 = `el.fill === 'transparent'`（solid/gradient/pattern/blend；图片/视频由 `href` 决定、不受抑制）；三端同源 `packages/core/src/fill.ts`（`konvaFillProps`/`domFillStyle`/`svgFill` 顶部短路）；`getFillType` 缺省 solid。
- 🔴 非 solid 标签页补 `data-testid="fill-clear"` 置 `{fill:'transparent',fillType:'solid'}`；`FillPaint.tsx` `ensureFillConfig` 从 transparent 切 gradient/pattern/blend 须播种基底色。
- 🔴 文本两端对齐：编辑器 Konva `justifySceneFunc`(`__justifyMode`)；预览/导出 DOM 拉伸行必须 `whiteSpace:'pre-wrap'`（`pre` 会禁用 `text-align:justify`）；仅非末行/justify-all 拉伸。
- 🔴 阿拉伯文/维吾尔文两端对齐须插 kashida(U+0640)：Chromium RTL justify 只拉词间距 → `SchemaRenderer.tsx` 调 `kashidaForJustify(line.text, el.width-ln.width, renderFontSize, measure)`（与编辑器同一函数+同一 `buildCanvasFont`/`measureTextWidth` 基准）；命中则 `displayText` 扩展文本 + `whiteSpace:'pre'` + 起边对齐、不再用 CSS justify；未命中才回 `pre-wrap`+CSS justify。

## 9. 验证 / 其他
- 验证脚本在 `scripts/`：`_verify_*` / `_shot_*` / `*_check.mjs` / `*_e2e.mjs`；通过数与 `tsc --noEmit` 结果记在 daily log。已知差异：web USER「贡献等级」admin 未接。
- 其他活跃模块：社交圈 CircleShare、SP 批量生成、invitation-mapping、图库分享、动画/背景音乐导出混音、菜单 IA、高考志愿 / CRMEB / 个人网页 / 小程序改造。
