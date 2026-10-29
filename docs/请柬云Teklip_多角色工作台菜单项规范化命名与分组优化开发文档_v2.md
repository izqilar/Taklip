# 请柬云 Teklip 多角色工作台菜单项规范化命名与分组优化开发文档（V2 · 现状对齐版）

- **文档类型：** 菜单信息架构改造开发规范（可开发版）
- **适用系统：** 庆柬云 / TAKLIP Cloud（仓库 `github.com/izqilar/Taklip`，品牌沿革 庆典云→请柬云→庆柬云；英文 TAKLIP Cloud）
- **适用工作台：** Web 端用户工作台 + 运营端四层视角（用户 / 服务商 / 代理商 / 管理总台）
- **版本：** V2.0（2026-10-27，基于代码现状重写）
- **文档状态：** 现状基线已核对完毕；"建议项"需产品确认后方可开发
- **取代关系：** 取代《请柬云Teklip_多角色工作台菜单项规范化命名与分组优化开发文档.md》（下称 V1）；与《请柬云Teklip_多角色工作台菜单树标准化开发文档_v2.md》互补——后者解决"树与标识"，本文解决"命名与分组"
- **核心原则：** **保留现有标识与编码规范，只做新增、补全、统一和纠错**；确需调整必须标注影响范围与兼容方案；不得为命名统一而破坏已验收的三端对齐成果

---

## 1. 结论先行

| 结论 | 说明 |
|---|---|
| ① 落地是 **4 个端 / 5 棵菜单树** | V1 缺"运营端用户视角"这棵独立树（97 项注册资源、92 项渲染菜单、5 个视角/分组根） |
| ② V1 的 ID 大多正确，"改名/移组"大多应撤回 | V1 §6 映射表的 `resource.name` 命中率高；但 §3 目标树中 **19 项改名/移组** 会推翻 2026-09-01/09-09、2026-10-17、2026-10-24 三轮已验收成果 → **全部撤回**，仅在术语表保留 |
| ③ V1 有 **22 项虚构菜单** | 审批中心（代理商 6 项 + 总台 6 项）、交付与售后、结算记录、团队待办、对账管理、审批授权、数据治理、消息模板、发送记录、审批策略、合同模板、签约记录、业务监管、风险处置、风险概览、平台运营指标、组织归属与授权、申请服务、我的申请、我的资质与协议、审批进度、辖区共享资源 |
| ④ V1 §7 字段表不可直接实施 | 落地没有 `menu_code` / `group_code` / `permission_code` 字段；稳定标识是 `resource.name`，分组标识是 `MenuGroupKey` 枚举，权限是 `<域>:<动作>` 串 |
| ⑤ 本文新增 6 类 V1 未覆盖的落地机制 | BadgeKey 角标语义、折叠态持久化键、三层显隐门控、`admin/finance` 死资源、i18n 缺口、web 端分组名硬编码中文 |
| ⑥ V1 的 13 项待确认（C1–C13）**闭合 7 项**，保留 6 项 | 见第 8 章 |

---

## 2. 现状基线（代码真相源，2026-10-27 核对）

### 2.1 真相源清单

| 关注点 | 文件 | 说明 |
|---|---|---|
| 运营端菜单注册（4 层） | `apps/admin/src/config/resources.tsx` | 97 项资源；`name`/`list`/`meta.layer`/`meta.group`/`meta.badgeKey`/`meta.home` |
| 分组键与顺序 | `resources.tsx` 的 `MenuGroupKey` / `GROUP_ORDER` / `GROUP_LABEL` | 22 个分组键；顺序**不依赖声明顺序** |
| 侧栏渲染与门控 | `apps/admin/src/components/layout/LayerSider.tsx` | `!r.list` 不渲染；分组按 `GROUP_ORDER` 排序；折叠态 `localStorage['sider.fold.<view>']` |
| 菜单显隐与权限 | `apps/admin/src/providers/accessControlProvider.ts` | `canSeeByRole`（角色层）→ `permFor`（权限串）→ 兜底 `admin/*` **fail-closed** |
| 岗位权限点 | `apps/admin/src/config/permGroups.ts` | 10 域 28 点（`user:view`、`provider:review`…）+ 跨域 `team:manage` |
| 角色权限基线 | `apps/server/src/auth/auth.service.ts` `getAccess()` | ADMIN 16 / AGENT 8 / SP 4 / USER 0；`scope` = ALL / REGION / SELF |
| 数据作用域真相源 | 服务端 `DataScopeInterceptor` | 前端菜单显隐**不是**安全边界 |
| Web 端用户菜单 | `apps/web/src/user/shared.tsx` `USER_CENTER_NAV` | 18 项；`group` 为**硬编码中文** |
| 运营端菜单文案 i18n | `apps/admin/src/i18n/locales/<lang>/common.json` | `menu.<name 斜杠转点>` / `group.<key>` |
| Web 端菜单文案 i18n | `apps/web/src/i18n/locales/<lang>/common.json` | `common:userCenter.menu.<camelKey>` |

### 2.2 五棵菜单树规模

| 端 / 视角 | 层键 `meta.layer` | 注册资源 | 渲染菜单项 | 分组数 |
|---|---|---|---|---|
| Web 端用户工作台 | —（web 独立实现） | — | 18 | 5 |
| 运营端 · 用户视角 | `user` | 19 | 18 | 5 |
| 运营端 · 服务商 | `provider` | 27 | 26 | 8 + 1 未成组 |
| 运营端 · 代理商 | `agent` | 22 | 21 | 9 |
| 运营端 · 管理总台 | `console` | 29 | 27 | 9 |
| **合计** | | **97** | **92** | |

> 5 个视角/分组根不渲染：`admin/console`、`admin/finance`、`agent/center`、`sp/center`、`user/center`（均无 `list`，仅作 `meta.home` 落点与视角标题）。
> ⚠️ **`admin/finance`（财务中心）是无 `list` 的遗留注册，永远不渲染** —— 总台财务分组的标题来自 `group.finance`，该资源本身是死资源（详见 7.3-D1）。

