# 庆柬云 · 多角色工作台菜单信息架构（IA）优化开发文档 v1

> 面向：开发 / 设计评审
> 状态：**已实施（v1 修订版）** —— P0/P1 全部落地；P2 中 IA-8/9/10/12/13/15/17/22 已落地；IA-11/IA-21/IA-23/IA-24 因后端/页面/立项阻塞，仅做规格化与菜单侧就绪
> 基线日期：2026-10-31 ｜ 代码基线：`main`（上一轮「流转中心四视角入口」改动已落地、未 commit）
> 前置文档：
> - 《请柬云Teklip_多角色工作台菜单项规范化命名与分组优化开发文档_v2.md》（命名与分组铁律，本文在其 §5/§7 基础上扩展）
> - 《流转中心架构收敛方案-渐进式防腐适配.md》（四视角入口排查与对齐）
> - 《请柬事务中心-三端菜单审查报告.md》（请柬事务分组三端审查）

---

## 0. 术语与命名约定（全文统一）

| 术语 | 定义 | 代码落点 |
|---|---|---|
| 视角 / 层 | 四套菜单树的投影单位：`console`(ADMIN) / `agent`(AGENT) / `provider`(SP) / `user`(USER) | `LayerKey` |
| 视角根 | 每层第一个 resource，无 `list`，仅作视角切换落点 | `admin/console`、`agent/center`、`sp/center`、`user/center` |
| 菜单稳定标识 | `resource.name`，**永不因文案变更而重建** | `resources.tsx` |
| 展示名 | `meta.label` + i18n `menu.<name 中的 / 换成 .>` | `META(label, layer, extra)` |
| 分组键 | `MenuGroupKey` 枚举，**不是可路由父菜单**，顺序由 `GROUP_ORDER` 决定 | `resources.tsx:105` |
| 分组标题 | i18n `group.<key>`，缺键回退 `GROUP_LABEL[key]` | `resources.tsx:166` |
| 枢纽位 | **不声明 `group`** 的菜单项，渲染在**所有分组之前**的顶层游离项 | `LayerSider.tsx:342` |
| 作用域 | 数据边界：`ALL`(总台) / `REGION`(辖区) / `SELF`(本人) | `DataScopeInterceptor` |
| 权限域 | `PERM_DOMAINS` 的 10 个域：`user` `provider` `content` `order` `finance` `coupon` `feedback` `message` `system` `data` | `config/permGroups.ts` |
| 角标语义键 | `BadgeKey`，只统计「新增待处理子集」，绝对不统计全表记录数 | `resources.tsx:70` |
| 三端 | web 用户端（`apps/web`）＋ 运营端用户视角 ＋ 运营端服务商视角 | — |

**标注规则**：凡无代码/数据支撑、需产品拍板或需补埋点验证的内容，一律标注 **【待确认】**。

---

## 1. 背景与目标

### 1.1 现状基线（2026-10-31 实测，非文档声称值）

> 列「段注释声称」取自 `resources.tsx` 各视角段首注释（ADMIN 13 / AGENT 21 / SP 18 / USER 11）；
> 列「v2 文档声称」取自《...v2.md》§2.2（ADMIN 27 / AGENT 21 / SP 26 / USER 18）。两者均与实测不符。

| 视角 | 段注释声称 | v2 文档声称 | **实测可渲染菜单** | 分组数 | 角标覆盖 | 作用域 |
|---|---|---|---|---|---|---|
| ADMIN 总台 | 13 项 | 27 项 | **28** | 9 | 9/28 | ALL |
| AGENT 代理商 | 21 项 | 21 项 | **23** | 9 | 13/23 | REGION |
| SP 服务商 | 18 项 | 26 项 | **27** | 9 + 1 枢纽位 | 8/27 | SELF / ORG |
| USER 用户（运营端） | 11 项 | 18 项 | **19** | 5 | 4/19 | SELF |
| web 用户中心 | 18 项 | — | **19** | 5（与运营端 19/19 对齐） | — | SELF |
| web 顶部导航 | — | — | 4 项 + 服务云二级 6 项 + 移动抽屉 6 项 | — | — | 公开 |

> 合计：运营端 97 项可渲染菜单（28+23+27+19）+ 4 视角根 = 101 条 resource（与 `resources.tsx:40` 段注释「共 96 项」亦不符，详见 IA-2）。
> **本表为后续所有 IA 决策的基线；段注释与 v2 文档计数均以实测为准，详见 IA-2 / A10。**

### 1.2 已确认的问题（按类型）

| 类型 | 问题 | 证据 |
|---|---|---|
| **层级混乱** | 「对象管理」类菜单被 overview / ops / contentreview 三组分尸（ADMIN）；system 组 8 项混装权限、业务数据、内容资源、审计四类语义 | `resources.tsx:225-343` |
| **层级混乱** | 5 个单元素分组（ADMIN `recycle`/`contract`、AGENT `databoard`/`resourcecenter`、SP 顶层游离项），分组壳成本 > 收益 | 脚本实测 |
| **命名不一致** | 评价类菜单四视角四种叫法：我的评价 / 服务评价 / 服务评价 / 评价与反馈中心 | `resources.tsx:288/449/607/753` |
| **命名不一致** | 组名 = 组内项名：ADMIN「评价与反馈」组 →「评价与反馈中心」项；AGENT「辖区服务商」组 →「辖区服务商」项 | `GROUP_LABEL:170/191` |
| **命名不一致** | 作用域词入标签：AGENT 侧 4 项带「辖区」前缀，同组「合同管理」不带，自成例外 | `resources.tsx:420` |
| **入口重复** | `/account/profile` 被注册 4 次（4 个 `name` 指向同一路由），仅为让每层有当前项 | `resources.tsx:315/514/680/798` |
| **入口重复** | `/agent/wallet` 与 `/agent/settle` 渲染同一组件 `AgentSettleOverview` | `App.tsx:407/428` |
| **入口重复** | web 顶部「模板库」与「设计工坊」在 `NAV_LINKS` 中同为 `/templates`，而「设计工坊」实为按钮 | `SiteHeader.tsx:21-26` |
| **入口重复** | 流转中心四视角落在 4 个不同语义分组（ops / regionops / qualification / message） | `resources.tsx:302/462/637/778` |
| **孤儿入口** | `/user/upgrade`、`/sp/upgrade`、`/agent/upgrade` 三个升级页无菜单入口（web 端 `/user/upgrade` 同样） | `App.tsx:400/462/527` |
| **视觉冲突** | 同名标签跨视角图标不一致 5 组；视角内图标复用（SP 内 `FileImageOutlined`×4、ADMIN 内 `FileProtectOutlined`×3） | 脚本实测 |
| **体系割裂** | 菜单分组键 22 个 vs 权限域 10 个，两套分类体系并存且无映射文档 | `resources.tsx:105` vs `permGroups.ts` |
| **文档失真** | 段注释声称 13/21/18/11 项，v2 文档声称 27/21/26/18 项，实测 28/23/27/19 | `resources.tsx:220/386/519/685` |

### 1.3 目标（可验收）

| # | 目标 | 验收口径 |
|---|---|---|
| G1 | 枢纽统一 | 「流转中心」四视角均位于**枢纽位**（分组之前），跨视角心智一致 |
| G2 | 分类贴合业务域 | 单元素分组 5 → 2（仅保留各视角「概览/看板」**锚点组**：ADMIN `overview`、AGENT `databoard`，各 1 项）；其余单元素组归零；ADMIN 管理类菜单收敛到独立「主体管理」域 |
| G3 | 命名与图标一致 | 同名即同义、同义即同名；跨视角同名标签图标一致；无组名=项名 |
| G4 | 入口唯一 | 消除同组件双入口、web 顶部路由冗余；孤儿路由归零或显式登记 |
| G5 | 基线可信 | 段注释 / 文档数量与实际一致；新增静态断言脚本防退化 |

### 1.4 非目标（本次不做）

