# 庆柬云 TAKLIP 多角色工作台菜单树标准化开发文档 V2

- **文档类型：** 菜单信息架构 / 菜单标识 / 权限编码 开发规范
- **适用系统：** 庆柬云（TAKLIP Cloud）在线请柬平台
- **适用端与角色：** Web 端用户工作台；运营端用户视角、服务商视角、代理商视角、管理总台（共 5 棵菜单树）
- **文档状态：** 可执行基线（已与当前代码落地对齐，可直接指导开发）
- **版本：** V2.0（基于 V1.0 合理性审查重构）
- **基线日期：** 2026-10-27

## 0. 与 V1.0 的关系（必读）

V1.0 是一份**独立于代码的建议稿**（"菜单树基线建议稿"），其菜单命名、分组与第 7 章的 `menu_id` / `permission_code` 规范在落地时均未被采用。本 V2 的编写原则是：

> **代码已落地并固化的标识与编码，一律以代码为准；V1 中与代码冲突的建议一律撤回，仅对"代码尚未覆盖"的部分做新增、补全、统一与纠错。**

因此本 V2 不是对 V1 的文案润色，而是**以代码为真相源的重写**。逐条差异见同目录《…\_v2\_差异说明.md》。

### 0.1 核心纠偏（一句话版）

| 项 | V1.0 建议 | V2.0（以落地为准） |
|---|---|---|
| 菜单 ID | 点分三段 `provider.order.management` | 斜杠两段 `<层前缀>/<业务>`，如 `sp/orders` |
| 权限编码 | 点分三段 `provider.order.read` | 冒号两段 `<域>:<动作>`，如 `provider:review` |
| 父菜单 | `parent_menu_id` 实体字段 | 无父菜单实体；分组为枚举键 `meta.group` |
| 一级菜单命名 | 大量重命名（交易中心→交易与服务 等） | 保留既有分组名与分组键，不做破坏性改名 |
| 菜单树数量 | 4 棵 | **5 棵**（补入"运营端·用户视角"） |

---

## 1. 目标、范围与真相源

### 1.1 本文件固化什么

1. 5 棵工作台菜单树的**分组、顺序、菜单项与命名**（现状基线）。
2. 菜单项的**稳定标识**（ID / 分组键 / 路由 / 角标）与**命名规则**。
3. 菜单可见性背后的**权限编码规则**（前缀、层级、命名、唯一性）。
4. 新增 / 修改 / 下线菜单项的**不破坏性操作流程与兼容方案**。

### 1.2 本文件不固化什么

审批状态机、角色—权限矩阵、数据范围规则、页面原型、API 契约。**菜单结构不得被用作审批流程或权限规则的替代品**。

### 1.3 代码真相源（改菜单前必查）

| 关注点 | 文件 | 说明 |
|---|---|---|
| 运营端 4 层菜单注册 | `apps/admin/src/config/resources.tsx` | `resources[]`；含 `GROUP_ORDER` / `GROUP_LABEL` / `LAYER_HOME` / `LAYER_LABEL` / `BadgeKey` / `MenuGroupKey` |
| 运营端侧栏渲染 | `apps/admin/src/components/layout/LayerSider.tsx` | 按 `meta.layer === view` 投影；无 `list` 的项不渲染 |
| Web 端用户菜单注册 | `apps/web/src/user/shared.tsx` → `USER_CENTER_NAV` | 数组顺序即组内顺序 |
| Web 端侧栏渲染 | `apps/web/src/user/UserCenterLayout.tsx` | 按 `group` 字段聚合 |
| 运营端菜单文案 i18n | `apps/admin/src/i18n/locales/*/common.json` → `menu.<name 斜杠转点>` / `group.<key>` | 缺失时回退 `meta.label` / `GROUP_LABEL` |
| Web 端菜单文案 i18n | `apps/web/src/i18n/locales/*/common.json` → `userCenter.menu.*` | |
| 前端权限映射 | `apps/admin/src/providers/accessControlProvider.ts` | `permFor(resource, action)` + `canSeeByRole()` + `admin/*` fail-closed |
| 岗位权限域（10 域 28 点） | `apps/admin/src/config/permGroups.ts` → `PERM_DOMAINS` | 员工 `funcPerms` 可选项 |
| 角色权限基线 | `apps/server/src/auth/auth.service.ts` → `getAccess()` | ADMIN / AGENT / SP / USER 基线权限串 |
| 数据作用域 | 服务端 `DataScopeInterceptor`（`ALL` / `REGION` / `SELF`） | 菜单不可见 ≠ 无权限，后端强制 |
| 申请类型枚举 | `apps/server/prisma/schema.prisma` → `QualificationApplication.kind` | `provider` \| `agent`；另含团队加入申请 |
| 统一审批状态机 | `packages/qualification` + `apps/server/src/qualification/` | 共享内核，非菜单层 |

