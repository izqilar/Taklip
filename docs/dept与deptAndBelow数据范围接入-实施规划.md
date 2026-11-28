# dept / deptAndBelow 数据范围接入 · 实施规划

> 版本：v1.1（决策已拍板，待实施）
> 日期：2026-11-20
> 拍板结论（2026-11-20）：**D1 = 成员域闭环** / **D2 = 复用收窄查空** / **白名单 = PROVIDER + AGENT**
> 范围约束：**仅限 `dept` / `deptAndBelow` 两个数据范围档位**；不扩展到其他业务域；**不提前启用或调整 fail-closed 机制**。
> 关联：《组织与权限治理改造方案.md》§12.4 / §13 遗留项。

---

## 0. 一句话结论

`dept` / `deptAndBelow` 当前处于"**完全未接通**"状态：既不能配置（core 白名单无此值），JWT 上下文也不带部门信息，作用域 helper 无任何部门 where 能力；两个业务闸门（`subjectId()` / `resolveAgentScope()`）只识别 `self/service`，**若此刻直接放开档位，dept 档成员会被当成"组织/辖区全域"放行 —— 从"假安全"升级为"真越权"**。因此本轮必须「档位定义 + 上下文带部门 + 闸门识别 + 成员域 where 落点」四件事**成套实施**，缺一不可。

按拍板结论：dept 档只在**成员台账 `OrgStaff`** 走真实 where（本部门 / 本部门及以下同事）；其他业务域闸门**复用现有收窄查空语义**防越权；档位仅对 **PROVIDER / AGENT** 两层开放，CONSOLE 保持 `self/all` 不变。

---

## 1. 当前实现 vs 目标差异

| # | 层 | 当前实现（证据） | 目标状态 | 差异性质 |
|---|---|---|---|---|
| 1 | 档位真源 | `packages/core/src/staff-roles.ts`：`SCOPE_OPTS_BY_ORG`(L281)、`SCOPE_BY_ORG`(L298)、`SCOPE_TEXT`(L306) 三处均无 `dept`/`deptAndBelow`；`validDataScope()`/`assertDataScope()`/`scopeValuesOf()` 均基于上述白名单 | 三处真源登记两档；**白名单仅 PROVIDER / AGENT 开放，CONSOLE 保持原状** | **阻塞**：现在配置会被 400 拒绝 |
| 2 | 写入校验 | `staff.service.ts` L273/L391、`org-governance.service.ts` 模板校验、`authorization-command.service.ts` 均调 `validDataScope()` | 无需改造，随 #1 自动生效 | 无差异（依赖 #1） |
| 3 | JWT 上下文 | `jwt-user.ts`：`ActiveContext`(L76)、`StaffMembership`(L102) **无 deptId**；`membership.ts::resolveMembershipAny()` select(L155-163) 不含 deptId；`buildActiveContext()`(L94) 不写部门 | 上下文携带 `deptId` + 便于子树判定的 `deptAncestors` | **阻塞**：where 无从取部门 |
| 4 | 作用域 helper | `common/identity/member-scope.ts`：`memberOrgScope()` 只返 orgType/orgId/dataScope/funcPerms；`isSelfOnlyScope()` 仅 `self\|service`；`scopeWhere(user,field)` 只做个人关联字段 | 新增部门 where 构造（本部门 / 本部门及以下）；新增 `isRestrictedScope()` 纳入 dept 两档 | **阻塞**：无部门 where 能力 |
| 5 | 业务闸门 · 服务商 | `provider-console.controller.ts::subjectId()`(L84-96)：成员 `self/service`→哨兵查空，其余→`orgId`（全域） | 识别 dept 档，禁止落入"全域"分支 | 🔴 **越权**：现状态加档即放大到组织全域 |
| 6 | 业务闸门 · 代理商 | `agent-console.controller.ts::resolveAgentScope()`(L128-165)：成员 `self/service`→哨兵 regionPath，其余→owner.regionPath（辖区全域） | 同上 | 🔴 **越权**：现状态加档即放大到辖区全域 |
| 7 | 部门树基建（已有，可复用） | `OrgDept`(schema L2234-2250)：`ancestors` 逗号分隔祖级链 + 索引 `[orgType,orgId,ancestors]`；`OrgStaff.deptId`(L1115) 软引用；`createDept()`(L486-497) 维护 ancestors；`staff.service.ts::list()`(L182-198) 已支持 deptId 筛选 | 复用，不新建表、不加列、不写迁移 | ✅ 无差异 |
| 8 | 前端配置入口 | `pages/roles.tsx` L142 `SCOPE_OPTS_BY_ORG[org]` 自动生成下拉；`providerPages.tsx` L69-75 `TEAM_SCOPE` 硬编码展示映射 | 随 #1 自动出现选项（仅 PROVIDER/AGENT 层）；`TEAM_SCOPE` 补两档展示文案 | 小改动（依赖 #1） |
| 9 | i18n | `apps/admin/src/i18n/locales/{en,zh-CN,kk-CN,ky-CN,ug,uz-CN}/common.json`，`pages.team` 与 `pages.status` 两组 scope 文案（各 6 语） | 两组各补 `scopeDept`/`scopeDeptAndBelow` 6 语文案 | 小改动 |
| 10 | 业务表无部门外键 | 全库**仅 `OrgStaff` 有 `deptId`**；`TemplateOrder`/`Ticket`/`Message`/`Withdrawal`/`ProviderClient` 等业务表均无 deptId 列 | 按 D1=A：dept 档仅在成员域接真实 where；业务域闸门复用收窄查空 | 已由决策消解 |

