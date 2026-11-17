# 项目长期记忆 — 庆柬云 / TAKLIP Cloud
> 铁律真源；细节见 `.workbuddy/memory/YYYY-MM-DD.md` 与 `docs/*`。只留跨轮仍生效规则。

## 1. 架构 / 构建 / 迁移
- `github.com/izqilar/Taklip(main)`：server(:3000 NestJS+Prisma+PG)/admin(:5174 Refine+antd)/web(:5173 React18+Vite+Konva9+i18n 6语含RTL)；共享 `@h5design/{core,editor,render,ui,qualification,qualification-ui,flow-core,flow-ui,long-text}`，UI 一律内联 style；qualification 纯 TS 禁 type:module。
- 🔴 `import`→src(Vite即时)/`require`→dist(Node须重建)；改 server/packages 源码必 `rm -rf dist tsconfig.tsbuildinfo tsconfig.build.tsbuildinfo && nest build`（只删 dist 报 `Cannot find module './types'`）；新进程晚于 build。
- 角色 USER/SP/AGENT/ADMIN；权限真源 DataScopeInterceptor(ALL/REGION/SELF)；金额以分存；菜单 100% 前端硬编码（admin `config/resources.tsx`、web `USER_CENTER_NAV`），无后端 Menu 模型。
- DB `postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform`；ADMIN 13800000002 / SP 13800000001 / 视察 13900009988 / 验收 13911110001 / USER 13900001001~003 / AGENT 13900003004；密码 dev123456 或 Test123456。
- :3000 `node dist/main`；看门狗 scripts/server-watchdog.js 5s 探活；🔴 后台 server 随发起 shell 结束即死→长跑 E2E 前探活；重建后杀 :3000 由看门狗拉新进程，自起 EADDRINUSE 正常。
- 🔴 依赖部分安装损坏（bcrypt 缺 package.json/index.js/lib）：`pnpm install --filter X` 不重装，须 `rm -rf node_modules/.pnpm/<pkg>@<ver> apps/server/node_modules/<pkg>` + `pnpm install --filter X --force`。
- 迁移禁 `migrate dev`：手写 SQL→`db execute --file`→`migrate resolve --applied`→`generate`；schema 只认 `///`；EPERM=server 占 DLL；根跑 prisma 脚本前置 DATABASE_URL。🔴 改 schema 前杀看门狗+全部 `node dist/main.js`；恢复 `SKIP_BUILD=1 bash scripts/keep-server.sh start`。
- 🔴 NestJS DI：依赖 service 须在自己 Module imports；Prisma 显式 @map(snake_case)；类型导入 `../../prisma/prisma-client`；POST 默认 201。

## 2. 通用坑
- i18n：admin `common.json` LF（6语扁平点号键已下沉嵌套，新键一律嵌套）；web `locales/*.json` CRLF→按行插改勿整文件 Write；新文案 `t(key,{defaultValue})`；admin fallbackLng=zh-CN、web=en；web/zh-CN/common.json 有两个 `"account": {`。
- CORS 仅 localhost:5173/5174；admin `API_URL` 已含 /api→页面路径禁再写 `/api/`；web+admin build 勿并行。
- 🔴 antd 两字按钮自动插空格→Playwright 用 `/测\s*试/` 正则；运营端用户视角默认只读→点 `AccountPill .ap-mode` 切超管；检索手机号 13900009988（≠展示姓名，断言用 `EXPECT_NAME`）。
- git 推送 `GIT_TERMINAL_PROMPT=0 git -c http.proxy=http://127.0.0.1:7890 -c credential.helper= push`；UI 脚本勿并行；多会话「修改不提交、跨轮累积」。
- E2E：try/finally+SIGINT/SIGTERM+清理幂等；🔴 `process.exit()` 不执行 finally；每相位 `createBrowserContext()`（localhost cookie 不按端口隔离）；一律真实 `POST /api/auth/login` 禁 JWT 注入，token 键 `h5_admin_token/h5_admin_user`；改测试用户 DB 字段须 finally 还原；底部控件先 `scrollIntoView({block:'center'})`；Modal 截图前 sleep(400)。
- 🔴 清理 WorkImageRef.assetId 对 Asset 是 Restrict→先删 ref 再删 asset；Vite 缓存异常删 `apps/web/node_modules/.vite/deps`；注册限流 5 次/分钟/IP；编号优先 cuid。

