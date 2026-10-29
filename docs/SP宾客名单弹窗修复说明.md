# 运营端服务商视角「宾客名单选择」弹窗修复说明

> 2026-10-24 · 目标服务商：13800000001 · 运营端（admin :5174）服务商/用户视角

## 1. 问题现象

服务商在「批量生成」详情页点击「① 请柬模板选择」选好模板后，再点「② 宾客名单选择」：

- 弹窗**无法展示任何名单名称**（自营名单、代客名单均不显示）；
- 除「取消」按钮外**其他控件均不可交互**（名单下拉 disabled、确认不可点）。

## 2. 根因

`UserPersonPickerDialog`（运营端批量生成的人员选择弹窗）渲染时**未透传 `ownerType` / `clientId`**，`UserInvitationCenter` 也未把页面级归属状态传进弹窗：

- 服务端 `resolveScope` 在 `ownerType` 缺省时**回落 SELF 作用域**（`GET /api/guest-lists` 无参 = 仅查 `ownerType: 'SELF'` 的个人名单）；
- 服务商名下名单全部是 **ORG（自营样板）4 条 + CLIENT（代客）2 条，SELF 为 0 条** → 下拉空 → `disabled={!lists.length}` 使全部控件失效；
- 「除取消外不可交互」正是空名单触发的 disabled 连锁，而非遮罩/JS 错误。

API 冒烟坐实（SP 13800000001 真实登录）：

| ownerType | 返回名单数 |
|---|---|
| 缺省（回落 SELF） | **0** |
| ORG（自营） | 4 |
| CLIENT（代客） | 2 |

另有两个派生问题：

1. **跨归属项目复用**：弹窗内 `projectId` 复用未校验归属，旧作用域项目 id 在新归属下会 404；
2. **用户视角无回归**：用户视角本无归属概念，修复不能给它引入单选行。

## 3. 功能新增（对齐附件截图样式）

「宾客名单选择」弹窗在标题与工具条之间新增**「归属」单选行**（仅服务商/监督视角显示）：

- 单选两项：**自营名单（ORG）** / **代客名单（CLIENT）**；
- 切换归属 → 重置名单选择与已选人员 → 按归属重新拉取名单组，列表仅映射当前归属的名单名称（名称（人数）格式与页面既有口径一致）；
- 样式对齐 SP 宾客名单页既有单选（`spInvitations.tsx` 的归属切换控件）与附件 `截图_20261024210051.png`：标题 + 归属单选 + 宾客名单下拉 + 搜索框 + 全选/反选 + 「已选 N 人」+ 标准五列表格（姓名/称谓/性别/工作单位/桌号）+ 空态「暂无人员，请先导入或在线添加」；
- 用户视角**不显示**归属单选（无回归）。

## 4. 修复清单（代码改动）

| 文件 | 改动 |
|---|---|
| `apps/admin/src/pages/user/UserPersonPickerDialog.tsx` | Props 增加 `onScopeChange`；`BatchUserPersonPicker` 内部持有归属 state（默认 ORG），切换时重置 listId/selected/全选态；`q()`/`body()` 经 `useSpScope` 拼 `ownerType`+`clientId`+`subject`；项目复用加**跨归属守卫**（projectId 与当前归属不一致时不复用）；新增归属单选行；新增 testid：`person-picker-modal` / `picker-scope-switch` / `picker-scope-org` / `picker-scope-client` / `picker-list-select` / `picker-table` |
| `apps/admin/src/pages/user/UserInvitationCenter.tsx` | Props 增加 `onOwnerTypeChange`；归属 prop 变更时重置向导态（项目/勾选/配对全部失效重拉）；**弹窗渲染补传 `ownerType`/`clientId`/`onScopeChange`（核心修复点）** |
| `apps/admin/src/pages/spInvitationBatch.tsx` | 页面级归属选择器与弹窗联动（切归属同步到 UserInvitationCenter，配对记录/任务队列一并刷新）；补充头注释说明联动关系 |

弹窗内创建/复用项目、拉名单、拉人员全部走 `useSpScope()`（`subject` + `ownerType` + `clientId`），与页面既有链路同源，不新造作用域逻辑。

## 5. 验证结果

**API 冒烟**（SP 真实登录）：缺省 0 / ORG 4 / CLIENT 2，与库内数据一致，坐实根因。

**E2E `scripts/_sp_person_picker_e2e.mjs`：40/40 全绿**，覆盖：

- Part A（服务商视角，模板→②弹窗全流程）：
  - 弹窗打开且**名单下拉有值、可交互**（修复前为空+disabled）；
  - 归属单选存在且默认「自营」；切「代客」→ 2 个 CLIENT 名单；切回「自营」→ 4 个 ORG 名单恢复；
  - 14 人婚礼名单 → 14 行渲染，表头按名单字段定义（columnDefs）动态渲染；
  - 空名单 → 标准五列（姓名/称谓/性别/工作单位/桌号）+ 空态「暂无人员，请先导入或在线添加」（**与附件截图一致**）；
  - 搜索姓名正向过滤 / 无结果空态 / 清空恢复；
  - 全选 →「已选 N 人」计数 → 确认进入③字段配对；
  - 跨归属不复用项目（切归属后走新建）；
- Part B（ADMIN 用户视角回归）：②弹窗正常加载 SELF 名单、下拉可交互、**无归属单选**（不回归）、标准五列+空态与截图一致；
- 运行期无 JS 未捕获异常；截图存档 `shots/_sp_picker_*.png`。

**typecheck / build**：admin typecheck 0 错误；生产构建通过。

**回归**：`scripts/dbg_msgE_admin_sp.mjs` 原等待超时点已修复（根因是脚本 `page.mouse.click(10, 400)` 误点侧边栏「名单模板」菜单导航到 fields 页，改为点击主内容区 (900,700) 后恢复）；SP 视角配对记录表正常渲染。剩余「B radio 点击失败」为该诊断脚本既有目标（购买弹窗取消后 ant-modal-mask 残留阻挡 radio，ADMIN 用户视角请柬币弹窗问题），与本次改动无关，已另行记录。

## 6. 边界与说明

- **归属默认值**：弹窗默认「自营（ORG）」——服务商最常用归属，且与页面级选择器初始值一致；
- **代客名单**：CLIENT 归属下 `clientId` 由页面级选择器提供（当前数据 CLIENT 名单 clientId 均为空，按 schema 语义归 org 自有代客名单，接口正常返回）；
- **跨归属守卫**：若历史项目属于另一归属，弹窗不复用、走新建项目，避免 404 与已购人次错配；
- **用户视角**：普通用户无归属概念，弹窗行为与修复前完全一致（仅新增了不显示的 props 传递）；
- 模板选择①→名单②→配对③全链路在服务商视角闭环可用，配对记录与任务队列随归属切换刷新。