### 2.3 已落地菜单清单（逐项，`name` 即稳定标识）

#### A. Web 端用户工作台（18 项 / 5 组）

| 分组（硬编码中文） | 路由 | 菜单名 |
|---|---|---|
| 交易中心 | `/user` | 我的工作台 |
| 交易中心 | `/user/providers` | 我的服务商 |
| 交易中心 | `/user/orders` | 我的订单 |
| 请柬事务中心 | `/user/gallery` | 我的图库 |
| 请柬事务中心 | `/user/works` | 我的请柬 |
| 请柬事务中心 | `/user/invitations/fields` | 名单模板 |
| 请柬事务中心 | `/user/social-circles` | 我的社交圈 |
| 请柬事务中心 | `/user/invitations/lists` | 宾客名单 |
| 请柬事务中心 | `/user/invitations/jobs` | 批量生成 |
| 请柬事务中心 | `/user/recycle` | 回收站 |
| 评价与反馈 | `/user/reviews` | 我的评价 |
| 评价与反馈 | `/user/feedback` | 我的反馈 |
| 消息中心 | `/user/notices` | 通知公告 |
| 消息中心 | `/user/messages` | 业务消息 |
| 个人中心 | `/user/wallet` | 我的钱包 |
| 个人中心 | `/user/coupons` | 优惠与权益 |
| 个人中心 | `/user/apply` | 入驻申请（JOIN 加入 / SETTLE 入驻 双隧道） |
| 个人中心 | `/user/account` | 账户详情 |

#### B. 运营端 · 用户视角（18 项 / 5 组，与 A 逐项对齐）

`trade`(3)：`user/dashboard`我的工作台 · `user/providers`我的服务商 · `user/orders`我的订单
`invitationcenter`(7)：`user/gallery`我的图库 · `user/works`我的请柬 · `user/invitations/fields`名单模板 · `user/social-circles`我的社交圈 · `user/invitations/lists`宾客名单 · `user/invitations/jobs`批量生成 · `user/recycle`回收站
`feedback`(2)：`user/reviews`我的评价 · `user/complaints`我的反馈
`message`(2)：`user/notices`通知公告 · `user/messages`业务消息
`personal`(4)：`user/wallet`我的钱包 · `user/coupons`优惠与权益 · `user/apply`入驻申请 · `account/profile-user`账户详情

> 差异：**运营端第 12 项 name 是 `user/complaints`（我的反馈），web 端路由是 `/user/feedback`**；两端口径不同但展示名一致。运营端另有 `/user/upgrade`（升级页，未注册为菜单）。

#### C. 运营端 · 服务商（26 项 / 8 组 + 1 未成组）

- **未成组**：`sp/studio` 我的工作台（视角落点 + 经营首页）
- `orderfulfill`(2)：`sp/orders`我的订单 · `sp/schedule`档期管理
- `servicecontent`(3)：`sp/clients`我的客户 · `sp/templates`模板管理 · `sp/services`服务管理
- `invitation`(7)：`sp/gallery`我的图库 · `sp/works`我的请柬 · `sp/invitations/fields`名单模板 · `sp/invitations/lists`宾客名单 · `sp/invitations/generate`批量生成 · `sp/invitations/groups`营销分组 · `sp/recycle`回收站
- `qualification`(3)：`sp/apply`业务申请 · `sp/qualification`资质管理 · `sp/contract`合同管理
- `finance`(3)：`sp/income`账单明细 · `sp/withdraw`提现管理 · `sp/wallet`我的钱包
- `feedback`(2)：`sp/feedback`我的评价 · `sp/complaints`意见反馈
- `message`(2)：`sp/notices`通知公告 · `sp/messages`业务消息
- `teamsetting`(3)：`sp/team`团队管理 · `sp/roles`员工角色 · `account/profile-provider`账户详情

> 2026-10-17 对齐：`sp/gallery`、`sp/works` 由 `servicecontent` 迁入 `invitation`，**只动 `group` + `label`，`name`/路由/页面/权限一律未变**。

#### D. 运营端 · 代理商（21 项 / 9 组）

- `databoard`(1)：`agent/dashboard`辖区经营概览
- `resourcecenter`(1)：`agent/gallery`我的图库
- `providersupervise`(4)：`agent/providers`辖区服务商 · `agent/apply`入驻审批 · `agent/qualification`资质审核 · `agent/contract`合同管理
- `contentreview`(2)：`agent/template-review`模板审核 · `agent/service-review`服务审核
- `regionops`(4)：`agent/users`辖区用户 · `agent/orders`辖区订单 · `agent/feedback`服务评价 · `agent/complaints`意见反馈
- `recruit`(2)：`agent/invest`招商申请 · `agent/pool`意向池
- `finance`(2)：`agent/settle`结算总览 · `agent/withdraw-review`提现初审
- `message`(2)：`agent/notices`通知公告 · `agent/messages`业务消息
- `teamsetting`(3)：`agent/team`团队管理 · `agent/roles`员工角色 · `account/profile-agent`账户详情

#### E. 运营端 · 管理总台（27 项 / 9 组）

- `overview`(3)：`admin/dashboard`经营总览 · `admin/agents`代理商管理 · `admin/provider-review`服务商管理
- `contentreview`(3)：`admin/templates`模板审核 · `admin/service-review`服务审核 · `admin/work-review`作品审核
- `ops`(3)：`admin/users`用户管理 · `admin/orders`订单管理 · `admin/qualifications`入驻审批
- `recruit`(2)：`admin/invest`招商申请 · `admin/pool`意向池
- `finance`(4)：`admin/wallets`钱包总览 · `admin/withdrawals`提现审核 · `admin/settle`结算总览 · `admin/fee-config`分账费率
- `contract`(1)：`admin/contracts`平台合同管理
- `feedback`(2)：`admin/messages`消息中心 · `admin/feedback`评价与反馈中心
- `system`(8)：`admin/regions`区域管理 · `admin/roles`角色与权限 · `account/profile`账户详情 · `admin/settings`系统设置 · `admin/fonts`字体管理 · `admin/placeholders`占位符管理 · `admin/audit-logs`操作日志 · `admin/redline-words`红线词库
- `recycle`(1)：`admin/zombie-users`僵尸用户（`user:delete` 门控）