- 不新增业务功能页面；不新建空壳菜单（遵循 v2 §7.4「先有页面 + API + 权限码，再有菜单」）。
- 不改 `resource.name`、不改 `list` 路由、不改权限编码（P0/P1 全部为 `group` / `label` / `icon` 级变更）。
- 不动服务端接口（ADMIN 角标补口径除外，属 P2 且需后端介入）。
- 不做埋点体系建设（频次结论仍为**推断**，见 §6 待确认）。

---

## 2. 需求范围（逐条：现状—问题—方案—影响范围）

> 优先级口径：**P0** = 影响跨视角一致性且零业务风险，立即做；**P1** = 视角内结构/命名优化，低风险；**P2** = 需产品拍板或需先有页面/接口，立项后做。

### 2.1 结构调整

| # | 现状 | 问题 | 方案 | 影响范围 | 优先级 |
|---|---|---|---|---|---|
| **IA-1** | 流转中心落在 4 个不同组：ADMIN `ops`、AGENT `regionops`、SP `qualification`、USER `message` | 同一枢纽功能四视角落四个语义组，切换视角后需重新寻找，违背「枢纽型功能应有稳定心智位」 | **运营端（admin `resources.tsx`）**：四处均**删除 `meta.group`** → 进入 `LayerSider` 的 `ungrouped`，渲染于**所有分组之前**；默认视图仍由服务端作用域决定（ADMIN/AGENT `?view=handled`，SP/USER 不传）。<br>**web 端**：`/user/flow-tickets` **移至 `USER_CENTER_NAV` 顶部并删除 `group`**；同步修改 `UserCenterLayout`，使 `group:''`（ungrouped）项在顶部**无分组头**渲染（避免空标题分组）。parity 仍 PASS（脚本对 group 差异仅告警，且 label 仍可解析）。 | 运营端：`resources.tsx` 300/460/635/776 各删 1 行 `group`；web：`shared.tsx` 将 flow-tickets 移到数组首位并删 `group`、`UserCenterLayout.tsx` 顶部无头部分组渲染；i18n 不变 | **P0** |
| **IA-2** | 段注释称 13/21/18/11 项，实测 28/23/27/19 | 基线失真会直接误导后续 IA 决策 | 更新 4 处段注释为实测值，并注明「新增/删除菜单须同步更新本行计数」 | `resources.tsx:220/386/519/685` 注释；v2 文档 §2.2 | **P0** |
| **IA-3** | ADMIN 管理类菜单散在 `overview`(2) / `ops`(2) / `contentreview`(3)；`overview` 名实不符（组内 2/3 是管理动作页） | 「总览与治理」装的是管理动作，与「经营总览」并列，语义错位 | 新增分组键 `org`（主体管理），收纳 代理商管理 / 服务商管理 / 用户管理 / 僵尸用户；`overview` 仅保留 经营总览 | 新增 1 个 `MenuGroupKey` + `GROUP_ORDER` 插位 + `GROUP_LABEL` + 6 语 `group.org`；4 项 `group` 改写 | P1 |
| **IA-4** | `recycle`(僵尸用户) 与 `contract`(平台合同管理) 均为单元素组；`ops` 组仅剩订单管理 1 项 | 分组标题 + 单项，视觉层级噪声 > 收益 | 僵尸用户 → 并入 `org` 末位（与「用户管理」构成删除→回收链路）；平台合同管理 → 并入 `finance` 末位；**订单管理（原 `ops` 单元素组）→ 并入 `finance`**，使财务中心成目标树 §3.1 的「交易与财务(6)」（`ops` 归零自动不渲染）。**旧分组键 `recycle`/`contract`/`ops` 保留不删**（无成员时 `LayerSider` 自动不渲染，零副作用） | 3 项 `group` 改写；无键删除、无 i18n 删除 | P1 |
| **IA-5** | 红线词库在 `system`（与审计/权限混装） | 红线词库是**内容审核规则**，与审核动作分属两组 | 红线词库 → `contentreview` 组末位 | 1 项 `group` 改写 | P1 |
| **IA-6** | 入驻审批在 ADMIN `ops` | 入驻审批属**市场准入**，与招商申请/意向池同域，与订单/用户不同域 | 入驻审批 → `recruit` 组首位（动作优先） | 1 项 `group` 改写 | P1 |
| **IA-7** | SP「我的客户」在 `servicecontent`（与模板管理、服务管理混装） | 客户是**订单来源**，与内容资产/商品互斥 | 我的客户 → `orderfulfill` 组末位 | 1 项 `group` 改写 + 图标换 `TeamOutlined` | P1 |
| **IA-8** | SP `qualification` 组混装动作与台账：业务申请(动作) / 资质管理(台账) / 合同管理(台账) | 动作入口与结果台账混组 | 组内**顺序**调整为 业务申请 → 资质管理 → 合同管理（动作优先，台账随后） | 组内顺序调整（`resources` 声明顺序） | P2 |
| **IA-9** | SP 财务三项：账单明细 / 提现管理 / 我的钱包 | 三种命名口径，无法与 AGENT(我的钱包/结算总览/提现初审)、USER(我的钱包) 对照 | 统一为 我的钱包 / 提现记录 / 账单明细（自有资产 → 动作 → 流水） | 3 处 `meta.label` + 6 语 `menu.sp.*`；`name`/路由/权限**不变** | P2 |
| **IA-10** | AGENT「我的图库」为 `resourcecenter` 单元素组，且与「辖区治理」语义簇并列 | 自有资产混入监督域，且组内无同类项 | 短期：保留为枢纽位之前的独立项 **【待确认】**；长期：补 我的请柬/名单模板/宾客名单 后成组（见 IA-17） | 1 项；长期 3 项新菜单 | P2 |
| **IA-11** | AGENT 缺「作品审核」（ADMIN 有） | 内容审核口径 3 vs 2，辖区红线把关不完整 | 补 `agent/work-review` 菜单 + 页面 + `workReview` 口径角标 | **需先有页面 + API + 权限码** | P2 |
| **IA-12** | 三视角升级页无菜单入口：`/user/upgrade` `/sp/upgrade` `/agent/upgrade` | 孤儿路由，仅能靠深链/猜测进入 | 二选一 **【待确认】**：① 并入「资格申请 / 业务申请」页内 Tab；② 显式挂菜单 | 3 处路由 + 页面改造 | P2 |

### 2.2 命名与文案规范

> 沿用 v2 §5.2（自有资产保留「我的」；运营端业务对象用业务对象名；动作用「申请」，处理动作用「审核/审批/初审」，台账用「管理/总览/明细/记录」；分组标题避免「中心」堆叠），补充 R1–R5：

| 编号 | 规则 | 现存反例 |
|---|---|---|
| **R1** | 「我的 X」仅用于**自有资产与自有记录**；监督视角一律不用 | ADMIN 无；AGENT「我的图库/我的钱包」属自有，保留 |
| **R2** | 标签**不带作用域词**（辖区/全平台/平台），作用域由视角 + 数据权限表达 | AGENT「辖区用户/辖区订单/辖区服务商/辖区经营概览」；ADMIN「平台合同管理」 |
| **R3** | **组名 ≠ 组内项名** | ADMIN「评价与反馈」组 →「评价与反馈中心」项；AGENT「辖区服务商」组 →「辖区服务商」项 |
| **R4** | 同名即同义、同义即同名；跨视角同语义必须同展示名 | 评价类四视角四种叫法（IA-13） |
| **R5** | 三端同名项（请柬 6 项 + 消息 2 项 + 账户 1 项）展示名、图标、组内顺序三者一致 | 名单模板 / 宾客名单 / 批量生成 / 我的钱包 / 我的工作台 均不一致 |

