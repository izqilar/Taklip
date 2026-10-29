# 项目长期记忆 — 庆柬云 / TAKLIP Cloud

## 架构 / 环境 / 迁移（铁律）
- 仓库 github.com/izqilar/Taklip(main)。apps/server(:3000 NestJS+Prisma+PG+Redis)/admin(:5174 Refine+antd)/web(:5173 React18+Vite+Konva9+GSAP+i18n 6语言含RTL)；包 @h5design/{core,editor,render,ui,qualification,qualification-ui}（改后必重建 dist）。
- 角色 USER/SERVICE_PROVIDER/AGENT/ADMIN；权限真相源 DataScopeInterceptor(ALL/REGION/SELF)；金额以分存；未实现统一「该功能即将上线」。
- DB `postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform`；ADMIN 13800000002 / SP 13800000001(dev123456)、USER 13900001001~003(Test123456)。
- :3000 跑 `node dist/main`，watchdog 每5s探活。改 server → build:compiled → `taskkill //PID //F` 停 :3000（Git Bash kill 对 node.exe 无效）；改 core → 重建 dist。
- 迁移铁律：`migrate dev` 禁用 → 手写 migration.sql → `db execute --file` → `migrate resolve --applied` → `generate`；generate 遇 EPERM 先停 watchdog+node。
- Prisma schema 只认 `///` 块注释，禁 `/** */`。

## 通用坑（铁律）
- i18n locales/**/*.json 是 CRLF：整文件 Write 转 LF 致 diff 暴涨 → 按字节插入/替换。
- 服务端 CORS 只放行 localhost:5173/5174：浏览器验证 admin 必须 `http://localhost:5174`。
- web+admin build 不可并行；admin/index.html 含内联 style → 大写盘符 `cd /D/MyWorkBuddy/...` 跑 build。
- 仓库根跑依赖 prisma-client 的 E2E 须前置 `DATABASE_URL=postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform`。
- effectiveUser 铁律：ADMIN+subject 只改 id 不够——下游 role 校验会误拒；必须 effectiveUserAsRole(user,subject)。
- 运营端表单：tailwind 关 preflight → 原生 input/textarea 必须显式 boxSizing:'border-box'；栅格 repeat(2,minmax(0,1fr))。
- antd 5.29：`destroyOnClose` 弃用 → 一律 `destroyOnHidden`。
- 共享包禁依赖宿主 Tailwind：content 只扫各自 src ⇒ 共享包 UI 一律内联 style（判定：getComputedStyle backgroundColor 得 rgb(240,240,240) 即未生成）。
- git 推送 `GIT_TERMINAL_PROMPT=0 git -c http.proxy=http://127.0.0.1:7890 -c credential.helper= push`；多会话「修改不提交、跨轮累积」；UI 验证脚本勿并行跑（共享夹具互扰）。
- E2E 防泄漏三件套：try/finally + SIGINT/SIGTERM handler + 清理幂等。🔴 `process.exit()` 不执行 finally——exit 必须移出 try/finally。

## 角色升级管线 SETTLE（真值 docs/角色升级管线-链路梳理与优化实现方案.md）
- 共享内核 `packages/qualification`（纯 TS，禁 `"type":"module"`，exports require→dist/import→src）；前端可视化 `packages/qualification-ui`（type:module，内联样式）。
- 服务端 `apps/server/src/qualification/`：config(21项env)/pipeline(状态流转唯一入口 transition)/settle(S1–S5事务+补偿+幂等重试)/timeout(分页扫描+日期桶幂等)/agent-resolution.cache(TTL 60s+主动失效)。
- 控制器禁止直连 `update({status})`，一律 `pipeline.transition()`；幂等三层 L1 单一活跃申请/L2 transition 幂等键 P2002/L3 落地 upsert+合同号撞号重试3次。
- 落地回滚：S1–S5 打包 `$transaction`；失败 settleStatus=FAILED+告警，ADMIN 幂等重放；默认 COMPENSATE（不推翻人工裁定）。
- E2E `_qualification_pipeline_e2e.mjs` 98/98；`_qualification_backfill.mjs` 幂等。
- 🔴 铁律：ensureCode(app, tx) 事务内必须传 tx；transition 零命中抛 409；outcome.duplicated 不计入 escalated；E2E 主链路后申请人变 SP，后续场景须换第二个无在途 USER；清理 Message 前先删 MessageRead。
- 🔴 **共享包 dist 重建铁律**：服务端是 CJS，`require('@h5design/qualification')` 走包的 `dist/index.js`（不是 src）；改 `packages/qualification/src` 后必须 `npm run build` 重建包 dist，否则运行期报 `xxx is not a function`。前端（Vite ESM）走 `import→src` 无需重建。
- 通知补发：admin `POST qualifications/:id/resend-notice` + `resendResultNotice`（按状态推导动作码）复用共享 `composeResultNotice`（统一回执文案，消除 user-console 私有 map）。
- 归属解析缓存：`agent-resolution.cache.ts` 模块级 TTL 60s（config 可配）+ 写侧 `invalidateAgentResolution()`（admin.assignRole / agent.createAgent / updateAgentRegion）。

## 代理商钱包（庆柬云「我的钱包」P0–P3 全量收尾，2026-10-27）
- 数据层：`AgentWallet`/`AgentWalletLog`/`TemplateOrder.agentId`/`agentIncome`；`Withdrawal` 已泛化 `ownerType`(PROVIDER|AGENT)+`agentId`，`providerId` 可空，`walletId` 为**纯字符串引用**（已移除 →ProviderWallet 的 FK，因代理商提现指向 AgentWallet）。`ProviderWallet.withdrawals` 反向关系已移除。
- 分账：`template.service.purchase()` 三段分账读 `PlatformFeeConfig`，`FEATURE_AGENT_SPLIT` 默认关；`agentRate` 默认 0 → 与旧硬编码 10% 逐分一致（回归 `scripts/_split_regression.mjs`）。
- 提现：`api/agent/wallet-own/withdraw` 在 `FEATURE_AGENT_WITHDRAW=1/true` 时写 `Withdrawal`(ownerType=AGENT, reviewStage=AGENT_PASSED 单级进总台终审 U4)；默认关时仅冻结+流水。`wallet.service` approve/reject 按 ownerType 分支（AGENT→AgentWallet 回转，PROVIDER→原逻辑）。
- 结算单：`GET api/agent/wallet-own/settlements` 按 `PlatformFeeConfig.settlePeriod`(MONTH/HALF_MONTH/WEEK) 聚合 AgentWalletLog SETTLE_IN（只读）。
- 🔴 两个 FEATURE 开关（`FEATURE_AGENT_SPLIT` / `FEATURE_AGENT_WITHDRAW`）**默认关**，P3 业务参数仍待财务签字；运行期行为等价于 P2。
- 🔴 迁移铁律重申：本仓库 `Withdrawal` 表列名 camelCase（`providerId`/`walletId`），仅部分列有 `@map`；FK 名形如 `Withdrawal_walletId_fkey`。

## 其他活跃模块（细节见 .workbuddy/memory/YYYY-MM-DD.md 与各 docs/*备忘.md）
- 社交圈链路/共享 CircleShare/成员隐藏、SP 批量生成 ①②③、字段配对弹窗 invitation-mapping、H5 编辑器填充/动画/背景音乐、高考志愿/CRMEB/个人网页/微信小程序改造。