> 总台 `service-review`/`work-review`/`invest`/`pool`/`settle`/`contracts` 均为 `variant="admin"` 复用代理商页面实现（见 `apps/admin/src/App.tsx:364-389`）。

### 2.4 分组键总表（22 个，按 `GROUP_ORDER`）

| # | key | 默认标题 | 出现层 |
|---|---|---|---|
| 1 | `overview` | 总览与治理 | console |
| 2 | `databoard` | 数据看板 | agent |
| 3 | `providersupervise` | 辖区服务商 | agent |
| 4 | `contentreview` | 内容审核 | console / agent |
| 5 | `ops` | 运营监管 | console |
| 6 | `regionops` | 辖区运营 | agent |
| 7 | `recruit` | 招商拓展 | console / agent |
| 8 | `trade` | 交易中心 | user |
| 9 | `resourcecenter` | 资源中心 | agent |
| 10 | `invitationcenter` | 请柬事务中心 | user |
| 11 | `orderfulfill` | 订单履约 | provider |
| 12 | `servicecontent` | 服务与内容 | provider |
| 13 | `invitation` | 请柬事务中心 | provider |
| 14 | `qualification` | 资质中心 | provider |
| 15 | `finance` | 财务中心 | console / agent / provider |
| 16 | `contract` | 合同中枢 | console |
| 17 | `feedback` | 评价与反馈 | console / provider / user |
| 18 | `message` | 消息中心 | agent / provider / user |
| 19 | `teamsetting` | 工作台设置 | agent / provider |
| 20 | `personal` | 个人中心 | user |
| 21 | `system` | 系统设置 | console |
| 22 | `recycle` | 回收站 | console |

⚠️ **同展示名双键**：`invitation`（服务商，13）与 `invitationcenter`（用户视角，10）默认标题**都是「请柬事务中心」**。两键永不出现在同一层，但维护时极易误改其中之一 → 见 7.2-N3。

### 2.5 角标语义键（21 个，V1 完全未覆盖）

角标数字**必须是"新增待处理子集"**，绝不是全表记录数。由 `GET /api/console/badges` 按角色作用域下发。

| BadgeKey | 归属菜单 | 统计口径 |
|---|---|---|
| `providerReview` | `admin/provider-review`、`agent/providers` | 资质待审(PENDING)服务商数 |
| `withdrawals` | `admin/withdrawals`、`sp/withdraw` | 待打款提现申请数 |
| `templates` | `admin/templates`、`sp/templates` | 待审模板数 |
| `feedback` | `admin/feedback`、`agent/feedback`、`sp/complaints` | 未关闭工单数 |
| `messages` | `admin/messages` | 待审核公告数 |
| `orders` | `sp/orders` | 已支付待履约订单数 |
| `noticeUnread` | `*/notices` | 本人可见、已发布、未读公告数 |
| `messagePending` | `user/messages`、`sp/messages` | 未读业务消息数 |
| `feedbackPending` | `user/complaints` | 本人发起未关闭工单数 |
| `joinPending` | `sp/team`、`agent/team` | 本组织收到的在途"加入团队"申请数 |
| `onboarding` | `agent/apply` | 辖区待初审/复审入驻申请数 |
| `qualification` | `agent/qualification` | 辖区资质待审数 |
| `templateReview` | `agent/template-review`、`admin/work-review` | 辖区/平台待审模板（作品）数 |
| `serviceReview` | `agent/service-review`、`admin/service-review` | 待审服务/作品数 |
| `agentComplaints` | `agent/complaints` | 辖区待处理投诉/建议数 |
| `withdrawReview` | `agent/withdraw-review` | 辖区提现待初审数 |
| `investPending` | `admin/invest`、`agent/invest` | 辖区招商新申请数 |
| `agentMessages` | `agent/messages` | 待处理业务消息数 |

> ⚠️ `admin/work-review`（作品审核）当前复用 `templateReview` 角标键，**语义错位**（作品数计入模板角标）。见 7.3-D2。

---

## 3. 已落地标识与编码规范（V1 §7 的纠正版）

V1 §7.1 提出的 `menu_code` / `group_code` / `route_path` / `permission_code` / `business_scope` / `api_resource` / `allowed_actions` / `role_policy` 八字段**在代码中无一存在**（全仓库检索仅命中 V1 文档自身）。落地规范如下，**任何文档/工具链不得另造一套**。

### 3.1 菜单稳定标识 = `resource.name`

- 格式：`<层前缀>/<业务路径>`，**全小写 + 斜杠**，例：`sp/orders`、`sp/invitations/groups`、`admin/provider-review`、`account/profile-provider`
- 前缀语义：`admin/`（总台）· `agent/`（代理商）· `sp/`（服务商）· `user/`（用户视角）· `account/`（账户，按层后缀区分 `-console/-agent/-provider/-user`）
- **双重身份**：`resource.name` 同时是 dataProvider 拼接的 API 路径（`GET /api/{name}`）
- ⚠️ **已落地的坑**：服务商层**前端路由前缀是 `sp/*`，服务端 API 前缀是 `api/provider/*`**。`sp/team` 的写操作实际走 `provider/team`（`accessControlProvider.ts:108-114` 已双写兼容）。新增服务商资源必须显式登记该映射，不要假设 `name` 等于 API 路径。
- 排序：**无 `sort_order` 字段**，顺序 = `GROUP_ORDER` 下标 + 组内声明顺序
- 父子关系：**无父菜单实体**，分组是 `meta.group` 枚举引用