---

## 2. 菜单模型（落地字段字典）

### 2.1 菜单项字段（运营端 = Refine Resource）

| 落地字段 | 含义 | 是否稳定标识 | 示例 |
|---|---|---|---|
| `name` | **菜单唯一 ID**，同时是 dataProvider 拼接的 API 路径 | ✅ 稳定，不可随意改 | `sp/orders` |
| `meta.label` | 默认展示名（中文）；i18n 缺失时回退 | ❌ 可变 | `我的订单` |
| `meta.layer` | 所属视角层（`LayerKey`） | ✅ | `provider` |
| `meta.group` | 侧栏分组键（`MenuGroupKey`） | ✅ 稳定 | `orderfulfill` |
| `meta.icon` | 图标（antd icon 节点） | ❌ | `<ShoppingOutlined />` |
| `meta.badgeKey` | 待办角标语义键（`BadgeKey`） | ✅ | `orders` |
| `meta.home` | 该层首页路由（仅层根项声明） | ✅ | `/sp/studio` |
| `meta.action` | 细粒度权限 action 覆盖 | ✅ | `user:role` |
| `list` | 侧栏落点路由（**无 `list` 的项不在侧栏渲染**） | ✅ | `/sp/orders` |

### 2.2 Web 端菜单项字段（`NavItem`）

| 字段 | 含义 | 示例 |
|---|---|---|
| `to` | 路由（等价于菜单 ID 的落点） | `/user/orders` |
| `labelKey` | i18n 键 | `common:userCenter.menu.orders` |
| `icon` | 内联 SVG | |
| `group` | 分组标题字符串（与运营端分组文案同名） | `请柬事务中心` |
| `out` | 是否指向 `/user` 之外（预留，当前全为 `/user` 下） | `false` |

### 2.3 不存在的字段（V1 提案已撤回）

`menu_id`、`menu_name`、`parent_menu_id`、`sort_order`、`visible`、`enabled`、`permission_code`、`scope_policy` —— **代码中均无对应实现，不得按 V1 引入**。其语义已被下表字段覆盖：

| V1 提案字段 | V2 对应落地机制 |
|---|---|
| `menu_id` | `resource.name`（运营端） / `to`（Web 端） |
| `menu_name` | `meta.label` + i18n `menu.*` |
| `parent_menu_id` | `meta.group`（分组枚举键，**非可路由父菜单**） |
| `route_path` | `list`（运营端） / `to`（Web 端） |
| `permission_code` | `accessControlProvider.permFor()` 派生的权限串（见 §5） |
| `sort_order` | `GROUP_ORDER`（组间）+ 数组声明顺序（组内） |
| `visible` / `enabled` | `meta.layer` 投影 + `can()` 显隐 + `useCan` 门控 |
| `scope_policy` | 后端 `ALL` / `REGION` / `SELF` + `?subject=` 视察窗口 |

---

## 3. 视角 / 层模型

### 3.1 四层（LayerKey）

| LayerKey | 层根资源 | 层首页 `LAYER_HOME` | 侧栏品牌副标题 |
|---|---|---|---|
| `console` | `admin/console` | `/admin/dashboard` | 管理后台 |
| `agent` | `agent/center` | `/agent/dashboard` | 管理后台 |
| `provider` | `sp/center` | `/sp/studio` | 管理后台 |
| `user` | `user/center` | `/user/dashboard` | 管理后台 |

> 层根资源（如 `admin/console`、`sp/center`）**无 `list`**，不出现在侧栏，仅承载 `meta.home` 与 i18n 名称。

### 3.2 角色可切换视角（`VIEWS_OF_ROLE`）

| 角色 | 可切换视角 |
|---|---|
| `ADMIN` | console / agent / provider / user（后三者为**视察他人**，须选 subject） |
| `AGENT` | agent / user |
| `SERVICE_PROVIDER` | provider |
| `USER` | user |

### 3.3 两个必须遵守的运行时约束

1. **视角持久化**：`localStorage['layer.view']`；刷新后按角色校验复用，避免深链与侧栏错位。
2. **视察窗口隔离**：`objectScope` 按视角分槽位，切换视角不清空但**不串用**；请求经 `?subject=` 注入，ADMIN 视察下的写操作归属被视察对象。

---

## 4. 五棵菜单树基线（现状 = 规范）