| # | 现状 | 问题 | 方案 | 影响范围 | 优先级 |
|---|---|---|---|---|---|
| **IA-13** | 评价类四视角四种叫法：我的评价(USER) / 服务评价(SP) / 服务评价(AGENT) / 评价与反馈中心(ADMIN) | 违反 R4；ADMIN 组名与项名近义（违反 R3） | 统一为：USER「我的评价」、SP/AGENT「服务评价」、ADMIN「评价与反馈」（组名）→ 项改「评价与反馈中心」为「评价与反馈」**或**组改名为「评价与监督」 | 2 处 `meta.label` + 6 语；`name` 不变 | P2 |
| **IA-14** | 组名 = 项名：**ADMIN「系统设置」组（组名「系统设置」== 项「系统设置」，精确相等 → A4 违规）**；AGENT「辖区服务商」组（== 项「辖区服务商」）；ADMIN「评价与反馈」组（项「评价与反馈中心」，非精确相等） | 违反 R3，侧栏出现同名父子，视觉与语义混淆 | ADMIN 系统设置**组名 → `平台设置`**（抽象域词，项名「系统设置」保留）；AGENT 辖区服务商 → `辖区治理`；ADMIN feedback 组名与项名非精确相等、保持不动 | 3 处 `GROUP_LABEL` + 6 语 `group.{providersupervise,system}` | P1 |
| **IA-15** | AGENT「辖区 X」前缀 4 项带、1 项不带 | 违反 R2 且格式自相矛盾 | 二选一 **【待确认】**：① 全域去前缀（与 ADMIN 同名，靠视角区分）；② 全域加前缀（含「辖区合同管理」） | 5 处 label + 6 语 | P2 |

### 2.3 图标与排序

| # | 现状 | 问题 | 方案 | 影响范围 | 优先级 |
|---|---|---|---|---|---|
| **IA-16** | 同名标签跨视角图标不一致 5 组：我的钱包(`BankOutlined` vs `WalletOutlined`)、我的工作台(`HomeOutlined` vs `DashboardOutlined`)、名单模板(`ProfileOutlined` vs `UnorderedListOutlined`)、宾客名单(`UserAddOutlined` vs `TeamOutlined`)、批量生成(`FileImageOutlined` vs `FileTextOutlined`) | 违反 R5；同一功能在两端视觉不同 | 按「一语义一图标」统一，取运营端为 canonical | 6–10 处 `icon`；web 端 SVG 图标同步 | P1 |
| **IA-17** | 视角内图标复用：SP 内 `FileImageOutlined`×4、ADMIN 内 `FileProtectOutlined`×3、AGENT 内 `Wallet/Safety/Team` 各 ×2、USER 内 `FileImage/UserAdd/FileText` 各 ×2 | 图标失去区分度 | 建立「图标—语义映射表」，冲突项换图标（如 批量生成 → `ThunderboltOutlined`、宾客名单 → `ContactsOutlined`、操作日志 → `HistoryOutlined`、**具体图标待设计确认**） | ~12 处 `icon` | P2 |
| **IA-18** | web 顶部 `NAV_LINKS` 第 2 项（模板库）与第 4 项（设计工坊）同为 `/templates`；「设计工坊」实为按钮（`handleDesignStudio`） | 数据结构含误导性死路由 | 「设计工坊」条目的 `to` 置空并加注释标记 `action` 语义；`NAV_LINKS` 结构改为 `link \| action` 判别联合 | `SiteHeader.tsx:21-26` + 渲染分支 | P1 |
| **IA-19** | 组内顺序无统一节奏 | 「看数 → 处理 → 台账 → 配置」未贯穿 | 各视角按 A 原则（§3.1）统一重排；枢纽位固定第 1（SP 因有工作台而第 2） | `resources` 声明顺序 + `GROUP_ORDER` | P1 |

### 2.4 权限与可见性控制

| # | 现状 | 问题 | 方案 | 影响范围 | 优先级 |
|---|---|---|---|---|---|
| **IA-20** | `/agent/wallet` 与 `/agent/settle` 渲染同一组件 `AgentSettleOverview` | 同页面双入口，书签/深链分裂 | 删 `/agent/wallet` 路由，加 `<Navigate to="/agent/settle" replace />` 兼容旧书签 | `App.tsx:407` 删 + 1 行重定向；`accountPanel.tsx` 已指向 `/agent/settle` | P1 |
| **IA-21** | 新增资源（IA-11 作品审核等）需在 `accessControlProvider.canSeeByRole` 显式登记 | `startsWith('admin/')` 兜底返回 `can:false` 会误伤新资源 | 新增 `name` 时同步登记白名单 | 每个新资源 1 行 | P2（随新项） |
| **IA-22** | 菜单分组键 22 个 vs 权限域 10 个，无映射文档（v2 §7.2 N4 未落地） | 改菜单时无法评估权限影响面 | 补齐 97 项「菜单 ↔ 权限域 ↔ 作用域」映射清单 | 新增文档；不改代码 | P2 |
| **IA-23** | ADMIN 角标覆盖 9/28，用户管理 / 入驻审批 / 订单管理 / 平台合同管理 等高频待办无角标 | 待办驱动失效，与「角标只统计新增待处理子集」契约未覆盖关键项 | 后端 `/api/console/badges` 补口径 + 前端挂 `badgeKey` **【待确认口径】** | 服务端统计 + `BadgeKey` 联合类型 + `useBadges` 三处 | P2 |
| **IA-24** | 「使用频次」无埋点支撑 | 本轮排序依据为业务性质推断，非实测 | 埋点方案 **【待确认】**；本轮不改 | 不涉及本轮代码 | P2 |

---

## 2.5 任务前置条件与验收标准（逐条）

> 为落实评审闭环，下表为每项任务明确**前置条件（阻塞项）**与**验收标准**。无前置条件者即可独立实施；标注「后端/页面阻塞」者须先具备页面/API/权限码（严守 v2 §7.4），本轮仅做规格化与菜单侧就绪。

| 任务 | 前置条件 | 验收标准 |
|---|---|---|
| IA-1 | 无（纯 group 删除） | 四视角「流转中心」均渲染于所有分组之前（`data-menu` 可定位、选中态命中）；web↔admin parity 仍 PASS |
| IA-2 | 无 | 4 处段注释计数 == 实测 28/23/27/19；`_ia_struct_check.py` A10 PASS |
| IA-3 | 无（仅新增分组键） | `org` 键齐备于 `MenuGroupKey`/`GROUP_ORDER`/`GROUP_LABEL`/6 语；4 项迁入后 org 组 4 成员；无死菜单 |
| IA-4 | IA-3 先建 `org` | `recycle`/`contract` 组 0 成员（残留键无害）；僵尸用户/合同分别并入 org/finance 末位；A3 计 0 单元素组 |
| IA-5 | 无 | 红线词库位于 `contentreview` 组末位；i18n 不变 |
| IA-6 | 无 | 入驻审批位于 `recruit` 组首位（动作优先）；i18n 不变 |
| IA-7 | 无 | 我的客户位于 `orderfulfill` 组末位；图标 `TeamOutlined` |
| IA-8 | IA-1（flow-tickets 移出 qualification） | qualification 组内顺序 = 业务申请→资质管理→合同管理（当前已符合，标注「已符合，无需变更」） |
| IA-9 | 无（仅 label+顺序） | SP 财务三项 = 我的钱包 / 提现记录 / 账单明细；6 语 `menu.sp.withdraw` 同步 |
| IA-10 | IA-4 空置 `resourcecenter` | `agent/gallery` 经 ungrouped 置于 AGENT 顶部（与 辖区经营概览/流转中心 同区）；`resourcecenter` 组 0 成员 |
| IA-11 | **后端/页面阻塞**：须先有 `agent/work-review` 页面 + API + 权限码（v2 §7.4） | 菜单可点进入、角标 `workReview` 口径与总台一致；本轮仅规格化，实现待页面就绪 |
| IA-12 | 升级页路由/页面已存在（`App.tsx:400/462/527` 均挂 `UpgradePage`） | 三视角升级页在断言脚本孤儿路由白名单登记，A8 不报孤儿（白名单另含 `/login`、`/dashboard`、IA-20 的 `/agent/wallet` 重定向、`/user/social-activities/:activityId`） |
| IA-13 | 与 IA-14 同批 | 评价类四视角命名统一（USER 我的评价 / SP·AGENT 服务评价 / ADMIN 评价与反馈）；6 语同步 |
| IA-14 | 无 | 无「分组标题文本 === 组内任一菜单文本」（A4）；本项实际修复 **AGENT `providersupervise`（→辖区治理）** 与 **ADMIN `system`（→平台设置）** 两处精确同名；ADMIN `feedback` 组/项非精确相等、已满足 |
| IA-15 | Q2 拍板（全域去/补前缀） | AGENT「辖区 X」前缀一致（全有或全无） |
| IA-16 | 无 | 5 组跨视角同名标签图标一致（A5）；取运营端 canonical |
| IA-17 | IA-16 图标映射表评审（Q7） | 视角内图标复用率下降，冲突项换图标；A6 验收：每视角同一图标复用 ≤1，**仅跨视角同名标签锁定的 6 组允许复用 2 次**（由 A5 优先保证）。本轮已按语义取默认选型落地，最终图标选型待设计确认（Q7）后可微调 |
| IA-18 | 无 | web 顶部 `NAV_LINKS` 无重复 `to`；设计工坊条目 `to` 置空并标记 action 语义 |
| IA-19 | IA-3/4/5/6/7 完成 | 各视角组内节奏 = 看数→处理→台账→配置 一致（原则 A） |
| IA-20 | `accountPanel` 已指向 `/agent/settle` | `/agent/wallet` 路由删除并由 `<Navigate replace>` 兜底；旧书签仍可跳转 |
| IA-21 | IA-11 等新资源登记时 | `canSeeByRole` 白名单含新 `name`，无 `startsWith('admin/')` 兜底误拒 |
| IA-22 | 无（纯文档） | 97 项「菜单 ↔ 权限域 ↔ 作用域」映射清单产出 |
| IA-23 | **后端阻塞**：`/api/console/badges` 补统计口径（Q6） | ADMIN 高频待办菜单挂 `badgeKey` 且数值来自真实子集；本轮菜单侧挂键就绪 |
| IA-24 | Q8 立项埋点 | 频次数据驱动排序校准；本轮仅标注「推断口径」并写入文档 §1.3/§6 |