### 3.2 分组稳定标识 = `MenuGroupKey`

- 22 个枚举键（2.4），顺序由 `GROUP_ORDER` 固定
- 展示名：`t('group.<key>', GROUP_LABEL[key])` —— i18n 缺失时回退中文 `GROUP_LABEL`
- ⚠️ 分组键变更会连带影响：① `GROUP_ORDER` 数组；② 用户本地折叠态 `localStorage['sider.fold.<view>']`（旧键失效 → 折叠态重置为默认展开，非致命但属体验回退）；③ 6 语言 `group.*` 文案；④ E2E/截图断言（侧栏 `data-group` 属性）

### 3.3 文案标识 = i18n 键

| 端 | 菜单文案键 | 分组文案键 |
|---|---|---|
| 运营端 | `menu.<name 斜杠转点>`，如 `menu.sp.invitations.groups` | `group.<key>` |
| Web 端 | `common:userCenter.menu.<camel>`，如 `menu.invitationJobs` | **无（硬编码中文）** |

**展示名不是标识**：`meta.label` 仅作 i18n 缺失时的中文兜底，改名只影响 `meta.label` 与各语言 `menu.*`，**不触碰 `name`**。

### 3.4 权限编码 = `<域>:<动作>`（冒号两段）

| 来源 | 编码 | 数量 |
|---|---|---|
| 角色基线 `getAccess()` | ADMIN：`user:read` `user:update` `user:role` `user:delete` `provider:review` `agent:manage` `region:read` `wallet:read` `wallet:manage` `order:read` `feedback:read` `feedback:review` `message:read` `message:audit` `message:manage` `contract:manage` | 16 |
| | AGENT：`user:read` `provider:review` `region:read` `feedback:read` `feedback:agent` `message:read` `message:agent` `message:manage` | 8 |
| | SP：`feedback:read` `feedback:own` `message:read` `message:own` | 4 |
| | USER：无 | 0 |
| 岗位权限 `PERM_DOMAINS` | 10 域 28 点（`user:*` `provider:*` `content:*` `order:*` `finance:*` `coupon:*` `feedback:*` `message:*` `system:*` `data:*`） | 28 |
| 跨域 | `team:manage`（组织写操作）· `user:role`（角色分配） | 2 |

- **禁止点分三段**（V1 §7 的 `provider.order.read`、`approval.case.read` 一类**全部作废**）
- **禁止从菜单名拼接权限码**
- 唯一性由"域 + 动作"保证；新增域须同步 `permGroups.ts`（前端回显）与服务端 guard（校验）

### 3.5 显隐三层门控（V1 未覆盖）

```
① canSeeByRole(resource, role, staff)   角色/成员层 → 返回 true/false/null
       admin/console|admin/finance|admin/fonts|admin/templates|admin/placeholders|
       admin/qualifications|admin/roles|admin/settings|admin/audit-logs  ⇒ 仅 ADMIN（R-03 防越权）
       agent/*  ⇒ AGENT / ADMIN / AGENT 员工
       sp/*     ⇒ SERVICE_PROVIDER / ADMIN / PROVIDER 员工
② permFor(resource, action)             权限串层 → fail-closed
③ 兜底：admin/* 未显式映射 ⇒ 拒绝；user|agent|sp|account ⇒ 放行（数据权限交后端）
```

外加：`admin/zombie-users` 在 `LayerSider` 中用 `useCan` 二次门控（无 `user:delete` 不渲染）。

---

## 4. V1 文档逐条审查结论（摘要，完整对照表见配套文档）

### 4.1 判定口径

| 判定 | 含义 |
|---|---|
| **采纳** | 与现状一致且无破坏性，可直接实施 |
| **改条件采纳** | 方向正确但需先满足前置条件（页面/API/权限落地） |
| **撤回** | 与已验收成果冲突 / 落地不存在 / 有更优的低成本替代 |
| **降级为术语表条目** | 命名更优，但改名收益 < 破坏成本，仅写入术语表，不实施 |
| **待确认** | 代码与业务口径无法判定，需产品/运营决策 |

### 4.2 V1 目标树 vs 落地：差异统计

| 角色 | V1 目标树菜单项 | 落地菜单项 | 完全一致 | 落地有 V1 无 | V1 有落地无（虚构） | V1 改名/移组 |
|---|---|---|---|---|---|---|
| C 端用户 | 22 | 18 | 15 | 3 | 7 | 8 |
| 服务商 | 26 | 26 | 19 | 7 | 5 | 9 |
| 代理商 | 29 | 21 | 13 | 8 | 11 | 8 |
| 管理总台 | 34 | 27 | 18 | 9 | 12 | 11 |

### 4.3 应撤回的改名/移组（19 项，核心冲突）