---

## 2. 拍板决策（已确认，2026-11-20）

### D1 · dept 档 where 落点 → ✅ **A 成员域闭环**

dept 档只在**成员台账 `OrgStaff`**（自身带 deptId）走真实 where：`dept` = 本部门同事、`deptAndBelow` = 本部门 + 子部门同事；其他业务域闸门对 dept 档复用现有"收窄查空"语义。零迁移、零业务表改造、零 fail-closed 机制改动，完全符合三条约束。

> 已排除：B 间接成员集合（字段不统一、订单/客户/提现无指派字段）、C 业务表加 deptId 列（与"不扩展业务域"冲突）。

### D2 · 闸门对 dept 档处理 → ✅ **① 复用收窄查空**

扩展 `isSelfOnlyScope()` 或新增 `isRestrictedScope()`，语义纳入 `dept`/`deptAndBelow`；闸门据此返回收窄结果（未接 where 的业务域走现有哨兵查空）。这是**复用**现有 fail-closed 兜底机制，不改动其实现与哨兵值，符合"不提前启用或调整 fail-closed"，且即时防住越权。

> 已排除：②暂不放开配置入口（本轮无可见成果）。

### D3 · 按层白名单 → ✅ **PROVIDER + AGENT 开放，CONSOLE 不动**

`SCOPE_OPTS_BY_ORG` / `SCOPE_BY_ORG` 仅在 PROVIDER、AGENT 两层加入两档；CONSOLE 保持 `self/all`（无实际部门业务）。`SCOPE_TEXT` 作为通用文案表两档均登记（供兜底展示）。

---

## 3. 受影响的模块 / 文件清单