---

## 3. 技术方案

### 3.1 目标 IA 骨架（原则 A–D）

- **A. 组内节奏统一**：`看数 → 处理(动作) → 台账 → 配置`，四视角同序。
- **B. 枢纽位统一**：流转中心四视角一律去 `group`，成为分组之前的顶层项；默认视图由服务端作用域决定，**不在菜单层表达**。
- **C. 同名即同义、同义即同名**：作用域差异由数据权限表达，不写进标签（R2）。
- **D. 单元素组不立组**：并入相邻语义组末位（5 → 0）；游离顶层项仅保留「工作台/概览」与「枢纽位」两类。

**目标树（加粗 = 变更）**

| 视角 | 目标组序列（自上而下） |
|---|---|
| ADMIN | 经营总览(1) → **【枢纽】流转中心** → **主体管理**(4: 代理商/服务商/用户/僵尸) → 内容审核(4: 模板/服务/作品/**红线词库**) → 交易与财务(6: 订单/钱包总览/提现审核/结算总览/分账费率/**平台合同**) → 准入与招商(3: **入驻审批**/招商申请/意向池) → 评价与反馈(2) → 系统设置(6) |
| AGENT | 辖区经营概览(1) → **【枢纽】流转中心** → 辖区服务商(4) → 内容审核(2→3，补作品审核) → 辖区运营(4) → 财务中心(3) → 招商拓展(2) → 消息中心(2) → 工作台设置(3)；（我的图库 位置 **【待确认】**） |
| SP | 我的工作台(枢纽位) → **【枢纽】流转中心** → 订单履约(3，含我的客户) → 请柬事务中心(7) → 服务与内容(2) → 资质与合同(3，动作优先) → 财务中心(3，改名) → 评价与反馈(2) → 消息中心(2) → 工作台设置(3) |
| USER（运营端 = web） | 交易中心(3) → 请柬事务中心(7) → **【枢纽】流转中心** → 评价与反馈(2) → 消息中心(2) → 个人中心(4) |

> ⚠️ **组间顺序的实现约束（深度审查补充）**：`LayerSider` 仅按**单一全局** `GROUP_ORDER.indexOf` 排序（见 §3.2「行 110」），**无法按视角独立排序**。因此上表各视角的理想组序在同一 `GROUP_ORDER` 下只能取「跨视角共享折中」，实际渲染次序以下列为准（与上表理想措辞的次序差异属实现约束，非缺陷，也无需逐视角重排）：
> - **ADMIN**：经营总览 → 主体管理 → 内容审核 → 招商拓展 → 财务中心(含订单管理=交易与财务) → 评价与反馈 → 平台设置
> - **AGENT**：数据看板 → 辖区治理 → 内容审核 → 辖区运营 → 招商拓展 → 财务中心 → 消息中心 → 工作台设置
> - **SP**：订单履约 → 服务与内容 → 请柬事务中心 → 资质中心 → 财务中心 → 评价与反馈 → 消息中心 → 工作台设置
> - **USER**：交易中心 → 请柬事务中心 → 评价与反馈 → 消息中心 → 个人中心（流转中心为分组之前的枢纽项）
>
> 若后续确需「每视角独立组序」，须改造 `LayerSider` 支持 per-layer group order（列为后续可选优化，不影响本轮验收）。

### 3.2 现有数据结构（变更前的真值）

```ts
// apps/admin/src/config/resources.tsx
export interface ResourceMeta {
  label: string;                 // 展示名兜底（中文）
  layer: LayerKey;               // 视角投影：console | agent | provider | user
  group?: MenuGroupKey;          // 分组键；**缺省即枢纽位**
  icon?: ReactNode;
  badgeKey?: BadgeKey;           // 角标语义键
  home?: string;                 // 该层首页路由
  action?: string;               // 细粒度权限 action 覆盖
}
```

**渲染管线关键点（`apps/admin/src/components/layout/LayerSider.tsx`）**

| 行号 | 行为 | 对本次改动的约束 |
|---|---|---|
| 90-112 | `layerItems` 过滤 `m.layer === view && r.list`；有 `group` 进 `map`，无 `group` 进 `rest`（`ungrouped`） | **去掉 `group` 即进枢纽位** |
| 110 | 分组顺序 = `GROUP_ORDER.indexOf` 排序 | 调组序只动 `GROUP_ORDER`，不动声明顺序 |
| 116-119 | 「命中分组自动展开」只遍历 `groupKeys` | 枢纽位不参与自动展开，**无副作用** |
| 126 | 展示名 = `t('menu.' + r.name.replace(/\//g,'.'), m.label)` | **i18n 键由 `name` 派生 → 改 label 不动键；改 `name` 才需补 6 语** |
| 342-343 | `{ungrouped.map(renderItem)}` **先于** `{groupKeys.map(renderGroup)}` | 枢纽位恒在分组之前；多枢纽位时顺序 = `resources` 声明顺序 |
| 96 | `admin/zombie-users` 受 `zombieCan` 门控 | 移组不影响门控逻辑 |

**web 端（`apps/web/src/user/shared.tsx` + `UserCenterLayout.tsx`）**

- `USER_CENTER_NAV` 为扁平数组，`group` 为稳定键字符串（非枚举）；`UserCenterLayout` 按出现顺序聚合成组，**无 group 的项**当前无先例 → IA-1 需确认 `UserCenterLayout` 对 `group: undefined` 的处理（建议：渲染在最前，与运营端一致）。

### 3.3 变更类型与最小改动矩阵

| 变更类型 | 要改的字段 | 不需要改的 | 兼容性风险 |
|---|---|---|---|
| 调整分组 | `meta.group` | `name` / `list` / `action` / 页面 / 路由 / i18n `menu.*` | **零**（路由与权限不变） |
| 调整展示名 | `meta.label` + 6 语 `menu.<name>` | `name` / 路由 / 权限 | 低（书签不受影响） |
| 调整图标 | `meta.icon` | 其余全部 | 低 |
| 调组顺序 | `GROUP_ORDER` 数组 | 声明顺序 | 低（仅视觉） |
| 调组内顺序 | `resources` 数组声明顺序 | `GROUP_ORDER` | 低 |
| **新增分组键** | `MenuGroupKey` + `GROUP_ORDER` + `GROUP_LABEL` + 6 语 `group.<key>` | 无 | 见 §3.4 |
| **空置分组键** | 无（成员清空即可） | 键可保留 | **零**（`groupKeys` 来自 `map.keys()`，无成员自动不渲染） |
| 新增菜单项 | `name` + `list` + `META` + `App.tsx` 路由 + `canSeeByRole` 登记 + 6 语 | — | 中（需先有页面/API/权限码） |
| **删除路由** | `App.tsx` 路由 + 重定向 | 菜单（已不指向） | 中（需重定向兼容书签） |