| V1 提议 | 落地现状 | 撤回理由 |
|---|---|---|
| 交易中心 → 交易与服务 | `group.trade` = 交易中心 | 2026-09-09 用户视角原型还原定名，已验收 |
| 请柬事务中心 → 请柬创作 | `group.invitationcenter` / `group.invitation` | 2026-10-17 三端对齐刚统一为"请柬事务中心" |
| 个人中心 → 账户与权益 | `group.personal` | 同上；且组内还含"入驻申请"，改名后语义不全 |
| 我的工作台 → 业务总览 | `user/dashboard` | 用户端首页定名；"业务总览"易与总台"经营总览"混淆 |
| 资质中心 → 申请与资质 | `group.qualification` | 组内含合同管理，改名后语义不全 |
| 工作台设置 → 组织与权限 | `group.teamsetting` | 组内含"账户详情"，改名后语义不全 |
| 财务中心 → 财务管理 | `group.finance` | 三端同名，改名需同步 3 层 × 6 语言 |
| 数据看板 → 经营总览 | `group.databoard` | 与总台 `admin/dashboard`「经营总览」撞名 |
| 内容审核 → 内容治理（总台） | `group.contentreview` | 与代理商同名分组共用一键，改名需拆键 |
| 招商拓展 → 招商管理 | `group.recruit` | 纯展示名收益，无功能差异 |
| 服务与内容 → 客户与服务 | `group.servicecontent` | 组内还有模板管理/服务管理，改名后语义不全 |
| 我的客户 → 客户管理 | `sp/clients` | 运营端保留"我的"不影响数据归属；改名需同步 6 语言 |
| 我的图库/我的请柬 → 图库管理/请柬管理 | `sp/gallery` `sp/works` | 2026-10-17 刚与 web 端对齐为"我的*" |
| 我的钱包 → 钱包账户 | `sp/wallet` | 同上 |
| 我的订单 → 订单管理 | `sp/orders` | 同上 |
| 营销分组 → 客户分组 | `sp/invitations/groups` | **成员类型是 CLIENT / GUEST_LIST / BATCH_PROJECT（客户/宾客名单/批量项目三类）**，改名为"客户分组"会丢 2/3 语义 |
| 分账费率 → 分账规则 | `admin/fee-config` | 页面只含平台抽成比/代理商分账/类目费率/结算周期/最低提现额，**无优先级与适用范围条件**，称"规则"会误导 |
| 僵尸用户 → 异常账号治理 | `admin/zombie-users` | 业务定义与处置动作未确认（C11 保留） |
| 回收站 → 移入风险与数据治理 | `group.recycle` | 该分组在总台仅 1 项且位于侧栏最底部，独立成组是刻意设计 |

### 4.4 V1 虚构项（落地无对应，22 项）

**用户端**：申请服务 · 我的申请（独立入口） · 我的资质与协议 · 审批进度（独立菜单） · 最近动态
**服务商**：交付与售后 · 结算记录 · 团队待办 · 角色与权限（独立，落地只有 `sp/roles` 员工角色）
**代理商**：审批中心（含审批待办/我的申请/已办事项/超时任务/生效异常） · 服务商档案 · 资质档案 · 组织关系 · 作品审核 · 辖区共享资源 · 对账管理 · 审批授权 · 业务趋势 · 审批效能
**总台**：审批中心（含平台级审批/跨组织审批/超时升级/生效异常/审批历史） · 平台运营指标 · 风险概览 · 业务监管 · 风险处置 · 合同模板 · 签约记录 · 消息模板 · 发送记录 · 审批策略 · 权限管理 · 数据治理 · 组织归属与授权

> 交叉说明：
> - **"作品审核"** 总台**已落地**（`admin/work-review`），代理商**未落地** → V1 在总台侧成立，代理商侧虚构。
> - **"用户管理"在总台属 `ops` 组**（V1 建议移入"交易与运营监管"或"组织与主体管理"）—— 二选一未定，保留为待确认 Q3。
> - **"我的申请"**：`user/apply` 页面本身即「发起表单 + 历史列表」二合一（`UserApply.tsx` 含 `DataTable` 历史 + JOIN/SETTLE radioCard），**无需新增独立菜单** → V1 C3 闭合。

---

## 5. 目标命名规范（保留现状为前提的最小集）

### 5.1 保留不动的硬约束

1. `resource.name` **永不因文案变更而重建**；改名只动 `meta.label` + 各语言 `menu.*`
2. `MenuGroupKey` **不新增、不重命名**（确需新增见 7.1，须走兼容方案）
3. 权限编码 `<域>:<动作>` **不从菜单名推导**
4. 分组文案调整 ≠ 分组键变更
5. 三端同名菜单（我的图库/我的请柬/名单模板/宾客名单/批量生成/回收站/通知公告/业务消息/我的钱包/账户详情…）**展示名必须逐字一致**，顺序必须一致

### 5.2 命名规则（沿用 V1 中正确部分）

| 对象 | 规则 | 正例 | 反例 |
|---|---|---|---|
| 用户自有资产 | 保留"我的" | 我的请柬 / 我的图库 / 我的钱包 | 请柬管理 / 图库管理 |
| 运营端业务对象 | 用业务对象名，范围由数据权限表达 | 模板审核 / 服务审核 / 提现初审 | 我的模板审核 / 辖区模板审核 |
| 发起动作 | 用"申请" | 入驻申请 / 业务申请 / 招商申请 | 申请中心 |
| 处理动作 | 用"审核/审批/初审" | 入驻审批 / 资质审核 / 提现初审 | 入驻管理 |
| 已生效记录维护 | 用"管理" | 资质管理 / 合同管理 / 团队管理 | 资质审批 |
| 分组标题 | 稳定业务领域，避免"中心"堆叠 | 订单履约 / 辖区运营 / 系统设置 | 履约中心 / 运营中心 |

### 5.3 同名跨层语义对照（V1 未区分，易致误解）

| 展示名 | 用户 `user/` | 服务商 `sp/` | 代理商 `agent/` | 总台 `admin/` |
|---|---|---|---|---|
| 我的评价 / 服务评价 | 我的评价（我对服务商的评价） | **我的评价**（我收到的评价） | **服务评价**（辖区服务评价） | — |
| 我的反馈 / 意见反馈 | 我的反馈（我发起的工单） | 意见反馈（我收到的投诉） | 意见反馈（辖区工单） | 评价与反馈中心 |
| 入驻申请 / 业务申请 / 入驻审批 | 入驻申请（JOIN+SETTLE） | 业务申请（向平台发起） | 入驻审批（辖区审批台） | 入驻审批（总台终审） |
| 合同管理 | — | 合同管理（本人合同） | 合同管理（辖区合同） | 平台合同管理 |
| 结算总览 | — | — | 结算总览（辖区） | 结算总览（全平台） |

> 🔴 **建议（低风险，P1）**：`sp/feedback`「我的评价」→ 改为「服务评价」，与代理商 `agent/feedback` 保持一致（同为"收到的评价"），消除"我的"歧义。**影响范围**：1 个 `meta.label` + 6 语言 `menu.sp.feedback`；`name`/路由/权限不变。