### 后端（server / core）
| 文件 | 改动 |
|---|---|
| `packages/core/src/staff-roles.ts` | `SCOPE_OPTS_BY_ORG`、`SCOPE_BY_ORG` 仅在 PROVIDER/AGENT 登记两档；`SCOPE_TEXT` 登记两档文案 |
| `packages/core/src/authorization-model.ts` | 若有 scope 契约枚举需同步（当前仅注释引用，预计无实质改动） |
| `apps/server/src/common/types/jwt-user.ts` | `ActiveContext`、`StaffMembership` 增 `deptId`（+ 可选 `deptAncestors`） |
| `apps/server/src/common/identity/membership.ts` | `resolveMembershipAny()` select 补 `deptId`；`buildActiveContext()` 写入部门字段 |
| `apps/server/src/common/identity/member-scope.ts` | `MemberOrgScope` 增部门字段；新增 `deptWhere()` / `deptAncestorIds()`；新增 `isRestrictedScope()`（D2） |
| `apps/server/src/console/provider-console.controller.ts` | `subjectId()`(L84-96) 识别 dept 档，禁止落入 orgId 全域分支 |
| `apps/server/src/console/agent-console.controller.ts` | `resolveAgentScope()`(L128-165) 识别 dept 档，禁止落入 owner.regionPath 全域分支 |
| `apps/server/src/console/staff.service.ts` | `list()`(L182-198) 按当前调用者 dept 档自动收窄（D1=A 的真实 where 落点） |
| `apps/server/src/authorization/org-governance.service.ts` | `createDept()` 的 ancestors 语义复用；导出子树判定 helper 供 member-scope 调用 |

### 前端（admin）
| 文件 | 改动 |
|---|---|
| `apps/admin/src/pages/roles.tsx` | 随 core 真源自动出现下拉选项（仅 PROVIDER/AGENT）；确认提交链路无硬编码拦截 |
| `apps/admin/src/pages/providerPages.tsx` | `TEAM_SCOPE`(L69-75) 补两档展示映射 |
| `apps/admin/src/i18n/locales/*/common.json`（6 语） | `pages.team` + `pages.status` 两组各补 `scopeDept`/`scopeDeptAndBelow` |

### 验证 / 文档
| 文件 | 改动 |
|---|---|
| `scripts/_e2e_data_scope_dept.mjs`（新增） | 档位可配置 + 上下文带部门 + 成员域 where 隔离 + 闸门不越权 |
| `docs/组织与权限治理改造方案.md` | §12.4 / §13 遗留项状态回填为"已实施" |
| `.workbuddy/memory/YYYY-MM-DD.md` | 当日实施记录 |

> 明确**不改**：`NO_SCOPE_SENTINEL` 值与哨兵查空机制、self/service 的现有行为、任何 fail-closed 兜底策略、订单/客户/提现等业务表结构、CONSOLE 层的 scope 白名单。

---

## 4. 实施步骤（按依赖顺序，每步可独立验收）

1. **S1 · 档位真源**：core `SCOPE_OPTS_BY_ORG`/`SCOPE_BY_ORG` 在 PROVIDER/AGENT 加两档、`SCOPE_TEXT` 登记文案 → `pnpm --filter @h5design/core build`（server 走 dist，**必须先 build**）。
2. **S2 · 上下文带部门**：`membership.ts` 查询补 `OrgStaff.deptId` → 两个接口 + `buildActiveContext()` 透传；登录响应（auth.service.ts 两处调用）自动带上。验收：登录返回的 `activeContext.deptId` 正确。
3. **S3 · 作用域 helper**：`member-scope.ts` 新增子树 id 集合（复用 `OrgDept.ancestors`）与 `deptWhere()`；新增 `isRestrictedScope()`（D2）。
4. **S4 · 业务闸门识别（最高优先级，防越权）**：`subjectId()` / `resolveAgentScope()` 对 dept 档返回收窄结果，绝不返回 orgId/regionPath 全域。
5. **S5 · 真实 where 落点（D1=A）**：`staff.service.list()` 按调用者 dept 档自动收窄成员列表。
6. **S6 · 前端 + i18n**：`TEAM_SCOPE` 补两档；6 语文案补齐。
7. **S7 · 回归**：typecheck（server/admin/core）、admin build、政策目录 34/34、菜单契约 135/135、既有组织治理 41/41 + 分层 21/21 + UI 18/18。