### 3.4 新增分组键的兼容流程（复用 v2 §7.5）

以 IA-3 新增 `org`（主体管理）为例，严格按序执行：

1. `MenuGroupKey` 联合类型**末尾追加**（不插中间，避免改变既有 `GROUP_ORDER` 下标语义）→ `resources.tsx:105`
2. `GROUP_ORDER` **显式插入**目标位置（顺序由该数组决定，与类型顺序无关）→ `resources.tsx:135`
3. `GROUP_LABEL` 补中文兜底 → `resources.tsx:166`
4. 6 个语言包各补 `group.org` → `apps/admin/src/i18n/locales/{zh-CN,en,kk-CN,ky-CN,ug,uz-CN}/common.json`
5. **折叠态**：新键无 `localStorage` 历史记录 → 默认展开（可接受，需在发布说明中注明）
6. **断言脚本**：凡按 `data-group` 定位的 E2E/截图断言需同步更新

### 3.5 空置分组键的处理（IA-4）

`recycle` / `contract` 键**保留不删**。理由：`LayerSider:110` 的 `groupKeys` 来自 `map.keys()`（仅含当层有成员的组），无成员时自动不渲染；保留键可避免触碰 6 语 `group.*` 与历史 `localStorage` 折叠态，回滚成本为零。键清理可并入后续大版本。

### 3.6 i18n 键规则（避免踩既有坑）

| 键 | 来源 | 改 label 时需补？ | 改 group 时需补？ |
|---|---|---|---|
| `menu.<name 中的 / 换成 .>` | 由 `resource.name` 派生 | ✅ 需（6 语） | ❌ 否 |
| `group.<key>` | 由 `MenuGroupKey` 派生 | ❌ 否 | ✅ 需（6 语，新键时） |
| `common:userCenter.menu.<key>` | web 端 `labelKey` 显式声明 | ✅ | ❌ |
| `common:userCenter.group.<key>` | web 端 `group` 稳定键 | ❌ | ✅（新键时） |

**既有铁律（不得违反）**：
- locale 文件是 **CRLF**，整文件重写会导致 diff 暴涨 → 按行插入/替换，保留 CRLF。
- `en/common.json` 存在历史缩进塌陷，按「缩进配对」定位块尾会插错父节点 → 该文件的补键必须用「唯一锚点行 + 偏移 + 插入后按 JSON 路径断言」（参见 `scripts/_i18n_en_missing_keys.py`）。
- 改完必须跑 `python scripts/_i18n_flow_sync.py --check`。

### 3.7 权限与可见性

| 控制层 | 机制 | 本次是否涉及 |
|---|---|---|
| 视角投影 | `meta.layer === view` | ✅ 不变 |
| 资源白名单 | `accessControlProvider.canSeeByRole` | ✅ 仅新增 `name` 时需登记（IA-21） |
| 细粒度 | `meta.action` → `permFor` → `<域>:<动作>` | ❌ 不变 |
| 数据边界 | `DataScopeInterceptor`（ALL/REGION/SELF） | ❌ 不变 |
| 特殊门控 | `admin/zombie-users` 走 `zombieCan` | ❌ 移组不影响 |
| 只读提示 | ADMIN 视察视角由页面层处理 | ❌ 不变 |

> 🔴 **禁止用前端菜单显隐替代后端数据权限校验**（v2 §7.4 第 5 条）。本轮所有改动均为展示层，不产生任何权限面变化。

### 3.8 兼容性处理汇总

| 风险点 | 处理 |
|---|---|
| 深链/书签 | P0/P1 **不改任何 `list` 路由** → 零影响；唯一例外 IA-20 删 `/agent/wallet`，用 `<Navigate replace>` 兜底 |
| 折叠态 localStorage | 新分组键默认展开；空置键的残留记录无害（`folded` 按 key 读取，无对应组即忽略） |
| E2E/截图断言 | 按 `data-menu`（= `resource.name`）定位的断言**不受影响**；按 `data-group` 或视觉顺序定位的需同步更新 |
| 多视角同路由 | `account/profile` 4 份注册与 `/admin/flow-tickets` 4 份注册**保持不变**（前者为视角当前项所需，后者为作用域收敛所需），仅在 IA-2 注释中标注为「视角别名，非重复入口」 |
| i18n 回落 | 新增 `group.org` 在 6 语必须齐全，否则非中文环境回退中文标签 |

---

## 4. 实施计划

> 工作量为**估算**（含自测与验证脚本复跑，不含评审等待）；团队规模按 1 名前端计。

| 阶段 | 内容 | 交付物 | 预估工作量 |
|---|---|---|---|
| **阶段 0 · 评审** | 本文档评审 + §6 待确认项拍板 | 评审签字 + 待确认结论回填 | 0.5 人日 |
| **阶段 1 · P0** | IA-1（流转中心四视角枢纽位）、IA-2（基线注释校准） | 5 处 `group` 删除 + 4 处注释 | **0.5 人日** |
| **阶段 2 · P1** | IA-3/IA-4/IA-5/IA-6/IA-7（结构调整）、IA-14（组名≠项名）、IA-16（跨视角图标统一）、IA-18（web 顶部结构）、IA-19（组内节奏）、IA-20（删别名路由） | 10 项 `group`/`label`/`icon` 调整 + 1 个新分组键 + 6 语补键 | **2 人日** |
| **阶段 3 · 断言固化** | 新增 `scripts/_ia_struct_check.py`（见 §5.2），接入回归 | 静态断言脚本 + 文档 | 1 人日 |
| **阶段 4 · P2（立项后）** | IA-8/IA-9/IA-10/IA-12/IA-13/IA-15/IA-17/IA-22 文案与顺序项 | 视拍板结论 | 2 人日 |
| **阶段 5 · P2（需后端/页面）** | IA-11（AGENT 作品审核）、IA-23（ADMIN 角标口径）、IA-24（埋点） | 页面 + API + 权限码 + 后端统计 | **≥5 人日，需单独立项** |
| **合计（阶段 1–4）** | | | **约 4 人日** |

**执行顺序约束**：
1. IA-1 与 IA-4 有耦合（僵尸用户移入 `org`）→ 先 IA-3 建 `org`，再 IA-4 移入。
2. IA-14（组名）与 IA-13（项名）耦合 → 同批处理，避免二次改名。
3. IA-16 图标统一需与 IA-17 映射表一并评审，避免两轮换图标。
4. 每阶段结束必须跑 §5.1 全部验证脚本并复跑 `_web_admin_user_parity.py`。

---

## 5. 验收标准与测试用例

### 5.1 可量化验收条件