---

## 6. 目标菜单树（本文定稿版）

> 说明：树中**加粗斜体** = 建议变更（仅展示名）；`[候选项]` = 未落地，需产品立项后方可开发；其余全部为现状保留。

### 6.1 Web 端用户工作台（18 项，无变更）

```
交易中心
├─ 我的工作台            /user
├─ 我的服务商            /user/providers
└─ 我的订单              /user/orders
请柬事务中心
├─ 我的图库              /user/gallery
├─ 我的请柬              /user/works
├─ 名单模板              /user/invitations/fields
├─ 我的社交圈            /user/social-circles
├─ 宾客名单              /user/invitations/lists
├─ 批量生成              /user/invitations/jobs
└─ 回收站                /user/recycle
评价与反馈
├─ 我的评价              /user/reviews
└─ 我的反馈              /user/feedback
消息中心
├─ 通知公告              /user/notices
└─ 业务消息              /user/messages
个人中心
├─ 我的钱包              /user/wallet
├─ 优惠与权益            /user/coupons
├─ 入驻申请              /user/apply      （JOIN 加入 / SETTLE 入驻 双隧道）
└─ 账户详情              /user/account
```

**唯一结构性建议（P2）**：web 端 5 个分组名目前是**硬编码中文**（`shared.tsx` `group: '交易中心'`），不随语言切换。→ 改为 i18n 键 `common:userCenter.group.<key>`，与运营端 `group.<key>` 建立映射表。影响范围：`shared.tsx` 18 处 `group` 值 + `UserCenterLayout.tsx` 分组聚合逻辑 + 6 语言新增 5 个键；**不改菜单项顺序与路由**。

### 6.2 运营端 · 用户视角（18 项，无变更）

与 6.1 逐项对齐；唯一差异 `user/complaints`（我的反馈）的 `name` 与 web 端 `/user/feedback` 不同 → 保持现状（改 `name` 会动 API 路径）。

### 6.3 运营端 · 服务商（26 项，1 项建议改名）

```
（未成组）我的工作台        sp/studio
订单履约
├─ 我的订单                sp/orders            [badge: orders]
└─ 档期管理                sp/schedule
服务与内容
├─ 我的客户                sp/clients
├─ 模板管理                sp/templates         [badge: templates]
└─ 服务管理                sp/services
请柬事务中心
├─ 我的图库                sp/gallery
├─ 我的请柬                sp/works
├─ 名单模板                sp/invitations/fields
├─ 宾客名单                sp/invitations/lists
├─ 批量生成                sp/invitations/generate
├─ 营销分组                sp/invitations/groups
└─ 回收站                  sp/recycle
资质中心
├─ 业务申请                sp/apply
├─ 资质管理                sp/qualification
└─ 合同管理                sp/contract
财务中心
├─ 账单明细                sp/income
├─ 提现管理                sp/withdraw          [badge: withdrawals]
└─ 我的钱包                sp/wallet
评价与反馈
├─ *服务评价*（原「我的评价」） sp/feedback
└─ 意见反馈                sp/complaints        [badge: feedback]
消息中心
├─ 通知公告                sp/notices           [badge: noticeUnread]
└─ 业务消息                sp/messages          [badge: messagePending]
工作台设置
├─ 团队管理                sp/team              [badge: joinPending，写操作 team:manage]
├─ 员工角色                sp/roles
└─ 账户详情                account/profile-provider
```

候选项（**均需立项后开发，不得先建空菜单**）：`[交付与售后]` `[结算记录]` `[团队待办]`。

### 6.4 运营端 · 代理商（21 项，无变更）

```
数据看板
└─ 辖区经营概览            agent/dashboard
资源中心
└─ 我的图库                agent/gallery
辖区服务商
├─ 辖区服务商              agent/providers      [badge: providerReview]
├─ 入驻审批                agent/apply          [badge: onboarding]
├─ 资质审核                agent/qualification  [badge: qualification]
└─ 合同管理                agent/contract
内容审核
├─ 模板审核                agent/template-review [badge: templateReview]
└─ 服务审核                agent/service-review  [badge: serviceReview]
辖区运营
├─ 辖区用户                agent/users
├─ 辖区订单                agent/orders
├─ 服务评价                agent/feedback        [badge: feedback]
└─ 意见反馈                agent/complaints      [badge: agentComplaints]
招商拓展
├─ 招商申请                agent/invest          [badge: investPending]
└─ 意向池                  agent/pool
财务中心
├─ 结算总览                agent/settle
└─ 提现初审                agent/withdraw-review [badge: withdrawReview]
消息中心
├─ 通知公告                agent/notices         [badge: noticeUnread]
└─ 业务消息                agent/messages        [badge: agentMessages]
工作台设置
├─ 团队管理                agent/team            [badge: joinPending]
├─ 员工角色                agent/roles
└─ 账户详情                account/profile-agent
```

候选项：`[审批中心]` `[作品审核]` `[对账管理]` `[审批授权]` `[组织关系]`。

### 6.5 运营端 · 管理总台（27 项，无变更）

```
总览与治理
├─ 经营总览                admin/dashboard
├─ 代理商管理              admin/agents
└─ 服务商管理              admin/provider-review [badge: providerReview]
内容审核
├─ 模板审核                admin/templates       [badge: templates]
├─ 服务审核                admin/service-review   [badge: serviceReview]
└─ 作品审核                admin/work-review      [badge: templateReview ⚠ 语义错位，见 D2]
运营监管
├─ 用户管理                admin/users
├─ 订单管理                admin/orders
└─ 入驻审批                admin/qualifications
招商拓展
├─ 招商申请                admin/invest           [badge: investPending]
└─ 意向池                  admin/pool
财务中心
├─ 钱包总览                admin/wallets
├─ 提现审核                admin/withdrawals      [badge: withdrawals]
├─ 结算总览                admin/settle
└─ 分账费率                admin/fee-config
合同中枢
└─ 平台合同管理            admin/contracts        [contract:manage]
评价与反馈
├─ 消息中心                admin/messages         [badge: messages]
└─ 评价与反馈中心          admin/feedback         [badge: feedback]
系统设置
├─ 区域管理                admin/regions
├─ 角色与权限              admin/roles
├─ 账户详情                account/profile
├─ 系统设置                admin/settings
├─ 字体管理                admin/fonts
├─ 占位符管理              admin/placeholders
├─ 操作日志                admin/audit-logs
└─ 红线词库                admin/redline-words
回收站
└─ 僵尸用户                admin/zombie-users     [user:delete 门控]
```