> **读法**：`菜单名` · `菜单 ID` · `路由` · `[门控]`。
> 门控说明：`ROLE(x)`=按角色显隐；`PERM(x)`=按权限串；`SCOPE`=自作用域，后端强校验；`—`=无显式门控。

### 4.1 Web 端用户工作台（apps/web · 18 项）

侧栏品牌：**庆柬云 · 个人中心**。配置真值 `USER_CENTER_NAV`，数组顺序即组内顺序。

```
个人中心
├── 交易中心
│   ├── 我的工作台      user/overview   /user                [SCOPE]
│   ├── 我的服务商      user/providers  /user/providers      [SCOPE]
│   └── 我的订单        user/orders     /user/orders         [SCOPE]
├── 请柬事务中心
│   ├── 我的图库        user/gallery              /user/gallery                   [SCOPE]
│   ├── 我的请柬        user/works                /user/works                     [SCOPE]
│   ├── 名单模板        user/invitations/fields   /user/invitations/fields        [SCOPE]
│   ├── 我的社交圈      user/social-circles       /user/social-circles            [SCOPE]
│   ├── 宾客名单        user/invitations/lists    /user/invitations/lists         [SCOPE]
│   ├── 批量生成        user/invitations/jobs     /user/invitations/jobs          [SCOPE]
│   └── 回收站          user/recycle              /user/recycle                   [SCOPE]
├── 评价与反馈
│   ├── 我的评价        user/reviews     /user/reviews     [SCOPE]
│   └── 我的反馈        user/feedback    /user/feedback    [SCOPE]
├── 消息中心
│   ├── 通知公告        user/notices     /user/notices     [SCOPE]  角标 noticeUnread
│   └── 业务消息        user/messages    /user/messages    [SCOPE]  角标 messagePending
└── 个人中心
    ├── 我的钱包        user/wallet      /user/wallet      [SCOPE]
    ├── 优惠与权益      user/coupons     /user/coupons     [SCOPE]
    ├── 入驻申请        user/apply       /user/apply       [SCOPE]
    └── 账户详情        user/account     /user/account     [SCOPE]
```

**约束**
- 「入驻申请」为**双隧道入口**：加入团队（JOIN，身份不变）+ 入驻（SETTLE，资格升级）。
- 「我的社交圈」位置固定在「名单模板」与「宾客名单」之间（2026-10-23 起）。
- 运营端用户视角与本树**逐项对齐**（见 4.2），改动必须两端同步。

### 4.2 运营端 · 用户视角（layer=user · 18 项）

侧栏品牌：**庆柬云 · 管理后台**。真值 `resources.tsx`。

```
用户视角（层根 user/center · home=/user/dashboard）
├── 交易中心 [trade]
│   ├── 我的工作台   user/dashboard            /user/dashboard
│   ├── 我的服务商   user/providers            /user/providers
│   └── 我的订单     user/orders               /user/orders
├── 请柬事务中心 [invitationcenter]
│   ├── 我的图库     user/gallery              /user/gallery
│   ├── 我的请柬     user/works                /user/works
│   ├── 名单模板     user/invitations/fields   /user/invitations/fields
│   ├── 我的社交圈   user/social-circles       /user/social-circles
│   ├── 宾客名单     user/invitations/lists    /user/invitations/lists
│   ├── 批量生成     user/invitations/jobs     /user/invitations/jobs
│   └── 回收站       user/recycle              /user/recycle
├── 评价与反馈 [feedback]
│   ├── 我的评价     user/reviews              /user/reviews
│   └── 我的反馈     user/complaints           /user/complaints     角标 feedbackPending
├── 消息中心 [message]
│   ├── 通知公告     user/notices              /user/notices        角标 noticeUnread
│   └── 业务消息     user/messages             /user/messages       角标 messagePending
└── 个人中心 [personal]
    ├── 我的钱包     user/wallet               /user/wallet
    ├── 优惠与权益   user/coupons              /user/coupons
    ├── 入驻申请     user/apply                /user/apply
    └── 账户详情     account/profile-user      /account/profile
```

**与 Web 端的两处历史差异（保留，不做强行统一）**
- 「我的反馈」：Web 端 ID/路由 = `user/feedback`；运营端 = `user/complaints`。
- 「账户详情」：Web 端 = `/user/account`；运营端 = `account/profile`（跨层复用，靠 `-user` 后缀保证 ID 唯一）。

### 4.3 运营端 · 服务商视角（layer=provider · 26 项）