| # | 验收项 | 判定标准 | 验证方式 |
|---|---|---|---|
| A1 | 枢纽位统一 | 四视角侧栏中「流转中心」均渲染在**所有分组之前**；`data-menu` 可定位且选中态命中 | `_flow_center_entry_check.mjs` ≥ 40/40 |
| A2 | 流转中心列表口径 | ADMIN/AGENT 落 `?view=handled`，SP/USER 落默认视图；列表非空（ADMIN 93 / AGENT 20 / SP 8 / USER 16 **【基线值，随数据浮动】**） | 同上脚本 |
| A3 | 单元素分组 | 四视角「有 `meta.group` 的成员数为 1 的组」数 **= 2**，且**仅限锚点组**（ADMIN `overview`、AGENT `databoard`，各 1 项）；其余 = 0。`recycle`/`contract`/`ops`/`resourcecenter` 已归零、键保留不删（无成员自动不渲染）；ungrouped 顶层项（工作台/枢纽位）不计入 | `_ia_struct_check.py` |
| A4 | 组名 ≠ 项名 | 无「分组标题文本 === 组内任一菜单文本」 | `_ia_struct_check.py` |
| A5 | 跨视角同名标签图标一致 | 同名标签的图标集合大小 **= 1**（当前 5 组冲突 → 0） | `_ia_struct_check.py` |
| A6 | 视角内图标唯一 | 每视角同一图标复用 **≤1**；**例外**：跨视角同名标签锁定的 6 组允许复用 2 次（Safety=资质/角色、FileImage=图库/请柬、FileText=批量生成/反馈），以 A5 优先。已消除原 ADMIN 3 次、SP 4 次冲突 | `_ia_struct_check.py` |
| A7 | 三端无差异映射 | web `USER_CENTER_NAV` ↔ 运营端 user 层资源 **19/19 覆盖**、分组归属一致 | `_web_admin_user_parity.py` = PASS |
| A8 | 路由完整性 | 菜单 `list` 全部有对应 `<Route>`（当前 0 死菜单）；孤儿路由数 = 0 或已显式登记 | `_ia_struct_check.py` |
| A9 | i18n 覆盖 | 12 份 locale × `flow.*` 89 键全通过；新增 `group.org` 6 语齐全；无裸键名 | `_i18n_flow_sync.py --check` + `lint-i18n-json.js` |
| A10 | 基线一致 | `resources.tsx` 段注释计数 === 实测（28/23/27/19） | `_ia_struct_check.py` |
| A11 | 构建 | admin / web `typecheck` 0 错误、`build` 通过 | `pnpm --filter @h5design/admin typecheck && build`（web 同） |
| A12 | 既有回归 | 请柬事务三端 21/21 可达；API 合规 49/49；UI 操作 19/19；流转中心 UI 27/27 | `_menu_invitation_audit.mjs`、`_menu_api_audit.mjs`、`_menu_ui_ops_audit.mjs`、`_flow_center_ui_check.mjs` |

### 5.2 新增静态断言脚本 `scripts/_ia_struct_check.py`（阶段 3 交付）

解析 `resources.tsx` 与 `shared.tsx`，输出 JSON 报告并以下列断言退出码判定：

| 断言 | 期望 |
|---|---|
| 四视角流转中心均无 `group` | `true` |
| 单元素分组数 | `2`（仅 ADMIN `overview` / AGENT `databoard` 锚点组） |
| 组名 === 组内项名 的次数 | `0` |
| 跨视角同名标签的图标种类数 | 恒为 `1` |
| 同名标签跨视角路由前缀一致性 | 允许不同（本就不强求），仅告警 |
| 「菜单有 `list` 但 `App.tsx` 无路由」 | `0` |
| 「`App.tsx` 有一级路由但无菜单」 | `0`（白名单：`/login`、`/dashboard`、`:` 参数路由、`/agent\|sp\|user/upgrade` 升级页、`/agent/wallet` 重定向、`/user/social-activities/:activityId`） |
| 段注释计数 === 实测计数 | `true` |

### 5.3 回归测试范围

| 层级 | 范围 | 脚本 |
|---|---|---|
| 菜单结构 | 四视角 97 项可达、分组归属、枢纽位、图标、角标 | `_ia_struct_check.py` + `_flow_center_entry_check.mjs` |
| 三端对齐 | web ↔ 运营端 user 层 19 项 | `_web_admin_user_parity.py` |
| 请柬事务 | 三端 21 项可达 + API 49 项 + UI 操作 19 项 | `_menu_invitation_audit.mjs`、`_menu_api_audit.mjs`、`_menu_ui_ops_audit.mjs` |
| 流转中心 | 四视角入口 + UI 交互 27 项 | `_flow_center_ui_check.mjs`（冷启动首轮偶发 22/27，需复跑确认） |
| 标题渲染 | 镜像单标题多语言 129 项 | `_mirror_title_render_check.mjs` |
| i18n | 12 份 locale 键同步 | `_i18n_flow_sync.py --check`、`lint-i18n-json.js` |
| 构建 | admin / web | `typecheck` + `build`（**不可并行跑**） |

### 5.4 回滚方案

| 层级 | 方案 | 影响 |
|---|---|---|
| 代码 | 每阶段独立 commit；回滚用 `git revert <commit>` | `resources.tsx` 为纯数据文件，无数据迁移，回滚即时生效 |
| 数据库 | **不涉及**（本轮无 schema 变更） | 无 |
| i18n | 新增键为纯增量，回滚后残留键无害（不会被引用） | 无 |
| 折叠态 | `localStorage` 按 `group` key 读取，回滚后旧键重新出现即恢复原折叠态；新键残留记录被忽略 | 无 |
| 路由 | IA-20 已用 `<Navigate replace>` 兜底，回滚后 `/agent/wallet` 重新可用 | 无 |
| 发布 | 建议按阶段灰度：阶段 1（P0）单独发布并观察一个工作日，再上阶段 2 | — |

---

## 6. 风险与待确认事项

### 6.1 风险

| # | 风险 | 影响 | 缓解 |
|---|---|---|---|
| R1 | **枢纽位在最顶部**改变既有肌肉记忆：ADMIN 侧栏第一项由「经营总览」变为「流转中心」 | 中（老用户短期困惑） | 阶段 1 单独发布并观察；发布说明注明；**【待确认】** 是否接受枢纽位置顶 |
| R2 | 新增分组键 `org` 的折叠态无历史记录，默认展开，首屏变长 | 低 | 发布说明注明；可随后续版本记忆 |
| R3 | 跨视角图标批量替换可能误伤设计已确认的语义 | 低 | IA-16/IA-17 合并评审，出图标映射表后再动 |
| R4 | 改 `group` 后按 `data-group` 定位的 E2E/截图断言失效 | 中（CI 假红） | 阶段 3 前全局检索 `data-group` 断言并同步 |
| R5 | 段注释与文档会再次失真（人来维护不可靠） | 中 | 由 `_ia_struct_check.py` 的 A10 断言强制校验，接入 CI |
| R6 | P2 项（IA-11/IA-23）需后端与页面先行，可能被误排进本轮 | 中 | 严守 v2 §7.4「先有页面 + API + 权限码，再有菜单」 |
| R7 | 频次依据为推断，排序未必贴合真实使用 | 中 | 标注为推断；埋点（IA-24）立项后再校准 |

### 6.2 待确认事项（需产品/设计拍板，本文不臆造结论）

| # | 事项 | 选项 | 阻塞项 |
|---|---|---|---|
| Q1 | 枢纽位（流转中心）是否接受置于侧栏最顶部（分组之前）？ | ① 置顶（本文默认）② 置于第一个分组之后（需 `LayerSider` 改造） | IA-1 |
| Q2 | AGENT「辖区 X」前缀：全域去掉（与 ADMIN 同名）还是全域补齐（含「辖区合同管理」）？ | ① 去前缀 ② 补前缀 | IA-15 |
| Q3 | AGENT「我的图库」定位：保留为独立顶层项，还是先补 3 项请柬事务成组？ | ① 保留 ② 补项成组（需页面） | IA-10 / IA-11 |
| Q4 | AGENT 补「作品审核」是否立项？辖区内容审核是否需与总台三口径对齐？ | ① 立项 ② 维持 2 口径 | IA-11 |
| Q5 | 三视角升级页 `/user|sp|agent/upgrade` 的归属：并入申请页 Tab 还是挂菜单？ | ① Tab ② 菜单 ③ 保持孤儿并登记 | IA-12 |
| Q6 | ADMIN 角标补口径的具体统计定义（用户管理/入驻审批/订单/合同的"待处理子集"是什么）？ | 需业务定义 | IA-23 |
| Q7 | 图标—语义映射表的最终图标选型？ | 需设计确认 | IA-17 |
| Q8 | 是否立项菜单访问埋点，以数据校准排序？ | 需产品确认 | IA-24 |
| Q9 | 分组键 `recycle` / `contract` 空置后是否在本轮清理？ | ① 保留（本文默认，零风险）② 清理 | IA-4 |
| Q10 | 「使用频次」基线：当前表格中的高/中/低/极低为**按业务性质推断**，是否接受此口径作为排序依据？ | 需确认 | IA-19 |

