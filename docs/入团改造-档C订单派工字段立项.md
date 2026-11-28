# 档 C：订单 / 客户 / 提现派工字段立项说明（M-21 档 C）

> 状态：**立项，本轮不实施**（开发文档 v2.2.0 §10.5 明确不做清单）。
> 本文记录为何必须单独立项、需要的数据模型变更、以及前置条件，供后续排期。

## 1. 问题

`dataScope='self'` 的语义定义为「与我关联的记录」（D-12）。流转中心（`FlowTicket.handlerId`）、
模板 / 作品（`Template.authorId`、`Project.userId`）都有「个人关联字段」，可直接接真。

但以下三个域**没有任何「指派给员工 / 由员工创建」的字段**：

| 域 | 表 | 现有归属字段 | 为何不能作 self 依据 |
|---|---|---|---|
| 订单 | `TemplateOrder` | `buyerId`（买家）、`templateId` | 只有买家与模板，无处理人 / 跟单人 |
| 客户 | `ProviderClient` | `providerId` | 组织归属，非个人 |
| 提现 | `Withdrawal` | `providerId` / `agentId` | 组织归属，非个人 |

因此这三个域的 `self` / `service` 岗位当前只能维持「哨兵查空」（档 A / fail-closed），
无法接真到「与我关联」。

## 2. 需要的模型变更（候选，二选一）

### 方案 A：给现有表加派工字段
- `TemplateOrder.assigneeId String?`（可空，指向 `OrgStaff.id` 或 `User.id`）
- `ProviderClient.ownerStaffId String?`
- `Withdrawal.handlerStaffId String?`
- 配套：派工 / 改派端点、列表按 `assigneeId` 过滤、索引。

### 方案 B：新建通用派工关联表
- `StaffAssignment { id, staffId, targetType, targetId, assignedAt, ... }`
- 优点：一套机制覆盖所有域，无需改各业务表；
- 缺点：查询需 join，且需处理一对多（一单多人协作）语义。

> 建议采用方案 B（通用关联表），避免每个域重复加列；但需先明确「一单多人」是否属需求。

## 3. 前置条件（必须先完成，否则改了也不生效）

1. 这些域的端点当前多为 `@Roles('SERVICE_PROVIDER','ADMIN')`，成员（USER 身份）进不来；
   需先按 M-22 的模式把对应**读端点**改为 `@OrgAccess` 白名单（且 `requireScope` 允许 self）。
2. `scopeWhere(domain, scope, ctx)`（M-21 档 B 已建基建）在各域接入 `assigneeId` 过滤。
3. 写操作（派工 / 改派）需纳入 D2「写端点白名单」另行评审。

## 4. 本轮交付

- ✅ 基建已就位：`member-scope.ts` 的 `scopeWhere()` / `personalScopeId()` 可承载派工字段过滤；
- ❌ 不新增任何派工字段 / 关联表（保持 fail-closed，不放大可见范围）；
- ❌ 不改订单 / 客户 / 提现端点守卫（成员仍进不来，属预期）。

## 5. 验收（后续实施时补）

- E-C1：`self` 岗位仅看到 `assigneeId=我` 的订单 / 客户 / 提现；
- E-C2：改派后原处理人立即看不到、新处理人立即看到；
- E-C3：无派工记录的数据对 self 岗位不可见（fail-closed）。