```
服务商中心（层根 sp/center · home=/sp/studio）
├── （无分组·层内首页）
│   └── 我的工作台   sp/studio                 /sp/studio
├── 订单履约 [orderfulfill]
│   ├── 我的订单     sp/orders                 /sp/orders            角标 orders
│   └── 档期管理     sp/schedule               /sp/schedule
├── 服务与内容 [servicecontent]
│   ├── 我的客户     sp/clients                /sp/clients
│   ├── 模板管理     sp/templates              /sp/templates         角标 templates
│   └── 服务管理     sp/services               /sp/services
├── 请柬事务中心 [invitation]
│   ├── 我的图库     sp/gallery                /sp/gallery
│   ├── 我的请柬     sp/works                  /sp/works
│   ├── 名单模板     sp/invitations/fields     /sp/invitations/fields
│   ├── 宾客名单     sp/invitations/lists      /sp/invitations/lists
│   ├── 批量生成     sp/invitations/generate   /sp/invitations/generate
│   ├── 营销分组     sp/invitations/groups     /sp/invitations/groups
│   └── 回收站       sp/recycle                /sp/recycle
├── 资质中心 [qualification]
│   ├── 业务申请     sp/apply                  /sp/apply
│   ├── 资质管理     sp/qualification          /sp/qualification
│   └── 合同管理     sp/contract               /sp/contract
├── 财务中心 [finance]
│   ├── 账单明细     sp/income                 /sp/income
│   ├── 提现管理     sp/withdraw               /sp/withdraw          角标 withdrawals
│   └── 我的钱包     sp/wallet                 /sp/wallet
├── 评价与反馈 [feedback]
│   ├── 我的评价     sp/feedback               /sp/feedback          [PERM feedback:own]
│   └── 意见反馈     sp/complaints             /sp/complaints        角标 feedback
├── 消息中心 [message]
│   ├── 通知公告     sp/notices                /sp/notices           角标 noticeUnread
│   └── 业务消息     sp/messages               /sp/messages          [PERM message:own] 角标 messagePending
└── 工作台设置 [teamsetting]
    ├── 团队管理     sp/team                   /sp/team              角标 joinPending  [写 PERM team:manage]
    ├── 员工角色     sp/roles                  /sp/roles
    └── 账户详情     account/profile-provider  /account/profile
```

**⚠️ 已落地的关键例外（照抄易错）**
> 服务商层**菜单 ID 前缀是 `sp/`，但服务端 API 前缀是 `api/provider/`**。
> 例：`sp/team` 的写操作实际走 `provider/team`；`accessControlProvider` 与 `teamManage.tsx` 均按 `provider/team` 判定。
> **新增服务商菜单时：`name` 用 `sp/*`，页面取数用 `provider/*`，两者不可混写。**

**门控**：`sp/*` → `ROLE(SERVICE_PROVIDER | ADMIN) || inLayer('PROVIDER')`。

### 4.4 运营端 · 代理商视角（layer=agent · 21 项）

```
代理商中心（层根 agent/center · home=/agent/dashboard）
├── 数据看板 [databoard]
│   └── 辖区经营概览   agent/dashboard         /agent/dashboard
├── 资源中心 [resourcecenter]
│   └── 我的图库       agent/gallery           /agent/gallery
├── 辖区服务商 [providersupervise]
│   ├── 辖区服务商     agent/providers         /agent/providers      角标 providerReview
│   ├── 入驻审批       agent/apply             /agent/apply          角标 onboarding
│   ├── 资质审核       agent/qualification     /agent/qualification  角标 qualification
│   └── 合同管理       agent/contract          /agent/contract
├── 内容审核 [contentreview]
│   ├── 模板审核       agent/template-review   /agent/template-review 角标 templateReview
│   └── 服务审核       agent/service-review    /agent/service-review  角标 serviceReview
├── 辖区运营 [regionops]
│   ├── 辖区用户       agent/users             /agent/users
│   ├── 辖区订单       agent/orders            /agent/orders
│   ├── 服务评价       agent/feedback          /agent/feedback       [PERM feedback:agent]
│   └── 意见反馈       agent/complaints        /agent/complaints     角标 agentComplaints
├── 招商拓展 [recruit]
│   ├── 招商申请       agent/invest            /agent/invest         角标 investPending
│   └── 意向池         agent/pool              /agent/pool
├── 财务中心 [finance]
│   ├── 结算总览       agent/settle            /agent/settle
│   └── 提现初审       agent/withdraw-review   /agent/withdraw-review 角标 withdrawReview
├── 消息中心 [message]
│   ├── 通知公告       agent/notices           /agent/notices        角标 noticeUnread
│   └── 业务消息       agent/messages          /agent/messages       [PERM message:agent] 角标 agentMessages
└── 工作台设置 [teamsetting]
    ├── 团队管理       agent/team              /agent/team           角标 joinPending [写 PERM team:manage]
    ├── 员工角色       agent/roles             /agent/roles
    └── 账户详情       account/profile-agent   /account/profile
```