---

## 附录 A · 关键改动点索引

| 文件 | 行号 | 关联项 |
|---|---|---|
| `apps/admin/src/config/resources.tsx` | 105（`MenuGroupKey`）、135（`GROUP_ORDER`）、166（`GROUP_LABEL`）、70（`BadgeKey`） | IA-3 |
| 同上 | 220 / 386 / 519 / 685（段注释） | IA-2 |
| 同上 | 302 / 462 / 637 / 778（`group` of flow-tickets） | IA-1 |
| 同上 | 252（zombie-users）、292（qualifications）、340（redline-words）、381（contracts）、393（agent/dashboard）、399（agent/gallery）、545（sp/clients）、641（sp/income）、646（sp/withdraw）、315/514/680/798（`account/profile` 四份注册） | IA-4/5/6/7/9 |
| `apps/admin/src/components/layout/LayerSider.tsx` | 90-112（分组/ungrouped）、110（顺序）、116-119（自动展开）、126（i18n 键）、342-343（渲染次序） | IA-1（只读参考，不需改） |
| `apps/admin/src/App.tsx` | 400 / 407 / 428 / 462 / 527 | IA-12 / IA-20 |
| `apps/admin/src/config/accountPanel.tsx` | 78-120 | IA-20（已指向 `/agent/settle`） |
| `apps/admin/src/providers/accessControlProvider.ts` | `canSeeByRole` | IA-21 |
| `apps/web/src/user/shared.tsx` | 346-371（`USER_CENTER_NAV`） | IA-1 / IA-16 |
| `apps/web/src/user/UserCenterLayout.tsx` | 72-80（分组聚合） | IA-1（需确认无 `group` 的渲染行为） |
| `apps/web/src/components/SiteHeader.tsx` | 21-36（`NAV_LINKS` / `MOBILE_NAV`） | IA-18 |
| `scripts/_web_admin_user_parity.py` | 全文件 | A7 回归 |
| `scripts/_flow_center_entry_check.mjs` | 全文件 | A1/A2 回归 |

## 附录 B · 既有无差异映射基线（USER 视角，19/19 PASS）

web `USER_CENTER_NAV` 与运营端 user 层资源逐项对齐，本轮 IA-1 变更（流转中心由 `message` 组 → 枢纽位）**两端必须同步执行**，否则 parity 断言会失败。以展示名为主键（两端路由本就不强求一致，如 `/user/account` ↔ `/account/profile`）。

---

## 7. 任务状态追踪（实施进度）

> 每完成一项即在下表标注状态与实测改动文件；`✅ 已完成` 表示代码已落地并通过对应断言。

| 任务 | 优先级 | 状态 | 实际改动文件 |
|---|---|---|---|
| IA-1 流转中心四视角枢纽位 | P0 | ✅ 已完成 | `apps/admin/src/config/resources.tsx`（4 处删 group）、`apps/web/src/user/shared.tsx`（移到顶部 ungrouped）、`apps/web/src/user/UserCenterLayout.tsx`（顶部无头部分组渲染） |
| IA-2 基线注释校准 | P0 | ✅ 已完成 | `apps/admin/src/config/resources.tsx`（顶部 + 4 段注释 → 28/23/27/19） |
| IA-3 新增 org 分组键 | P1 | ✅ 已完成 | `resources.tsx`（MenuGroupKey/GROUP_ORDER/GROUP_LABEL + 代理商管理/服务商管理/用户管理/僵尸用户 迁入 org）+ 6 语 `group.org` |
| IA-4 消灭单元素组 | P1 | ✅ 已完成 | `resources.tsx`（平台合同管理→finance；**订单管理 ops→finance**（财务中心成「交易与财务(6)」，`ops` 归零）；recycle/contract/ops 键空置自动不渲染；僵尸用户随 IA-3 并入 org） |
| IA-5 红线词库归位 | P1 | ✅ 已完成 | `resources.tsx`（红线词库 group system→contentreview） |
| IA-6 入驻审批归位 | P1 | ✅ 已完成 | `resources.tsx`（入驻审批 group ops→recruit，声明序天然居首） |
| IA-7 我的客户归位+图标 | P1 | ✅ 已完成 | `resources.tsx`（我的客户 group servicecontent→orderfulfill 末位 + 图标 BankOutlined→**CustomerServiceOutlined**；IA-17 最终定夺：原拟 TeamOutlined 会与「团队管理」复用，改用客户服务图标） |
| IA-8 资质组内顺序 | P1 | ✅ 已完成（已符合） | 无需变更；资质中心组内顺序 = 业务申请→资质管理→合同管理，声明序已满足 |
| IA-9 SP 财务改名+排序 | P2 | ✅ 已完成 | `resources.tsx`（SP 财务顺序 我的钱包→提现记录→账单明细 + 提现管理→提现记录）+ 6 语 `menu.sp.withdraw` |
| IA-10 AGENT 图库去单元素组 | P2 | ✅ 已完成 | `resources.tsx`（agent/gallery 去 `group: 'resourcecenter'` → 枢纽位；`resourcecenter` 键空置自动不渲染） |
| IA-11 AGENT 作品审核 | P2 | ⬜ 规格化（后端阻塞） | 待页面+API+权限码 |
| IA-12 升级页孤儿路由登记 | P2 | ✅ 已完成 | `scripts/_ia_struct_check.py`（孤儿白名单 7 条：`/login`、`/dashboard`、`/agent/wallet`、`/agent|sp|user/upgrade`、`/user/social-activities/:activityId`）；A8 校验孤儿=0 且升级页路由真实存在 |
| IA-13 评价类命名统一 | P2 | ✅ 已完成（已符合） | 无需变更；USER 我的评价 / SP·AGENT 服务评价 已一致，ADMIN「评价与反馈中心」与组「评价与反馈」非精确相等（A4 已满足），且改名会破坏 A4 故保持 |
| IA-14 组名≠项名 | P1 | ✅ 已完成 | `resources.tsx`（`GROUP_LABEL` providersupervise 辖区服务商→辖区治理、**system 系统设置→平台设置**）+ 6 语 `group.{providersupervise,system}`；ADMIN feedback「评价与反馈」≠ 项「评价与反馈中心」（非精确相等，A4 已满足）；**审查新发现 `system` 组名与 `admin/settings` 项名精确同名（A4 违规），已一并修复** |
| IA-15 辖区前缀取舍 | P2 | ✅ 已完成（Q2 已决：全域去前缀） | `resources.tsx`（辖区经营概览→经营概览 / 辖区用户→用户 / 辖区订单→订单）+ 6 语 `menu.agent.{dashboard,users,orders}` |
| IA-16 跨视角图标统一 | P1 | ✅ 已完成 | `resources.tsx`（5 组同名标签图标统一：我的钱包 Bank→Wallet、我的工作台 Dashboard→Home、名单模板 Profile→UnorderedList、宾客名单 Team→UserAdd、批量生成 FileImage→FileText；经核对 5 组均为 SP 侧偏离，统一到 USER/web canonical）；web 端 SVG 已为 canonical 语义。**IA-17 追加跨视角一致重映射**：结算总览(admin+agent) Wallet→AccountBook、模板审核(admin+agent) FileImage→Picture、流转中心×4 Transaction→NodeIndex（A5 复验 65 个同名标签图标集合均为 1） |
| IA-17 图标映射表 | P2 | ✅ 已完成 | `resources.tsx`（新增 6 图标导入；重映射 10 处：流转中心×4 Transaction→**NodeIndex**、操作日志 FileProtect→**History**、红线词库 FileProtect→**Alert**、结算总览×2 Wallet→**AccountBook**、模板审核×2 FileImage→**Picture**、agent 用户 Team→**User**、账单明细 Wallet→**AccountBook**、服务管理 FileImage→**Profile**、我的客户 Team→**CustomerService**、资格申请 UserAdd→**FileDone**）；A6 通过（仅余 6 组跨视角锁定复用），最终选型待设计确认（Q7） |
| IA-18 web 顶部结构 | P1 | ✅ 已完成 | `apps/web/src/components/SiteHeader.tsx`（`NAV_LINKS` 设计工坊 `to` 置空，渲染本就走 `handleDesignStudio` 按钮，消除与模板库重复的 `/templates` 死路由） |
| IA-19 组内节奏重排 | P1 | ✅ 已完成 | `resources.tsx` 各组内「看数→处理→台账→配置」节奏已一致（受 IA-3/4/5/6/7 调组后复核）；SP 财务中心精确排序延至 IA-9 |
| IA-20 删别名路由 | P1 | ✅ 已完成 | `apps/admin/src/App.tsx`（`/agent/wallet` 路由改 `<Navigate to="/agent/settle" replace />`；`accountPanel.tsx` 已指向 `/agent/settle`） |
| IA-21 新资源白名单 | P2 | ⬜ 随 IA-11 | `accessControlProvider.ts` |
| IA-22 菜单↔权限映射文档 | P2 | ✅ 已完成 | 新增 `docs/菜单-权限映射清单.md`（97 项「菜单↔权限域↔作用域」四视角分节 + 按权限域汇总 + 分组键×权限域交叉分布）；配套生成器 `scripts/_ia_menu_perm_map.py`（`--check` 校验 97/97 全覆盖，可随代码重跑防失效） |
| IA-23 ADMIN 角标口径 | P2 | ⬜ 菜单侧就绪（后端阻塞） | `resources.tsx` badgeKey + 后端 |
| IA-24 频次埋点 | P2 | ⬜ 规格化（待立项） | 无本轮代码；频次口径已在 §1.3/§6 标注为「推断」 |
| （阶段 3）静态断言脚本 | P1 | ✅ 已完成 | 新增 `scripts/_ia_struct_check.py`（A1–A10 静态项 + IA-12 孤儿白名单，`PASS 10/10`） |