候选项：`[审批中心]` `[合同模板]` `[签约记录]` `[消息模板]` `[发送记录]` `[审批策略]` `[数据治理]` `[业务监管]` `[风险处置]`。

---

## 7. 实施清单（按优先级，含影响范围与兼容方案）

### 7.1 P0 — 纠错（不改命名，修真实缺陷）

| # | 项目 | 现状 | 修复 | 影响范围 | 兼容方案 |
|---|---|---|---|---|---|
| D1 | `admin/finance` 死资源 | 注册了 `admin/finance`（财务中心，group `finance`）但无 `list`，**永不渲染**，却出现在 `canSeeByRole` 的 ADMIN 白名单中，易误导后续开发者 | 二选一：① 删除该资源（分组标题由 `group.finance` 提供，删除无副作用）；② 补 `list` 使其成为真实父菜单 | `resources.tsx` 1 项；`accessControlProvider.ts:56` 白名单 1 处 | 删除前全局检索 `admin/finance` 引用（当前仅 2 处） |
| D2 | `admin/work-review` 角标语义错位 | 复用 `templateReview`（"待审模板数"），但页面是**作品审核** | 新增 BadgeKey `workReview`（待审作品数），后端 `/api/console/badges` 增加该口径 | `resources.tsx` BadgeKey 联合类型 + 1 处 `badgeKey`；`useBadges`；服务端 badges 接口 | 旧键 `templateReview` 保留给 `agent/template-review` 与模板审核；新键独立，无迁移成本 |
| D3 | 3 个分组键无 i18n | `group.resourcecenter` / `group.invitationcenter` / `group.invitation` 在 **6 个语言包全部缺失**，非中文环境回退为中文 | 6 语言各补 3 个键 | `apps/admin/src/i18n/locales/{en,kk-CN,ky-CN,ug,uz-CN,zh-CN}/common.json` | 纯新增，无破坏 |
| D4 | 16 个菜单键无 i18n | `menu.agent.gallery`、`menu.sp.gallery`、`menu.sp.works`、`menu.sp.invitations.*`(4)、`menu.sp.recycle`、`menu.user.gallery`、`menu.user.works`、`menu.user.invitations.*`(3)、`menu.user.social-circles`、`menu.user.recycle`、`menu.account.profile-agent` 在 6 语言缺失 | 6 语言各补 16 个键 | 同上 | 纯新增；补前非中文下这些菜单显示中文 label |
| D5 | Web 端分组名硬编码中文 | `shared.tsx` 的 `group: '交易中心'` 等 5 个值是中文字面量，不随语言切换 | 改为 i18n 键 `common:userCenter.group.<key>` | `shared.tsx` 18 处 + `UserCenterLayout.tsx` 聚合逻辑 + 6 语言各 5 键 | 保留中文字面量作为 i18n 默认值，缺失时零回退 |

### 7.2 P1 — 补全与统一（低风险）

| # | 项目 | 处置 | 影响范围 |
|---|---|---|---|
| N1 | `sp/feedback`「我的评价」→「服务评价」 | 与代理商同名词对齐，消除"我的"歧义 | `meta.label` 1 处 + 6 语言 `menu.sp.feedback`；`name`/路由/权限不变 |
| N2 | 建立"跨端同名菜单对齐表" | 将 6.1/6.2 的 18 项与 6.3 的 7 项请柬类菜单写入单一清单，作为三端对齐回归基线 | 新增 `docs/` 清单或 CI 断言脚本；不改代码 |
| N3 | `invitation` 与 `invitationcenter` 双键同展示名 | 在 `resources.tsx` 两处补注释锁定"改一处须同步另一处"；有条件可加单测断言两键 `GROUP_LABEL` 相等 | 注释/测试，无运行期影响 |
| N4 | 补"菜单—权限—数据范围"映射清单 | 以本文第 3 章格式，为 92 项菜单补齐权限串与作用域（`SELF`/`ORG`/`REGION`/`ALL`），作为文档层资产 | 新增文档；不改代码 |
| N5 | `sp/*` ↔ `api/provider/*` 映射登记 | 在 `resources.tsx` 顶部集中登记例外映射，避免后续新增资源踩坑 | 注释 + 文档 |

### 7.3 P2 — 候选项（必须立项后开发）

所有 `[候选项]` 遵循同一条硬规则：**先有页面 + API + 权限码，再有菜单**；禁止先建空壳导航。

| 角色 | 候选项 | 前置条件 |
|---|---|---|
| 服务商 | 交付与售后 · 结算记录 · 团队待办 | 订单售后模型 / 结算单模型 / 内部任务模型 |
| 代理商 | 审批中心 · 作品审核 · 对账管理 · 审批授权 · 组织关系 | 统一任务模型 + 辖区授权策略 |
| 总台 | 审批中心 · 合同模板 · 签约记录 · 消息模板 · 发送记录 · 审批策略 · 数据治理 · 业务监管 · 风险处置 | 流程引擎 + 组织模型 + 审计模型 |

### 7.4 禁止事项

1. 禁止因文案变更重建 `resource.name`
2. 禁止重命名 `MenuGroupKey`（确需新增走 7.5）
3. 禁止从菜单名拼接权限码
4. 禁止把候选功能先建成空菜单
5. 禁止用前端菜单显隐替代后端数据权限校验
6. 禁止绕过 `pipeline.transition()` 直接改资格状态（见《角色升级管线》铁律）