> 🔴 构建纪律：重建 server dist 前先停 watchdog + 所有 `node dist/main.js`；admin build 用显式 `vite build <abs-root>`，不与 web 并行。S1 与 S4 必须同批次落地，禁止中间态放开档位。

---

## 5. 验证用例（`scripts/_e2e_data_scope_dept.mjs`）

| 用例 | 场景 | 期望 |
|---|---|---|
| E-D01 | core 白名单 | `validDataScope('PROVIDER'\|'AGENT', 'dept'/'deptAndBelow')`=true；CONSOLE 仍 false；非法值仍 400 |
| E-D02 | 配置落库 | 授权成员 dataScope=dept 成功，DB 与 `/auth/access` 回显一致 |
| E-D03 | 上下文 | 登录 `activeContext.deptId` = 该成员 OrgStaff.deptId |
| E-D04 | 本部门隔离 | A 部门成员查成员台账只见 A 部门同事，不见 B 部门 |
| E-D05 | 本部门及以下 | deptAndBelow 成员可见 A 及其子部门 A1/A2 同事，不见同级 B |
| E-D06 | 闸门不越权 · SP | dept 成员访问服务商业务端点，不得返回组织全域数据 |
| E-D07 | 闸门不越权 · AGENT | dept 成员访问代理商业务端点，不得返回辖区全域数据 |
| E-D08 | fail-closed 未变 | self/service 成员仍走原哨兵查空，行为与改造前一致 |
| E-D09 | 无部门兜底 | deptId 为空的成员在 dept 档下查空，不放大到组织全域 |
| E-D10 | 回归 | 政策目录 / 菜单契约 / 既有治理 E2E 全绿 |

测试账号沿用：ADMIN `13800000002`/dev123456、SP `13800000001`/dev123456(dev_provider_001)、AGENT `13900003004`/**Test123456**(e2e_agent_changji)；需另备同组织内分属不同部门的 ≥2 名 GRANTED 成员。

---

## 6. 风险与回滚方案

| 风险 | 等级 | 缓解 |
|---|---|---|
| 只加白名单未接闸门 → 全域越权 | 🔴 严重 | S1 与 S4 **同一批次**落地；E-D06/E-D07 为红线门禁，不通过不得合入 |
| 业务表无 deptId 导致"配了不生效" | 🟠 高 | D1=A 已写入方案；前端文案注明 dept 档当前作用于"成员可见范围" |
| ancestors 前缀误判（dept_1 vs dept_10） | 🟡 中 | 子树判定用 `ancestors.split(',').includes(id)` 精确匹配，不用 LIKE 前缀 |
| 上下文缺字段致旧成员查空 | 🟡 中 | `deptId` 为空走 E-D09 兜底；灰度先小范围账号 |
| core dist 未重建致改动不生效 | 🟡 中 | S1 后强制 `core build` → `server dist` 重建 → 重启 watchdog |
| i18n 6 语漏项 | 🟢 低 | 脚本比对 6 个 common.json 两组 key 一致性 |

**回滚**：本轮全部为 TS/JSON 源码改动，**无 DB 迁移**（不新增列、不改 schema）。回滚=撤销对应文件改动 → 重建 core dist + server dist → 重启 watchdog → 前端 rebuild。闸门改动（S4）为最后合入、最先回退项，确保回滚后不残留越权路径。

---

## 7. 决策确认记录

| 决策点 | 结论 | 确认时间 |
|---|---|---|
| D1 dept 档 where 落点 | A 成员域闭环（仅 OrgStaff 接真实 where） | 2026-11-20 |
| D2 闸门处理口径 | ① 复用收窄查空语义（isRestrictedScope） | 2026-11-20 |
| D3 按层白名单 | PROVIDER + AGENT 开放，CONSOLE 不动 | 2026-11-20 |

> 决策已定，可按 §4 步骤进入实施。本轮不改 fail-closed 机制、不碰其他业务域、不做 DB 迁移。