**门控**：`agent/*` → `ROLE(AGENT | ADMIN) || inLayer('AGENT')`。
**边界**：「提现初审」仅代表初审职责，不构成终审 / 出款权限；「入驻审批 / 资质审核」只能处理流程策略授权给代理商的节点。

### 4.5 管理总台（layer=console · 27 项）

```
管理总台（层根 admin/console · home=/admin/dashboard）
├── 总览与治理 [overview]
│   ├── 经营总览        admin/dashboard        /admin/dashboard      [PERM user:read]
│   ├── 代理商管理      admin/agents           /admin/agents         [PERM agent:manage]
│   └── 服务商管理      admin/provider-review  /admin/provider-review 角标 providerReview [PERM provider:review]
├── 内容审核 [contentreview]
│   ├── 模板审核        admin/templates        /admin/templates      角标 templates  [ROLE ADMIN]
│   ├── 服务审核        admin/service-review   /admin/service-review 角标 serviceReview
│   └── 作品审核        admin/work-review      /admin/work-review    角标 templateReview
├── 运营监管 [ops]
│   ├── 用户管理        admin/users            /admin/users          [PERM user:read/update/delete]
│   ├── 订单管理        admin/orders           /admin/orders         [PERM order:read]
│   └── 入驻审批        admin/qualifications   /admin/qualifications [ROLE ADMIN]
├── 招商拓展 [recruit]
│   ├── 招商申请        admin/invest           /admin/invest         角标 investPending
│   └── 意向池          admin/pool             /admin/pool
├── 财务中心 [finance]
│   ├── 钱包总览        admin/wallets          /admin/wallets        [PERM wallet:read]
│   ├── 提现审核        admin/withdrawals      /admin/withdrawals    角标 withdrawals [PERM wallet:manage]
│   ├── 结算总览        admin/settle           /admin/settle
│   └── 分账费率        admin/fee-config       /admin/fee-config
├── 合同中枢 [contract]
│   └── 平台合同管理    admin/contracts        /admin/contracts      [PERM contract:manage]
├── 评价与反馈 [feedback]
│   ├── 消息中心        admin/messages         /admin/messages       角标 messages [PERM message:read]
│   └── 评价与反馈中心  admin/feedback         /admin/feedback       角标 feedback [PERM feedback:read]
├── 系统设置 [system]
│   ├── 区域管理        admin/regions          /regions              [PERM region:read]
│   ├── 角色与权限      admin/roles            /admin/roles          [ROLE ADMIN]
│   ├── 账户详情        account/profile        /account/profile
│   ├── 系统设置        admin/settings         /admin/settings       [ROLE ADMIN]
│   ├── 字体管理        admin/fonts            /admin/fonts          [ROLE ADMIN]
│   ├── 占位符管理      admin/placeholders     /admin/placeholders   [ROLE ADMIN]
│   ├── 操作日志        admin/audit-logs       /admin/audit-logs     [ROLE ADMIN]
│   └── 红线词库        admin/redline-words    /admin/redline-words
└── 回收站 [recycle]
    └── 僵尸用户        admin/zombie-users     /admin/zombie-users   [PERM user:delete]
```

**门控补充**
- `admin/*` 未显式映射的资源**默认拒绝**（fail-closed），防止非管理角色误入。
- 「僵尸用户」仅在具备 `user:delete` 时可见（与「用户管理 · 删除」同源门控）。
- `admin/finance`（财务中心）为**无 `list` 的 ADMIN-only 占位资源**，不在侧栏渲染，仅用于角色层拦截，不得删除。

### 4.6 五棵树差异速览

| 维度 | Web 用户 | 运营端用户 | 服务商 | 代理商 | 管理总台 |
|---|---|---|---|---|---|
| 菜单项数 | 18 | 18 | 26 | 21 | 27 |
| 分组数 | 5 | 5 | 8（含 1 个无分组首页） | 9 | 9 |
| 视角产物 | 自有工作台 | ADMIN/AGENT 视察 | 自有 + ADMIN 视察 | 自有 + ADMIN 视察 | 平台治理 |
| 审批/审核入口 | 仅「入驻申请」发起 | 同左（只读观测） | 无对外审批（仅团队加入接收） | 入驻审批 / 资质审核 / 模板·服务审核 / 提现初审 | 入驻审批 + 全量内容审核 + 提现审核 |
| 财务 | 钱包 / 权益 | 钱包 / 权益 | 账单 / 提现 / 钱包 | 结算 / 提现初审 | 钱包 / 提现 / 结算 / 分账费率 |
| 数据来源 | `/api/user/*` 自作用域 | 同左 + `?subject=` | `/api/provider/*` | `/api/agent/*` | `/api/admin/*`、`/api/console/*` |