## 3. 资格申请 / 主体资质
- server `src/qualification/`：pipeline(transition 唯一入口)/settle(S1–S5)/timeout；禁直连 `update({status})`；幂等三层 L1 单一活跃/L2 P2002/L3 upsert+合同号重试。🔴 ensureCode(app,tx) 传 tx；transition 零命中 409；清理 Message 先删 MessageRead。
- 真源 region.ts/join-actions.ts/role.ts/apply-content.ts；label 取 `split('（')[0]`；「申请内容」唯一出口 `qualification-ui/ApplyContentPanel.tsx`。🔴 撤回幂等键随重提轮次自增 `JOIN_WITHDRAW:${id}:c${n}`/`WITHDRAW:${id}:c${cycle}`；后置校验 `status!=='WITHDRAWN'` 抛 409。
- 🔴 主体资质材料↔身份认证资料单一数据源（同一 User 表两视图，禁新表/副本）：9 字段 realName/gender/nation/idCard/idCardAddress/idCardExpire/idCardLongTerm/idCardFront/idCardBack；真源 `packages/qualification/src/identity-material.ts`；`buildIdentitySync()` 取 identity>legacy>User 现值+验真；材料列仅审计快照；材料变更撤销 identityMaterialVerified。
  - 🔴 Web 回填唯一真源 `GET /api/user/dashboard` profile：禁读 useAuthStore.user/localStorage user_info；touchedRef 保护手填/清空；新建带 `state:{fresh:true}`。
  - `PATCH /api/auth/me`(whitelist:false) 忽略未声明字段→DTO+service+client+authStore 同步声明；证件图四落点统一 `qualification-ui/CertPhotoBox.tsx`。🔴 `showMaterialPanel=!isJoin||layer==='PROVIDER'||layer==='AGENT'`；JOIN 提交契约不变。
- 🔴 运营端「资格申请」以 Web 为唯一基准：`/user/apply`=PageHead(不传 chip)+新建业务申请+我的身份+我的申请；两端独立 `/user/apply-form`；三板块=业务申请表单/主体资质材料/申请说明；提交后 `navigate(...,{replace:true,state:{toast}})`→`[data-testid="apply-notice"]`。
- 🔴 四落点：`/user/apply`、`/sp/qualification-apply`、`/user/apply-form`(编辑重提唯一入口 `?edit=&kind=&from=sp&userId=`)、`/sp/apply-form`(新建)。ADMIN 视察 objectScope 只在内存，跨路由必带 userId；`returnTo=from==='sp'?'/sp/qualification-apply':'/user/apply'`。JOIN→目标代理商，SETTLE→代理辖区(`regionDepth<3` 拦截)。🔴 运营端账号无法登录 web，禁「请在 web 端操作」占位；resubmit @Roles 含 ADMIN/SP。
- 🔴 身份认证资料=共享标准模块（五视角唯一真源）：`identity-cert-rules.ts`+`useIdentityCertLinkage.ts`(320ms 两阶段)+`IdentityMaterialPanel.tsx`+`IdentityCertNotice.tsx`；宿主只做 `renderField(spec)`；顺序只改 `IDENTITY_CERT_FIELD_ORDER`（身份证号在出生日期前）；周岁按今年生日是否已过取整；<16→5年/16–25→10年/26–45→20年/≥46 清空日期+长期有效。🔴 材料校验撤销豁免 `policy/cert-validity-guard.ts`：证件号·影像变化⇒撤销；有效期=按证件号推导值⇒不撤销；手工改成别的日期⇒撤销。