### 7.5 确需新增分组键时的兼容方案

1. 在 `MenuGroupKey` 联合类型末尾追加（**不插中间**，避免改动既有 `GROUP_ORDER` 下标语义）
2. 在 `GROUP_ORDER` 中**显式插入**到目标位置（顺序由该数组决定，与类型顺序无关）
3. 在 `GROUP_LABEL` 补中文兜底
4. 在 6 语言 `group.<key>` 补键
5. 评估折叠态：新键无历史 localStorage 记录，默认展开 —— 属可接受回退，需在发布说明中注明
6. E2E/截图断言若按 `data-group` 定位，需同步更新

---

## 8. 待确认项处置（V1 的 C1–C13）

### 8.1 已闭合（7 项）

| 编号 | V1 问题 | 结论 | 依据 |
|---|---|---|---|
| C1 | 用户端角色升级包含哪些角色 | **JOIN（加入已有服务商/代理商团队，身份不变）+ SETTLE（资格升级为服务商/代理商）双隧道**；目标主体 `kind = provider \| agent`，不存在第三类 | `apps/admin/src/pages/user/UserApply.tsx:29,93,408-409`；`resources.tsx:728` 注释 |
| C2 | 用户"申请服务"是什么 | **不存在，撤回** | 全仓库无对应页面/API |
| C3 | 是否需要独立"我的申请" | **不需要**：`user/apply` 页面已含"发起表单 + 历史 DataTable"二合一 | `UserApply.tsx:387` |
| C4 | 服务商结算记录 / 交付与售后 | **未落地**，降级为候选项 | 财务中心仅 `sp/income` `sp/withdraw` `sp/wallet` |
| C5 | 营销分组的分组对象 | **三类成员：CLIENT（客户）/ GUEST_LIST（宾客名单）/ BATCH_PROJECT（批量项目）**；改名为"客户分组"**不成立** | `marketing-group.controller.ts:19` `MEMBER_TYPES` |
| C10 | 分账费率 vs 分账规则 | **保留"分账费率"**：页面仅含平台抽成比 / 代理商分账 / 类目费率 / 结算周期 / 最低提现额，**无优先级与适用范围条件** | `consolePages.tsx:1063-1135` |
| C13 | 映射字段由谁承载 | **三处承载**：前端 `resources.tsx`（标识/分组）+ `accessControlProvider.ts`（权限）+ 服务端 `DataScopeInterceptor` / `OrgAccessGuard`（数据范围）；**无独立菜单服务**，V1 §7 的八字段仅为文档层建议 | 见本文第 3 章 |

### 8.2 保留待确认（6 项）

| 编号 | 待确认问题 | 现状事实 | 需谁决策 |
|---|---|---|---|
| Q1 | 是否立项"统一审批中心" | 现有审批入口已分散落地 7 处（`agent/apply` `agent/qualification` `admin/qualifications` `admin/provider-review` `agent/withdraw-review` `admin/withdrawals` + 3 个 review 页）；无统一任务模型 | 产品 + 架构 |
| Q2 | 代理商是否开放"作品审核" | 总台已落地 `admin/work-review`；代理商无 | 产品 + 运营 |
| Q3 | 总台"用户管理"归 `ops` 还是独立"组织与主体管理" | 现状在 `ops`（运营监管），同组还有订单管理、入驻审批 | 产品 |
| Q4 | "僵尸用户"是否改名及是否并入其他分组 | 现状独立成 `recycle` 组、侧栏最底部、`user:delete` 门控 | 产品 + 合规 |
| Q5 | 服务商是否需要"结算记录"（区别于账单明细） | `sp/income` 账单明细已存在；结算单模型未落地 | 财务 + 产品 |
| Q6 | 是否新增"合同模板 / 签约记录" | 仅 `admin/contracts` 平台合同管理；`contract:manage` 单权限覆盖 | 法务 + 产品 |

---

## 9. 验收清单

- [ ] 五棵菜单树与本文 2.3 / 第 6 章逐项一致（92 项渲染菜单 + 5 个视角根）
- [ ] D1–D5 五项纠错完成，且 `pnpm typecheck` / `build` 通过
- [ ] 6 语言补齐 3 个 `group.*` + 16 个 `menu.*` 键，无中文回退
- [ ] Web 端分组名走 i18n，切换语言后侧栏分组名同步变化
- [ ] `sp/feedback` 改名后 `name` / 路由 / 权限码未变（diff 仅 `meta.label` + i18n）
- [ ] `admin/work-review` 使用独立 `workReview` 角标键
- [ ] 无任何"空壳菜单"上线（每个菜单项都能打开有数据的页面）
- [ ] 候选功能未建菜单，仅在文档中标记
- [ ] 菜单隐藏后，未授权 API 调用仍由服务端拒绝（抽查 3 个接口）
- [ ] 三端同名菜单（我的图库/我的请柬/名单模板/宾客名单/批量生成/回收站）展示名与顺序一致
- [ ] 本次未改动任何 `resource.name` 与 `MenuGroupKey`（git diff 可证）

---

## 10. 与周边文档的关系

| 文档 | 分工 |
|---|---|
| 《…菜单树标准化开发文档_v2.md》 | 菜单树、稳定标识（ID/Key）、权限编码规则的现状核对版 |
| **本文（…命名与分组优化_v2.md）** | 展示名与分组的命名规范、改名/移组的取舍、纠错清单 |
| 《…命名与分组优化开发文档_v2_逐条排查对照表.md》 | 本文第 4 章的完整逐条展开（V1 每条提议 → 判定 → 依据 → 处置） |
| 《请柬事务中心-三端菜单审查报告.md》 | 2026-10-24 三端审查，本文 6.1–6.3 的分组顺序以其结论为准 |
| 《角色升级管线-链路梳理与优化实现方案.md》 | JOIN/SETTLE 状态机；本文不定义审批流程 |