---

## 5. 权限编码规范（已落地，强制沿用）

### 5.1 编码格式

```
<域>:<动作>
```

- **两段**，用 **英文冒号** 分隔；**不用点分**，不加角色前缀，不加菜单名。
- 全小写英文；域为业务域 / 对象域，动作为谓词。
- 已投入使用的编码**永久稳定**；菜单改名不得导致权限编码变化。

✅ 正确：`user:read`、`provider:review`、`contract:manage`、`feedback:agent`、`team:manage`
❌ 错误：`provider.order.read`、`approval.case.read`、`PROVIDER_REVIEW`、`订单管理`

### 5.2 角色基线权限（服务端 `getAccess()`，不可在前端放宽）

| 角色 | 基线权限串 |
|---|---|
| `ADMIN` | `user:read` `user:update` `user:role` `user:delete` `provider:review` `agent:manage` `region:read` `wallet:read` `wallet:manage` `order:read` `feedback:read` `feedback:review` `message:read` `message:audit` `message:manage` `contract:manage` |
| `AGENT` | `user:read` `provider:review` `region:read` `feedback:read` `feedback:agent` `message:read` `message:agent` `message:manage` |
| `SERVICE_PROVIDER` | `feedback:read` `feedback:own` `message:read` `message:own` |
| `USER` | （空；自作用域资源由后端按 owner 强校验） |

### 5.3 员工岗位权限域（10 域 28 点，可选授予 → `funcPerms`）

| # | 域 | 权限点 |
|---|---|---|
| ① | 用户与账号 | `user:view` `user:edit` |
| ② | 入驻与服务商 | `provider:review` `provider:qualification` `provider:upgrade` |
| ③ | 服务与内容 | `template:publish` `content:offline` `template:review` `qualification:manage` |
| ④ | 订单与履约 | `order:view` `order:handle` `order:aftersale` |
| ⑤ | 财务 | `finance:view` `withdrawal:review` `withdrawal:operate` `finance:reconcile` |
| ⑥ | 优惠券与权益 | `coupon:config` `coupon:issue` `coupon:view` |
| ⑦ | 评价与申诉 | `feedback:handle` `appeal:arbitrate` |
| ⑧ | 消息与公告 | `announce:publish` `announce:review` `message:send` |
| ⑨ | 组织与系统 | `role:manage` `region:manage` `settings:manage` |
| ⑩ | 数据导出 | `data:export` |

**跨域补充**：`team:manage`（团队写操作；前端 `accessControlProvider` 与后端 `OrgAccessGuard` **同源判定**，改动必须两侧同步）。

**层可见域**：console=①~⑩ 全开；agent=隐藏③；provider=仅③④⑤⑦⑧⑩；user=无。

### 5.4 前端映射规则（`accessControlProvider.can()` 判定顺序）

1. **团队写操作特判**：`*.endsWith('/team')` + `create|edit|delete` → 层所有者放行，否则要求 `team:manage`。
2. **角色层显隐**：`canSeeByRole()` —— 系统级资源（`admin/fonts`、`admin/templates`、`admin/qualifications`、`admin/roles`、`admin/settings`、`admin/audit-logs`、`admin/placeholders`、`admin/console`、`admin/finance`）仅 `ADMIN`；`agent/*`、`sp/*` 按角色或成员关系。
3. **细粒度权限**：`permFor(resource, action)` 命中 → 按权限串判定（fail-closed）。
4. **兜底**：`admin/*` 未映射 → **拒绝**；其余（user/agent/sp/account）→ 放行，**数据权限由后端强制**。

### 5.5 新增权限编码流程（不得绕过）

1. 先查 §5.2 / §5.3，确认是否已有可复用编码（**优先复用，不新增**）。
2. 确需新增：命名遵循 `<域>:<动作>`，域尽量归入既有 10 域之一。
3. 三处同步：①服务端 `getAccess()` 基线或 `PERM_DOMAINS`；②`accessControlProvider.permFor()` 映射；③服务端对应 Controller 的守卫/拦截器。
4. 更新本文件 §5.2 / §5.3 表格。
5. **禁止**：以菜单名、路由或展示文案直接拼接权限编码。