## 4. 流转中心
- flow-domain-sync 双写同事务+reconcile()+resyncDomain()；flow-scope.ts 资源级作用域+404 不可见；mirrorOnly 单向投影零回写；E2E 清理必删镜像单。
- 🔴 分页参数 `size` 不是 `take`；标题唯一出口 `titleLabel()`；提现文案唯一出口 `withdrawal-notice.ts`；TEAM_JOIN 镜像单 owner=COUNTERPART、标题 JA-*。
- 🔴 handled 谓词（flow-scope.ts `viewPredicate`）唯一真源：ADMIN/AGENT=「handlerId=我」∪「辖内/全域 未分配+非终态」；USER/SP=「handlerId=我」∪「COUNTERPART+handlerId=null+PENDING 镜像单」。详情跳转带 `from/ticket/code/bizId` 按席位分流。
- 🔴 双编号体系：`FL-YYMMDD-BASE32(6)`(`flow/flow-code.ts`，FlowTicket.code 唯一键，P2002 重试 5 次) 与 `JA-YYYYMMDD-<业务单id末4位大写>`(`qualification/join-app-code.ts::joinAppCode`，派生展示号、DB 无 code 列、不参与幂等) 分属流程工单/业务申请两域，1:1 单向镜像永不相等。mirror 写 `titleParams.code`+`titleKey=flow.mirror.title.teamJoin`；前端唯一出口 `flow-ui/labels.ts::titleLabel()` 二段式，缺键回落 title。
- 🔴 视察身份覆写≠权限降级：`InspectSubjectGuard` 类级注册 `/api/provider/*`，ADMIN+只读GET+合法 subject 改写 `req.user.role` 为被视察对象，**必保留 `originalRole:u.role`**；`OrgAccessGuard` 见 `originalRole==='ADMIN'||role==='ADMIN'` 放行所有层。深链 `?org=<COUNTERPART.userId>`→`teamManage.tsx::flowSubjectOf()` 覆盖 subject；`withSubject` 遇 URL 含 `subject=` 短路。验收 `_verify_admin_agent_ticket_perm.mjs` 37/37。

## 5. 登录 / 会员状态机 / 账户详情
- 登录显式 type(phone|email|userId|username)；请求 account、响应 accessToken；401 ACCOUNT_OR_PASSWORD_INVALID/ACCOUNT_DISABLED 是业务失败，🔴 不进「401→刷新→重试」；恢复 POST api/admin/zombie-users/:id/activate。
- 真源 `policy/member-state.constants.ts`：MEMBER_STATE+FEATURE_CATALOG；写入只走 MemberStateService(CAS)；APP_GUARD FeaturePolicyGuard 按 method+path 首个命中，highRisk 排前；新增路由复跑 `_policy_catalog_check.py`。
- 注册三角色一律 PRE_ACTIVE+guide=/user/account；转正必填共同5项+SP/AGENT 追加 realName/contactAddress；身份材料非前置；OCR 仅证件校验，默认 DevOcrProvider(simulated=true)；🔴 生产缺 AK/SK 且未配真实 provider⇒启动抛错。
- web 唯一落点 /user/account；PolicyDeniedNotice 全站唯一 403 出口；admin dataProvider.parse 派发 `app:policy-denied`。🔴 字段真源 `apps/web/src/user/profileFields.tsx`（性别 M/F/U、删除须显式写空串）。
- 🔴 运营端四角色账户详情唯一实现 `ProfilePage.tsx CommonSections`；空值→待完善；SectionProps 新增字段须同步 RoleSections 解构+p 对象+各 Sections `{...p}`；`canEdit=isOwnView||isSuperAdmin`；PATCH /api/admin/users/:id/profile reason 必填，目标 ADMIN 403；头像裁切 canvas 256×256 PNG 确认即落库。
- AgentWallet/AgentWalletLog/TemplateOrder.agentId|agentIncome；Withdrawal 泛化 ownerType+agentId；🔴 FEATURE_AGENT_SPLIT/FEATURE_AGENT_WITHDRAW 默认关。

