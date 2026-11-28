# 运营端 RBAC 模块职责重构方案

> 版本：v1.1（方案 + 实施 + 验收）
> 日期：2026-11-21
> 状态：**三处拍板确认，P1–T5 全部实施并验收通过（详见 §8）**
> 关联：`docs/组织与权限治理改造方案.md`、`docs/权限配置树形化改造方案.md`、`docs/平台角色边界规范化.md`

## 1. 目标与边界

参照若依「系统管理」的**用户管理 / 角色管理 / 岗位管理**职责边界，重命名并重构运营端三视角（管理总台 / 代理商 / 服务商）现有 RBAC 模块，使职责清晰：

| 若依概念 | 本平台落地 | 核心职责 |
|---|---|---|
| 用户管理 | 员工管理（原「角色与权限」/「员工角色」） | 管人：姓名/部门/手机/邮箱/性别/状态/岗位/角色 |
| 角色管理 | 角色管理（原「角色模板」） | 管权限包：名称/数据范围/状态/功能权限/备注 |
| 岗位管理 | 岗位管理（原「岗位字典」） | 管岗位字典：名称/编码/状态/备注 |

**硬约束（不可破坏）**：
1. 团队管理继续只处理「加入团队申请」（`/team` 页不动）。
2. 数据边界不变：`orgType/orgId` 隔离、`deptId` 数据范围、红线权限、服务端 `validDataScope`/`checkFuncPerms` 闸门全部保留。
3. **只改命名 + 表单字段结构，不改 API 路径、不改权限树逻辑、不改数据范围分层过滤**（前两轮已落地）。
4. `resource.name` / `list` 路径保持原样（守门映射、菜单权限键不受影响）。

## 2. 三视角命名映射

| 视角 | 原名 | 新名 | 菜单资源 name（不变） |
|---|---|---|---|
| 管理总台 | 角色与权限 | **员工管理** | `admin/roles` |
| 代理商 | 员工角色 | **员工管理** | `agent/roles` |
| 服务商 | 员工角色 | **员工管理** | `sp/roles` |
| 三视角 | 角色模板 | **角色管理** | `admin/role-templates` / `agent/role-templates` / `sp/role-templates` |
| 三视角 | 岗位字典 | **岗位管理** | `admin/org-posts` / `agent/org-posts` / `sp/org-posts` |

同步更新：`resources.tsx` 菜单 label、`roles.tsx`/`orgGovernance.tsx` 页面 `PageHead` 标题、按钮文案、6 语 i18n `menu.*.roles` 键。

## 3. 字段映射与落库决策（三处拍板）

### 决策 1 — 员工新增字段：**借用现有字段映射**（零 DB 改动）

| 需求字段 | UI 组件 | 落库映射 | 说明 |
|---|---|---|---|
| 员工姓名 | 文本框 | `OrgStaff.name` | 现有 |
| 归属部门 | 文本框 + 部门树下拉 | `OrgStaff.deptId` | 现有列（阶段四），复用 `/org-governance/depts` |
| 手机号码 | 文本框 | `OrgStaff.phone` | 现有，11 位校验 |
| 电子邮箱 | 文本框 | **不落库**（仅前端展示） | DTO/schema 无 email 列，按拍板不迁移 |
| 员工性别 | 下拉（男/女） | **不落库**（仅前端展示） | DTO/schema 无 gender 列，按拍板不迁移 |
| 账号状态 | 下拉（正常/待激活/停用） | `OrgStaff.accountStatus` | 现有 ACTIVE/PENDING/DISABLED |
| 聘用岗位 | 下拉（岗位字典 name） | `OrgStaff.staffRole` | 现有 |
| 承担角色 | 下拉（角色模板 name） | `OrgStaff.templateId` | 现有列（审计留痕），拍板映射为承担角色 |
| 备注 | 长文本 + AI 润色 | `OrgStaff.personality` | 借用现有「特长/画像」列（MaxLength 200） |

> ⚠️ 邮箱/性别为「前端占位字段」：因不落库，刷新后不回显——这是拍板接受的已知取舍。在提交 payload 中**不携带**这两个字段，避免后端 DTO 白名单拒绝或误导。

### 决策 2 — 岗位/角色映射：**岗位=staffRole，角色=角色模板**

- 「聘用岗位」下拉选项来自岗位字典 name（`staffRolePool` 口径，与服务端校验一致）。
- 「承担角色」下拉选项来自角色模板 `StaffRoleTemplate.name`（按当前 `orgType/orgId` 加载），落到现有 `templateId` 列。
- 本平台无 user-role 多对多，此映射在不改数据结构前提下最贴近若依职责划分。

### 决策 3 — 岗位编码：**选标准岗位参考 + 自动生成 code**

- 新建岗位表单「岗位编码」下拉展示**管理总台（CONSOLE）现有岗位编码**作为「标准岗位参考」（取值 `/org-governance/posts?orgType=CONSOLE`）。
- 保存时仍按现有规则生成 `{org}::CUSTOM_{ts}` 唯一 code（`code` 全局唯一，不复用选中值，避免 P2002 撞库）。
- 用户选中的标准编码仅作为命名/参考提示，不改变落库 code 生成逻辑。

## 4. 变更清单