---

## 6. 菜单稳定标识规范

### 6.1 菜单 ID 命名规则

```
<层前缀>/<业务标识>[/<子业务>]
```

| 层 | ID 前缀 | 路由前缀 | 服务端 API 前缀 |
|---|---|---|---|
| console | `admin/` | `/admin/*` | `api/admin/*` |
| agent | `agent/` | `/agent/*` | `api/agent/*` |
| provider | `sp/` | `/sp/*` | **`api/provider/*`（例外，见 4.3）** |
| user | `user/` | `/user/*` | `api/user/*` |
| 跨层公共 | `account/profile{-user|-provider|-agent}` | `/account/profile` | — |

**规则**
1. 全小写，仅用 `/` 分层，禁用点分、驼峰、下划线。
2. 层前缀不可省略，不可跨层复用（跨层同业务用后缀区分，如 `account/profile-user`）。
3. **ID 一旦注册即稳定**：改名只改 `meta.label` / i18n，不改 `name`。
4. **跨端同义菜单保持 ID 对齐**（Web 端 ↔ 运营端用户视角），例外项已在 4.2 列明并冻结。

### 6.2 分组键（`MenuGroupKey`）规则

- 分组键为**小写英文枚举**，新增需在 `MenuGroupKey` 联合类型、`GROUP_LABEL`、i18n `group.<key>` 三处同步。
- 分组顺序由 `GROUP_ORDER` 数组决定；**新增分组必须显式插入 `GROUP_ORDER` 指定位置**，否则会掉到末尾。
- 组内顺序 = `resources` 数组（Web 端为 `USER_CENTER_NAV`）声明顺序。
- **已有分组键不得改名**（改名会丢失用户 `localStorage['sider.fold.<view>']` 的折叠态并破坏三端对齐）。

现有分组键：`overview` `ops` `finance` `feedback` `system` `trade` `message` `personal` `resourcecenter` `invitationcenter` `databoard` `orderfulfill` `servicecontent` `qualification` `teamsetting` `providersupervise` `contentreview` `regionops` `recruit` `contract` `invitation` `recycle`。

### 6.3 角标（`BadgeKey`）规则

- 角标键声明在 `BadgeKey` 联合类型，数值由 `GET /api/console/badges` 按角色作用域下发。
- **语义硬约束**：角标只统计"**新增的待处理（pending）子集**"，绝不统计全表记录数。
- 折叠分组时，分组标题右侧汇总展示该组角标之和。

### 6.4 新增菜单 Checklist

- [ ] `resources.tsx`（运营端）或 `USER_CENTER_NAV`（Web 端）注册 `name` + `list` + `meta`
- [ ] `meta.layer` 正确；`meta.group` 已存在于 `GROUP_ORDER`
- [ ] 路由在 `App.tsx` 注册（Web 端挂 `/user` 下）
- [ ] 文案入 i18n（`menu.<name 斜杠转点>` / `group.<key>` / `userCenter.menu.*`），**6 语言含 RTL 全覆盖**
- [ ] 需要角标 → 新增 `BadgeKey` 并在服务端 badges 接口实现统计
- [ ] 需要权限 → 走 §5.5 流程，同步 `permFor()`
- [ ] 跨端同义项 → 同步 Web 端 ↔ 运营端用户视角
- [ ] `pnpm typecheck` + `build` 通过

### 6.5 修改 / 下线菜单（不破坏性）

| 操作 | 允许 | 兼容方案 |
|---|---|---|
| 改展示名 | ✅ | 只改 `meta.label` + i18n；`name` 不变 |
| 改图标 / 顺序 | ✅ | 调数组位置或 `GROUP_ORDER` |
| 调整分组归属 | ✅ | 改 `meta.group`；确保目标分组键已存在 |
| 改菜单 ID | ⚠️ 原则上禁止 | 确需时：保留旧 ID 为别名 + 旧路由 301 重定向 + 灰度一个版本 |
| 下线菜单 | ⚠️ 需评估 | 先移除侧栏（`visible=false` 语义），保留路由与 API 一个版本，再清理 |
| 改权限编码 | ⚠️ 原则上禁止 | 确需时：新旧编码并存，服务端同时接受，观察一个版本后摘除旧值 |

---

## 7. 命名与术语约定

