# CONSOLE 成员端点盘点表（M-22 / 2026-11-19）

> 依据 `docs/入团用户身份改造-标准化开发文档.md` v2.2.0 §10.2 M-22、§8.2（实施记录）。
> 目的：把纯 `@Roles('ADMIN')` 端点按「保持 ADMIN-only / 可放开读 / 暂缓写」三分类，
> 作为白名单替换的依据。基线实测 **90 处**（含 service 内 2 处与装饰器定义 1 处，实际端点 87）。

## 1. 基线分布（实施前核实）

| 文件 | 纯 `@Roles('ADMIN')` 处 | 说明 |
|---|---:|---|
| `admin/admin.controller.ts` | 38 | 总台主控制器，含读 / 写混合 |
| `ai/ai.controller.ts` + `ai-roles.controller.ts` | 14 | AI 配置，平台级 |
| `console/console-dashboard.controller.ts` | 7 | 经营总览 / 汇总指标（R-06 排除） |
| `template/template.controller.ts` | 6 | 模板平台配置 |
| `console/profile-tag.controller.ts` | 5 | 用户画像字典（ADMIN-only 明确） |
| `agent/agent.controller.ts` | 5 | 代理商平台管理 |
| `console/user-console.controller.ts` | 3 | 用户视角（多为 USER 四角色共用） |
| `console/provider-console.controller.ts` | 3 | 服务商视角 |
| `business/business-admin.controller.ts` | 3 | 商务配置 |
| `wallet` / `font` / `auth` | 各 1 | 钱包 / 字体 / 认证 |
| `admin.service.ts`（非端点）/ `roles.decorator.ts`（定义） | 3 | 不计入端点 |

## 2. 三分类规则

| 类 | 判定 | 处理 |
|---|---|---|
| **A 保持 ADMIN-only** | 平台级配置 / 汇总指标 / 安全敏感 | 不改，维持 `@Roles('ADMIN')` |
| **B 可放开读** | 明细列表、无 `DataScopeInterceptor`、有对应岗位 perm、GET | 批 1 替换为 `@OrgAccess('CONSOLE',{requirePerm,requireScope:'all'})` |
| **C 暂缓** | 一切写操作（POST/PATCH/PUT/DELETE） | D2 单独立项 |

## 3. A 类：保持 ADMIN-only（节选）

- `console-dashboard.controller.ts` 全部端点（经营总览 / 汇总指标，R-06）
- `ai/*`（AI 供应商 / 模型配置，平台级）
- `profile-tag.controller.ts`（用户画像字典，真源约束）
- `font.controller.ts`（字体库）、`business-admin`（商务配置）
- `tiers/recompute`、`qualification-config`（写 / 重置）、`fee-config` 写、`placeholders` 全部写
- `users/:id/profile`、`users/:id/reset-password`、`users/:id/status`、`users/:id/role`（账户安全敏感写）
- `zombie-users/:id/activate`（账号恢复，安全敏感）
- `withdrawals/:id/approve|reject`、`contracts/:id/*negotiation|sign|void|advance`（资金 / 合同写）

## 4. B 类：批 1 已替换（5 个读端点，本轮实施）

| 端点 | requirePerm | requireScope | 岗位来源（dataScope=all） |
|---|---|---|---|
| `GET /api/admin/qualifications` | `qualification:manage` | `all` | 审核员 / 超级管理员 |
| `GET /api/admin/withdrawals` | `withdrawal:review` | `all` | 财务 / 超级管理员 |
| `GET /api/admin/orders` | `order:view` | `all` | 超级管理员（全池） |
| `GET /api/admin/wallets` | `finance:view` | `all` | 财务 / 超级管理员 |
| `GET /api/admin/audit-logs` | `finance:reconcile` | `all` | 财务 / 超级管理员 |

替换方式：移除 `@Roles('ADMIN')` + `@UseGuards(RolesGuard)`，改挂 `@OrgAccess('CONSOLE',{requirePerm,requireScope:'all'})` + `@UseGuards(OrgAccessGuard)`。
- ADMIN 与 `?subject=` 视察：OrgAccessGuard 第 0 步（`originalRole=ADMIN`）恒放行 → 行为不变（E-25）。
- CONSOLE 成员：须 `GRANTED` + perm + `dataScope=all` 三门齐过；self/service 岗位恒 403（D3 / E-24）。
- 这 5 个端点内部均为 `where:{}` 全量明细，无 `DataScopeInterceptor`，故 `requireScope:'all'` 是安全前提。

## 5. B 类：后续批次候选（本轮未改，逐批 ≤10）

| 端点 | 建议 perm | 备注 |
|---|---|---|
| `GET /api/admin/zombie-users`、`/:id` | `user:view` | 用户查询明细，需评估账号隐私 |
| `GET /api/admin/qualifications/:id` / `:id/precheck` | `qualification:manage` | 详情端点，与列表同 perm |
| `GET /api/admin/fee-config`、`/placeholders` | `settings:manage` | 配置读，谨慎评估 |
| `GET /api/admin/provider-review`（原 ADMIN+AGENT） | `provider:review` | ⚠️ 改 guard 会丢 AGENT 原文法，需双 guard 方案，暂缓 |

> 说明：`GET /api/admin/users` 原为 `@Roles('ADMIN','AGENT')` + `DataScopeInterceptor`，
> 不在「纯 `@Roles('ADMIN')`」之列；且其拦截器对 USER 身份成员生成 `{id:本人}`，
> 直接换 guard 会破坏 AGENT 行为并需同步改拦截器。**明确排除在批 1 之外**。

## 6. C 类：暂缓（D2）

全部写端点（`POST/PATCH/PUT/DELETE`）本轮不动，待写端点白名单单独立项
（涉及 `FeaturePolicyGuard` + 审计 + 越权风险）。

## 7. 回归底线

- ADMIN 行为 0 变化（E-25）；
- CONSOLE 成员无 perm 恒 403（E-08）；
- 视察 200（E-09）；
- self/service 岗位即便有 perm，访问 `requireScope:'all'` 端点恒 403（E-24）。