## 6. 编辑器渲染 / 填充 / 对齐
- 预览+导出同一渲染器 `packages/render/src/SchemaRenderer.tsx`（Puppeteer 截同一页）。
- 🔴 「无填充」唯一真值 `el.fill==='transparent'`；三端同源 `core/src/fill.ts` 顶部短路；从 transparent 切 gradient/pattern/blend 须播种基底色。
- 🔴 文本两端对齐：Konva justifySceneFunc；DOM 拉伸行 `whiteSpace:'pre-wrap'` 且仅非末行；阿语/维语插 kashida(U+0640)→`whiteSpace:'pre'`+起边对齐。

## 7. AI 接入 / 长文本（@h5design/long-text）
- 「AI接入」页 `apps/admin/src/pages/ai-providers.tsx`；后端 `apps/server/src/ai/`。`/api/ai/*` 仅需登录，`/api/admin/ai-*` 全 @Roles('ADMIN')。
- 🔴 思考型模型：content 可空、输出在 `reasoning_content|reasoning|thinking`；`finish_reason=length` 即预算被思考吃尽；连接测试预算≥256、HTTP 200+结构合法即通；润色正文为空报 `AI_UPSTREAM_THINKING_ONLY`，禁把 reasoning 当结果；fetch 超时 60s。
- 🔴 AutoComplete 不把手打未选中文本写回 Form→onSearch+onSelect 双通道 setFieldValue；有值点开被过滤成 1 项→`input===当前值` 视为未搜索展示全量。
- 「获取模型」`FetchModelsDto`：POST /admin/ai-providers/models + GET /:id/models，解析 data[].id/models[].name，ollama 回退 /api/tags。图标真源 `AiPolishButton.tsx`：idle=pencil-sparkles、polished=undo-2（lucide 线性），loading=SMIL。
- 🔴 撤回态唯一真源 `useAiPolish.ts`：`markManualEdit()` 由宿主用户侧 onChange 调用（web LongTextInput/admin LongTextArea 各 1 处），人工输入立即 polished|error→idle；AI onApply 绝不触发；editSeqRef 作废在途；awaitingEchoRef+appliedRef 兜底程序化改写。
- 🔴 无条件接入：web 11 个 LongTextInput+admin 32 个 LongTextArea 覆盖四视角；全端禁 `aiEnabled={false}`/原生 textarea/Input.TextArea（LongTextArea.tsx 封装例外）；只读框按钮 disabled；域外排除 packages/editor 与 packages/render 内 textarea。
  - 🔴 `LongTextInput` 契约坑：`<textarea {...textareaProps} placeholder={placeholder}>`——顶层 `placeholder` 在展开之后**覆盖** textareaProps.placeholder；`data-testid` 走 textareaProps（需 `as TextareaHTMLAttributes` 断言），placeholder 必走顶层 prop。
  - 🔴 个人简介真源：web `user/Account.tsx` 编辑态 LongTextInput（`data-testid=account-bio`、500字）、admin `account/ProfilePage.tsx::EditableField` 的 `fieldKey==='bio'` 分支 LongTextArea；查看态/提交链路不变。资质说明（SP 资质管理/AGENT 主体资质）预置 500 字，非 15-50。验收 `_verify_long_text_ui_gaps_20261117.mjs` 15/15。