| 术语 | 含义 | 本项目现状用法 |
|---|---|---|
| 申请 | 用户/组织发起业务请求 | 入驻申请、业务申请、招商申请 |
| 审批 | 有权限者对申请作决策 | 入驻审批、提现初审 |
| 审核 | 核验材料/资质/内容/服务 | 模板审核、服务审核、作品审核、资质审核 |
| 管理 | 维护、查询、处置既有对象 | 用户管理、订单管理、合同管理、资质管理 |
| 资质管理 | **已生效**资质的维护 | 区别于「业务申请」发起新请求 |

**保留既有命名（不按 V1 重命名）**：交易中心、请柬事务中心、个人中心、财务中心、工作台设置、评价与反馈、消息中心、回收站、僵尸用户。
> 理由：这些名称已固化在 `GROUP_LABEL`、i18n 六语言包、E2E 脚本与三端对齐工作中；纯文案重命名收益低、回归成本高。若确需更名，按 §6.5 走"只改 `meta.label`"路径，ID 与分组键不变。

**术语一致性红线**：同一业务对象在同一棵树内不得出现两个同义入口（如"我的申请"与"业务申请"并存）。

---

## 8. 与审批流程的边界

- 菜单**只承担导航**，不定义审批状态与生效规则。
- 统一审批状态机在共享内核 `packages/qualification` + 服务端 `apps/server/src/qualification/`（S1–S5 事务、补偿、幂等重试、超时扫描），**不在菜单层实现**。
- 当前落地的申请类型：`QualificationApplication.kind` = `provider` \| `agent`（两阶段：初审 → 补资料 → 终审）；另有「加入团队」申请（`team/join-applications`）。
- 审批入口现状是**按层分散**（`user/apply` → `agent/apply` / `agent/qualification` → `admin/qualifications`），非单一「审批中心」分组。**是否收敛为统一审批中心属架构决策，不在本轮菜单标准化范围内（见 §10 待确认项）。**

---

## 9. 验收清单

- [ ] 5 棵菜单树与本文 §4 完全一致（名称、分组、顺序、ID、路由）。
- [ ] Web 端用户视角 ↔ 运营端用户视角逐项对齐，例外项（我的反馈 / 账户详情）已冻结且无新增例外。
- [ ] 所有菜单 ID 遵循 `<层前缀>/<业务>` 小写斜杠命名。
- [ ] 所有权限编码遵循 `<域>:<动作>`，无点分三段式残留。
- [ ] 新增菜单已同步 6 语言 i18n（含 RTL）。
- [ ] `admin/*` 未映射资源保持 fail-closed。
- [ ] 页面直达 / 手工构造路由仍被后端鉴权拦截。
- [ ] 菜单隐藏后，后端仍能阻止未授权 API 调用。
- [ ] 角标只统计待处理子集，不统计全表。
- [ ] 服务商层 `sp/*`（ID）与 `provider/*`（API）未混写。
- [ ] `pnpm typecheck` + `build` + 菜单可达性 E2E 通过。

---

## 10. 待确认项（需产品 / 架构拍板，本轮不做）

| # | 事项 | 现状 | 可选方案 | 影响面 |
|---|---|---|---|---|
| Q1 | 「僵尸用户」是否更名 | ID `admin/zombie-users`、路由 `/admin/zombie-users`、分组 `recycle` 已固化 | 仅改 `meta.label` →「异常账号治理」，ID 不动 | 低（E2E 脚本 + docs 引用需同步） |
| Q2 | 是否收敛为统一「审批中心」分组 | 现状按层分散 + 共享内核统一状态机 | 保持现状 / 新增 `approval` 分组聚合 | 高（涉流程与权限重构） |
| Q3 | 服务商 ID 前缀 `sp/` vs API `provider/` | 已固化，代码注释标为已知坑 | 保持 + 在 `meta` 增加 `api` 字段显式声明 / 全面改前缀 | 高（改前缀破坏既有代码与深链） |
| Q4 | 批量生成路由命名 | 用户端 `jobs` / 服务商端 `generate` | 统一为 `jobs` + 旧路径重定向 | 中（深链 + 书签） |
| Q5 | 新增权限域（`application:*` / `service:*` / `settle:*` / `workflow:*`） | 尚无对应编码 | 新增域并同步三处 | 中 |
| Q6 | 「我的反馈」ID 统一 | Web `user/feedback` vs 运营端 `user/complaints` | 保持 / 统一为 `complaints` | 低 |
| Q7 | 申请类型扩展（`SERVICE_DELEGATION` 等） | 仅 `provider` \| `agent` + 团队加入 | 扩展 `kind` 枚举 | 中 |
| Q8 | `admin/finance` 无 `list` 占位资源 | 侧栏不可见，仅用于 ADMIN 门控 | 保留 / 移除 | 低 |