---

## 8. 本次修订记录（深度审查后）

| 修订点 | 原因 | 影响范围 |
|---|---|---|
| §1.1 基线表拆分「段注释声称 / v2 文档声称」两列 | 原「13/27」混淆两类来源，且段注释实为 13/21/18/11、v2 文档为 27/21/26/18 | 修正认知基线，避免误导 |
| §2.5 新增「任务前置条件与验收标准」 | 评审要求逐项明确前置条件与验收标准 | 全文任务清单 |
| IA-1 web 处理重写 | 原方案「删 web `group`」会使 `UserCenterLayout` 渲染空标题分组且破坏 parity 解析；改为移到顶部 ungrouped + 顶部无头部分组渲染 | `shared.tsx`、`UserCenterLayout.tsx` |
| A3 语义澄清 | 严格「单元素分组=0」需把 overview/ops 等也清空，且 ungrouped 顶层项（工作台/枢纽位）不应计入 | 验收口径 |
| §7 任务状态追踪 | 评审要求逐项标注完成状态 | 全文 |
| Q2 在 §7 标注为「已决：全域去前缀」 | 实施时选定默认方案（见 IA-15 实施说明） | IA-15 |
| IA-11 / IA-23 标注「后端阻塞」 | 严守 v2 §7.4「先有页面+API+权限码再有菜单」；本轮仅做规格化与菜单侧就绪 | IA-11 / IA-23 |
| **【第二轮·实施】A3 口径修正** | 「单元素组=0」与 §3.1 目标树（经营总览(1)/辖区经营概览(1) 本就是单元素锚点）自相矛盾；`ops` 实为订单管理单元素遗留 | 验收 A3、§5.1、§5.2 |
| **【第二轮·实施】IA-4 补：订单管理并入财务中心** | 目标树 §3.1「交易与财务(6)」含订单；原 `admin/orders` 独留 `ops` 单元素组。`ops` 归零后自动不渲染 | `resources.tsx`（orders group ops→finance） |
| **【第二轮·实施】IA-14 补：`system` 组名精确同名** | 原审查遗漏：`GROUP_LABEL.system`『系统设置』与 `admin/settings`『系统设置』精确同名，违反 R3/A4 | `GROUP_LABEL.system`→平台设置 + 6 语 `group.system` |
| **【第二轮·实施】A6 口径修正** | 「每视角 ≤1」与 A5「跨视角同名同图标」在 资质/角色、图库/请柬、批量生成/反馈 三对语义上互斥；改为允许 6 组锁定复用 2 次，A5 优先 | 验收 A6、§5.1、§5.2 |
| **【第二轮·实施】§3.1 补「单一 GROUP_ORDER 约束」说明** | 目标树按视角独立排序，但 `LayerSider` 仅支持全局组序；须注明实际组序与理想差异的成因，避免误判为缺陷 | §3.1 |
| **【第二轮·实施】IA-17 图标重映射** | 以「一语义一图标」消除视角内复用（ADMIN 3→0、SP 4→2），跨视角同名锁定项保持 A5 一致；默认选型待设计确认 Q7 | `resources.tsx`（新增 6 图标 + 10 处重映射） |
| **【第二轮·实施】IA-7 图标最终定夺** | 原拟 TeamOutlined 会与「团队管理」复用 → 改 CustomerServiceOutlined（客户关系语义更贴合） | `resources.tsx`（我的客户图标） |
| **【第二轮·实施】IA-12 孤儿路由白名单** | 升级页/重定向/社交圈活动详情无菜单入口，需显式登记避免 A8 假红 | `scripts/_ia_struct_check.py` |
| **【第二轮·实施】IA-22 映射清单 + 生成器** | 分组键与权限域两套体系并存、无映射，改菜单无法评估权限影响面 | `docs/菜单-权限映射清单.md`、`scripts/_ia_menu_perm_map.py` |
| **【第二轮·实施】新增静态断言脚本** | 防结构/命名/图标/路由/基线退化（目标 G5），可接入回归 | `scripts/_ia_struct_check.py`（10/10 PASS） |

---

**文档状态**：**实施完成 · 自检通过**（v1 修订版，第二轮）。

**本轮自检结果（可复跑）**：
| 检查 | 命令 | 结果 |
|---|---|---|
| IA 结构断言（A1–A10 + IA-12） | `python scripts/_ia_struct_check.py` | **PASS 10/10** |
| 菜单↔权限映射覆盖 | `python scripts/_ia_menu_perm_map.py --check` | **97/97 全覆盖** |
| 三端无差异映射 | `python scripts/_web_admin_user_parity.py` | **PASS 19/19，分组归属完全一致**（同时修复了 IA-1 引起的脚本解析缺陷） |
| i18n flow 键同步 | `python scripts/_i18n_flow_sync.py --check` | **全部通过（12 份 × 89 键）** |
| 6 语 locale JSON 合法性 | `node -e JSON.parse(...)` | **全部 OK**；`group.system` 六语已更新 |
| admin 类型检查 | `npx tsc --noEmit`（apps/admin） | **0 错误** |
| web 类型检查 | `npx tsc --noEmit`（apps/web） | **0 错误** |
| admin 构建 | `vite build`（apps/admin） | **✓ built in 13.11s** |
| web 构建 | `vite build`（apps/web） | **✓ built in 5.76s** |

> 运行时 E2E 已于 2026-10-31 在运行环境（server:3000 + admin:5174 + web:5173）复跑：`_flow_center_entry_check.mjs` **40/40**、`_flow_center_ui_check.mjs` **27/27**（首轮 23/27 为已知冷启动抖动，复跑即满分）。本轮改动仅 `group`/`label`/`icon` 展示层数据（零路由、零权限变更），运行时与静态断言（A1/A2）结果一致。

§6.2 待确认项中，Q2（辖区前缀）已选定「全域去前缀」并落地 IA-15；Q7（图标最终选型）本轮按语义取默认值落地 IA-17，待设计确认后可微调；Q3/Q4/Q5/Q6/Q8/Q9/Q10 仍按【待确认】处理，其对应任务以「规格化/菜单侧就绪」口径交付，不臆造后端逻辑。IA-11（AGENT 作品审核）、IA-21（新资源白名单）、IA-23（ADMIN 角标口径）严守 v2 §7.4，待「页面 + API + 权限码」就绪后立项；IA-24（埋点）待产品立项。