- 🔴 **启用开关语义（复用 isDefault，不新增字段）**：`getConfig().globalEnabled=存在 isDefault=true 记录`（🔴 非 provider 总数），全关⇒false；有启用项⇒true+defaultVendor。互斥由后端 `updateProvider` 事务保证（isDefault=true 时 `updateMany(NOT id)` 置 false），允许全关；用户确认**保留互斥**（AskUserQuestion）。列表末端 `<Switch checked=isDefault data-testid=provider-enable-${id}>`→`handleToggleEnable`(PATCH→broadcast+loadAll[含 ctx.refresh]→润色按钮显隐)。🔴 **不置顶**：`listProviders()` 仅按 createdAt asc 排序，启用不改变位置；提示文案 enableOn 仅「已启用该接入」（禁「其余接入已自动停用」）。
  - 🔴 **跨页面按钮同步**：`AiPolishProvider` 的 globalEnabled 是 mount 快照，其它已打开页面不感知变更 → 新增 `packages/long-text/src/ai-config-sync.ts`（`broadcastAiConfigChange()` 写 localStorage 戳 `h5_ai_config_version`），Provider 监听 `storage`/`visibilitychange`/`focus` 自动 reload；admin 三个变更 handler(增/删/启停)成功后调广播。同源隔离(web/admin 各自独立)。🔴 storage 事件只在同一 browser context 的多 tab 间传播，E2E 跨页面测试必须用同 context 两 page。
  - 🔴 E2E 建 isDefault=true provider 顶掉用户 Ollama；`_verify_long_text_ui_gaps_20261117.mjs`/`_verify_long_text_adopt_revert_e2e.mjs`/`_verify_ai_enable_switch_e2e.mjs`/`_verify_ai_polish_e2e.mjs` 已内建 cleanup 恢复基线默认项（含 polish，防连锁全关），仅 `_verify_ai_ollama_e2e.mjs` 仍须人工复核；跑完查 `GET /api/ai/config` 确认 globalEnabled=true。验收 `_verify_ai_enable_switch_e2e.mjs` 13/13、`_verify_ai_enable_sync_20261117.mjs` 7/7。
- 🔴 润色输出纯净契约：回填=改写后正文本身，禁标题/解释/前后缀/格式标记，不新增删减推断原文。两层防线：① `ai.service.ts buildSystemPrompt` 末尾【输出规则｜最高优先级】6 条（在 persona/constraints 之后，保留 E2E 断言子串）；② `ai/polish-output.util.ts cleanPolishedText()` 回填前确定性剥离（整行判定+原行输出）。净化空抛 `AI_UPSTREAM_EMPTY_AFTER_CLEAN`；user message 仍为原文（不加定界符）。文档 `docs/…开发规范.md` §4.4。
- 验收脚本 `_verify_ai_polish_e2e.mjs`(46)/`_verify_long_text_static.mjs`/`_verify_polish_output_clean.mjs`(47 例读 dist，须先 nest build)/`_verify_long_text_adopt_revert_e2e.mjs`(59)。

## 8. 用户画像字典（P0 已上线，板块后置）
- 真源 `ProfileTag`+`ProfileTagVersion`：code 稳定不可变、改名=新建+停用+映射、无原地改名/DELETE；口径变更 update 同事务 version+1+快照（客户端 version 忽略）；启停 setStatus 不升版；6语 labels 必填、L2 definition 必含「｜」三要素；停用不删除。
- 端点 `api/console/profile-tags*`：写全 @Roles('ADMIN')；GET /active 任意登录只读仅返 ACTIVE；前端 `pages/profileTagDict.tsx`+`/admin/profile-tags`+白名单；种子脚本 `_seed_profile_tag_dict.mjs`。验收 `_verify_profile_tag_dict_{static,e2e,ui}.mjs`。

## 9. 验证 / 其他
- 脚本在 `scripts/`；通过数与两端 `tsc --noEmit` 记当日 `.workbuddy/memory/YYYY-MM-DD.md`；已知差异：web USER「贡献等级」admin 未接。
- 其他活跃模块：CircleShare、SP 批量生成、invitation-mapping、图库分享、动画/背景音乐导出混音、菜单 IA、高考志愿/CRMEB/个人网页/小程序改造。