### 4.1 菜单与文案
- `apps/admin/src/config/resources.tsx`：三视角 9 处 META label 改名（name/list 不动）。
- `apps/admin/src/pages/roles.tsx`：`PageHead` 标题统一「员工管理」；列头/按钮文案微调。
- `apps/admin/src/pages/orgGovernance.tsx`：岗位管理、角色管理 `PageHead` 标题改名。
- i18n 6 语 `menu.admin.roles` / `menu.agent.roles` / `menu.provider.roles` → 「员工管理」。

### 4.2 员工管理表单（roles.tsx · StaffFormDrawer）
- 表单按 §3 决策 1 重构字段；新增 `deptTree` 加载、角色模板选项加载。
- `save()` payload 保持现有字段契约 + `templateId`、`deptId`（若后端 DTO 支持则写，否则仅前端）。
- 权限树 `MenuPermTree`、数据范围下拉、职责、授权/撤销逻辑**零改动**。

### 4.3 角色管理表单（orgGovernance.tsx · RoleTemplatesPage）
- 「数据范围」label → 「权限域」（field `dataScope` 不变）。
- 「功能权限（红线项将被拒绝）」label → 「权限范围」（模块/树/布局不动）。
- 角色名称=`name`、状态=`status`、备注=`remark`（均已存在）；新增「备注」Form.Item（原表单无备注输入）。

### 4.4 岗位管理页面（orgGovernance.tsx · OrgPostsPage）
- 已有「新建岗位」按钮 + 列表「编辑/删除」入口，调整为「修改/删除」文案。
- 新建表单：岗位名称 / 岗位编码（下拉取 CONSOLE 标准编码作参考）/ 状态 / 备注；保留 `perms`/`dataScope`/`serviceType` 校验与提交。

## 5. 影响范围与不变项

| 项 | 是否改动 |
|---|---|
| API 路径 / resource.name / list | ❌ 不改 |
| 服务端校验闸门（validDataScope / checkFuncPerms / OrgAccess） | ❌ 不改 |
| 功能权限树形化、数据范围分层过滤（前两轮成果） | ❌ 不改 |
| DB schema / 迁移 | ❌ 不改（字段全部借用现有列） |
| 权限映射生成器 / 菜单-权限清单 | ❌ name 不变故不重生成 |
| 菜单 label / 页面标题 / 按钮文案 / 表单字段结构 | ✅ 改 |
| i18n menu.* 文案 | ✅ 改 |

## 6. 验证要点

- 静态守门：成员菜单 135/135、政策 34/34、权限树 72/72、数据范围 16/16。
- 菜单映射生成器 `--check`（name 不变应全绿）。
- i18n 6 语 JSON 合法、`menu.*.roles` 三视角一致。
- admin `tsc --noEmit` + vite build。
- 三视角新建/编辑态：字段回显、下拉选项、AI 润色备注、保存 payload 结构正确；权限树与数据范围过滤零回归。

## 7. 已知取舍

1. 邮箱/性别不落库（拍板），刷新后不回显；如需持久化后续单独加迁移。
2. 承担角色落 `templateId`（原审计列），语义为「最近授予的角色模板」，编辑态回显依赖该列。
3. 岗位编码下拉是「标准参考」，实际 code 仍自动生成——下拉值不参与落库。

## 8. 实施结果（2026-11-21）

### 8.1 变更落地

| 阶段 | 交付 | 结果 |
|---|---|---|
| T1 命名 | `resources.tsx` 9 处 META label + 页面标题 + 按钮文案 + 6 语 `menu.*.roles` | 三视角统一「员工管理 / 角色管理 / 岗位管理」；name/list 全不变 |
| T2 员工管理 | `roles.tsx` 表单按若依用户管理重构 + 部门树/角色模板候选加载 + 备注 LongTextArea | deptId/templateId 落库，邮箱/性别占位，权限树/数据范围/授权逻辑零改动 |
| T2' 后端打通 | `staff.dto.ts` + `staff.service.ts`：`deptId/templateId` 写入 + `resolveStaffRefs` 组织归属校验 | 复用现有列（零 schema/迁移），跨组织引用 400 |
| T3 角色管理 | `orgGovernance.tsx`：数据范围→权限域、功能权限→权限范围、备注 LongTextArea | funcPerms/dataScope 提交结构不变，权限树布局不动 |
| T4 岗位管理 | `orgGovernance.tsx`：岗位编码标准参考下拉（refCode 不落库）+ 新建按钮 + 修改/删除入口 | code 仍 `{org}::CUSTOM_{ts}` 自动生成，零撞库 |
| T5 验证 | 守门 + E2E + 编译 | 全绿（见 8.2） |

### 8.2 验收数据

- **新增守门** `_guard_rbac_naming.mjs`：**42/42**（命名、字段映射、后端打通、6 语一致）。
- **新增 E2E** `_verify_rbac_staff_refs.mjs`：**9/9**（合法 deptId/templateId 落库回显、update 切换、跨组织引用 400、平台预置 null 兼容）。
- 静态守门零回归：成员菜单 135/135、政策 34/34、权限树 72/72、数据范围 16/16、权限文案 58/58、菜单映射 117/117。
- 编译：admin `tsc` + vite build、server `tsc` 全绿。
- 无 DB 迁移、无 core 改动；`resource.name`/API 路径、权限树、数据范围分层、服务端闸门均未动。

### 8.3 部署注意

- server dist 已用 `tsc -p tsconfig.json` 增量重建并重启加载（nest build 的整目录清理被安全策略拦截，改走 tsc）。
- 前端刷新即可生效；后端新字段需新 dist 运行时（已重启确认）。
- 未 git commit（多会话约定）。
