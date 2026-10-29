# App 终端用户升级服务商 · 业务升级管线标准化开发文档

> **文档版本**：v1.0.0
> **最后更新**：2026-10-25
> **状态**：待评审
> **适用范围**：终端用户（USER）申请升级为服务商（SERVICE_PROVIDER）的全链路；代理商（AGENT）入驻为同构管线（kind=agent），本文档以 kind=provider 为主例，条款均标注双 kind 差异。
> **代码基线**：`apps/server`（NestJS + Prisma）、`apps/web`（申请端）、`apps/admin`（审批端，含 SP/Agent 视角）
> **上位文档**：`docs/服务商入驻与归属管线改造方案.md`、`docs/安全与正确性审查-注册与入驻改造.md`、`docs/role-management-pipeline.md`

---

## 目录

1. [背景与目标](#1-背景与目标)
2. [术语统一口径](#2-术语统一口径)
3. [总体架构与模块划分](#3-总体架构与模块划分)
4. [状态机定义](#4-状态机定义)
5. [核心数据结构](#5-核心数据结构)
6. [可观测全链路设计](#6-可观测全链路设计)
7. [结构化阶段资格信息](#7-结构化阶段资格信息)
8. [接口设计](#8-接口设计)
9. [关键交互与时序](#9-关键交互与时序)
10. [异常与边界处理](#10-异常与边界处理)
11. [数据表与迁移设计](#11-数据表与迁移设计)
12. [实施计划与验收要点](#12-实施计划与验收要点)
13. [附录](#13-附录)

---

## 1. 背景与目标

### 1.1 现状（已实现）

「终端用户升级服务商」管线（内部代号 **SETTLE 入驻隧道**）已打通提交与审批反馈链路：

- **数据模型**：`QualificationApplication`（两段审：辖区代理商一审 → 管理总台终审），状态取值 `FIRST_PENDING / FIRST_PASSED / FINAL_PENDING / APPROVED / REJECTED / WITHDRAWN`。
- **申请端（web）**：`user/Apply.tsx`（提交 + 我的申请列表 + 撤回 + 驳回后重提）、`user/NoticeFillPage.tsx`（初审通过后补料）。
- **审批端（admin）**：`pages/agentQualifications.tsx`（代理商一审队列，辖区隔离 + 批量一审）、`pages/qualificationDetail.tsx`（总台终审详情，含风险预检与材料纠正）、`components/user/UpgradeActions.tsx`（运营端代用户提交）。
- **反馈链路**：一审/终审结果以站内消息（`Message`，scope=USER）回执给申请人；进入 `FINAL_PENDING` 时向总台投递待办（bizType=QUALIFICATION）；`AuditLog` 有一审/终审/撤回留痕。
- **安全基线**：身份落地仅发生在总台终审 APPROVED（`applyQualificationResult`：role/providerStatus/serviceRoles/regionPath/agentId/实名联动/钱包/主合同草稿）；自助审批路径已封死（安全缺口 P-A）。

### 1.2 问题（现状 — 预期 — 期望）

| # | 现状 | 预期 | 期望 |
|---|------|------|------|
| P1 | 流程无可视化：用户与管理层只能看到一行状态文字（徽章），看不到全链路流转过程 | 步骤条 + 流转时间线，展示整体进度、当前节点、各环节处理人与时间 | 任一角色打开申请详情即可回答「走到哪了、卡在谁、还要做什么」 |
| P2 | 无流转记录结构：仅 `firstReviewedById/At`、`finalReviewedById/At` 两个扁平字段，一审复审、打回、催办、超时均无痕 | 每次状态流转落一条结构化记录（操作人、角色、时间、原因、状态快照） | 全过程可追溯、可回放、可审计 |
| P3 | 各环节前置资格要求、所需材料、校验结果、不满足项说明无结构化呈现；风险预检（precheck）仅总台可见，且旗标码与提交时 `riskFlags` 码不一致 | 逐环节可展开的「资格要求清单 + 校验结果」；双端同源 | 申请人能自检整改，审核人有统一裁定依据 |
| P4 | 状态术语双端不一致：web `Apply.tsx`、admin `qualificationDetail.tsx`、`agentQualifications.tsx`、`NoticeFillPage.tsx` 各自维护状态文案 map（4 份），`NoticeFillPage` 还有硬编码「初审通过 · 待补资料」 | 单一真源状态注册表，双端只做 key → 文案解析 | 消除「同一状态不同叫法」 |
| P5 | 审批超时、异常中断无定义：无 SLA、无提醒升级；终审落地（role 变更/钱包/合同）与状态更新非同事务，存在「已 APPROVED 但身份未落地」的不一致窗口 | 明确的超时处理规则与中断恢复语义 | 链路完整性可保障，失败可重放、可补偿 |
| P6 | 双提交入口校验不一致：正规入口 `POST /api/user/qualifications` 要求区域/材料/理由齐备，旧入口 `POST /api/auth/apply-provider` 仅收 `serviceRoles` 即建单（`regionPath=null`、无材料、无理由），产出无人一审的孤立单 | 收敛为单一提交入口 + 统一校验 | 所有申请单都带齐一审所需信息 |

### 1.3 设计原则

1. **单一真源**：状态机、状态术语、阶段定义、风险旗标码全部收敛到共享内核包，双端零拷贝定义。
2. **流转即可观测**：任何 `status` 写入必须同事务落 `QualificationTransition` 记录（见不变量 I2）。
3. **人工裁定**：自动能力只做标记、提醒、预检，绝不自动放行/自动驳回（延续 precheck「只标记、不自动放行」取舍）。
4. **软终态 + 重提**：驳回/撤回不物理删除、不就地复活，重提一律建新单并挂 `resubmitOfId` 溯源。
5. **向后兼容**：不改动既有状态字符串取值与既有接口契约；新增能力以增量字段、新参数、新端点方式叠加。

---

## 2. 术语统一口径

### 2.1 业务术语

| 术语 | 定义 | 禁用/易混写法 |
|------|------|------|
| 升级管线 / SETTLE 隧道 | 终端用户申请成为服务商（或代理商）的资格审核全流程 | 「入住」（酒店义）、「升级通道」混用 |
| 入驻申请 | 一条 `QualificationApplication` 记录；申请单号 `code`（格式 `QA-YYMMDD-XXXX`） | 「认证申请」「资质申请」 |
| 一审（代理一审） | 辖区代理商对 `FIRST_PENDING` 申请的初审；仅 AGENT（辖区命中）或 ADMIN 可执行 | 「初审」单独使用时须带主语 |
| 终审 | 管理总台 ADMIN 对 `FINAL_PENDING` 申请的裁定；唯一触发身份落地的环节 | — |
| 补料 / 材料提交 | 申请人提交或补充主体资质材料（MATERIAL 阶段） | 「填写资料」仅作文案，不做状态名 |
| 资格落地 | 终审 APPROVED 后由系统执行的身份与权益开通（SETTLE 阶段） | 「自动开通」 |
| 重提 | 基于本人已终态（REJECTED/WITHDRAWN）旧单发起新申请 | 「重新审核」「复活申请」 |
| 撤回 | 申请人在终审前主动中止申请（软终态 WITHDRAWN） | 「删除申请」 |

### 2.2 角色与责任方

| 角色代码 | 流程中的职责 |
|----------|--------------|
| `USER` | 申请人：提交、补料、撤回、重提、催办 |
| `AGENT` | 辖区代理商：一审（FIRST_PENDING → FIRST_PASSED/REJECTED）；不触碰身份变更 |
| `ADMIN` | 管理总台：一审（代审/补位）、终审、打回、落地重试、全过程只读审计 |
| `SYSTEM` | 系统：超时提醒/升级标记、待办投递、兜底补偿 |

### 2.3 阶段划分（Stage）与步骤映射（Step）

| Stage（审核环节） | Step（用户可见进度步骤） | 进入条件 | 责任方 |
|-------------------|--------------------------|----------|--------|
| `SUBMIT` | 1 提交申请 | 创建申请单 | USER |
| `FIRST_REVIEW` | 2 代理商一审 | status=FIRST_PENDING | AGENT（无辖区覆盖时 ADMIN 代位） |
| `MATERIAL` | 3 补充材料 | status=FIRST_PASSED 且材料未确认 | USER |
| `FINAL_REVIEW` | 4 总台终审 | status=FINAL_PENDING | ADMIN |
| `SETTLE` | 5 资格落地 | status=APPROVED | SYSTEM（失败时 ADMIN 重试） |

---

## 3. 总体架构与模块划分

### 3.1 端到端流程总览

```
 申请端（web）                      审批端（admin）                     系统
 ┌──────────┐   ┌──────────┐   ┌──────────────┐   ┌──────────────┐   ┌────────────┐
 │ 提交申请  │→│ 代理商一审 │→│ 补充/确认材料 │→│ 总台终审      │→│ 资格落地    │
 │ SUBMIT   │  │ AGENT    │   │ USER         │   │ ADMIN        │   │ SYSTEM     │
 └──────────┘  └──────────┘   └──────────────┘   └──────────────┘   └────────────┘
      │             │                │                  │                 │
 FIRST_PENDING  FIRST_PASSED     FINAL_PENDING       APPROVED      role/钱包/合同
      │             │                │                  │                 │
      └─ 驳回 REJECTED（软终态，原因必填，可重提建新单）─┴──────────────────┘
```

### 3.2 模块划分与职责边界

| 模块 | 位置 | 职责 | 边界（不做） |
|------|------|------|--------------|
| 共享内核 `@h5design/qualification` | `packages/qualification`（新增） | 状态注册表、流转动作枚举、阶段/步骤定义、进度计算、时间线装配、类型定义（纯函数 + 常量，零运行时依赖） | 不发请求、不依赖宿主 Tailwind、不含业务 IO |
| 申请端 API | `apps/server/src/console/user-console.controller.ts`（现状） | 列表/详情/提交/补料/撤回/重提/催办 | 不做任何审批动作 |
| 一审 API | `apps/server/src/console/agent-console.controller.ts`（现状） | 辖区队列、单条/批量一审 | 不触碰身份变更 |
| 终审 API | `apps/server/src/console/user-console.controller.ts` 的 `review` 端点（现状，ADMIN） | 终审通过/驳回/打回、材料纠正、落地 | 不重复实现一审逻辑 |
| 总台队列 API | `apps/server/src/admin/admin.controller.ts`（现状） | 全量队列、详情、风险预检、一审质量护栏 | 不直接改状态 |
| 管线服务（目标态） | `apps/server/src/qualification/`（新增，P3 抽取） | 收敛全部状态流转：条件更新 + transition 记录 + 待办/回执 + 落地编排 | 控制器只做参数校验与鉴权 |
| 申请端 UI | `apps/web/src/user/Apply.tsx`、`NoticeFillPage.tsx` + 新增 `UpgradeProgress.tsx`、`StageDetail.tsx` | 提交、我的申请、进度可视化、逐环节资格信息 | 不本地定义状态 map |
| 审批端 UI | `apps/admin/src/pages/qualificationDetail.tsx`、`agentQualifications.tsx`、`qualificationReview.tsx` + 新增 `QualificationTimeline.tsx` | 一审/终审/队列/时间线 | 同上 |
| 通知待办 | `Message` 模型（现状） | 回执（scope=USER）、待办（bizType=QUALIFICATION）、超时提醒 | 不承担业务状态 |

---

## 4. 状态机定义

### 4.1 状态枚举（单一真源）

状态取值沿用现有数据库字符串（**不迁移、不改写**），由共享内核导出：

```ts
// packages/qualification/src/status.ts
export const QUALIFICATION_STATUS = [
  'FIRST_PENDING',   // 待初审
  'FIRST_PASSED',    // 待补资料
  'FINAL_PENDING',   // 待终审
  'APPROVED',        // 已通过（终态）
  'REJECTED',        // 已驳回（终态）
  'WITHDRAWN',       // 已撤回（终态）
] as const;
```

| 状态 | 中文术语 | 类别 | 含义 | 当前责任方 |
|------|----------|------|------|------------|
| `FIRST_PENDING` | 待初审 | 处理中 | 申请已提交，等待辖区代理商一审 | AGENT |
| `FIRST_PASSED` | 待补资料 | 等待申请人 | 一审通过，等待申请人补料/确认提交终审 | USER |
| `FINAL_PENDING` | 待终审 | 处理中 | 材料已提交，等待总台终审 | ADMIN |
| `APPROVED` | 已通过 | **终态（成功）** | 终审通过，身份与权益已落地（或待重试落地，见 settleStatus） | — |
| `REJECTED` | 已驳回 | **终态（失败）** | 一审或终审驳回；仅可重提建新单 | USER（可选重提） |
| `WITHDRAWN` | 已撤回 | **终态（取消）** | 申请人主动中止；仅可重提建新单 | USER（可选重提） |

### 4.2 流转定义表（核心）

> 约定：`from` 为 `—` 表示申请单创建。凡写 `status` 的代码路径，必须同事务写入对应流转记录（T1–T15）。【新增】标记为本规范首次定义的流转。

| # | from | to | 触发动作 action | 触发条件 | 操作人 | 副作用 |
|---|------|----|----------------|----------|--------|--------|
| T1 | — | `FIRST_PENDING` | `SUBMIT` | ① 理由非空（≤500 字）；② provider：`serviceScopes` ≥ 1；③ `regionPath` 必填（agent 须选到区县，深度 3）；④ 材料分级校验（`MATERIALS_REQUIRED=true` 强制六项齐全；否则「填了须填全」）；⑤ 证件号唯一性预检（命中已入驻主体/他人在途单均拦截）；⑥ 同用户同 kind 在途单去重复用（返回 `duplicated:true`，不新建） | USER（ADMIN/AGENT 可代操作） | 创建申请单；写入 `riskFlags`；**新增**：辖区命中代理商时投递一审待办。⚠️ 旧入口 `POST /api/auth/apply-provider`（auth.controller.ts:92）缺 ①②③④ 校验，**P1 必须收敛**：改为转发正规入口全量校验，或下线（保留 410 提示），禁止再生产 `regionPath=null` 的孤立单 |
| T2 | `FIRST_PENDING` | `FIRST_PASSED` | `FIRST_REVIEW_PASS` | 一审通过；`note` 可选 | AGENT（regionPath 前缀命中）或 ADMIN | 写 `firstReviewedById/At`、`reviewNote`；流转记录；用户回执通知 |
| T3 | `FIRST_PENDING` | `REJECTED` | `FIRST_REVIEW_REJECT` | 驳回；**`note` 必填** | AGENT / ADMIN | 同上 + 驳回回执（含原因）；身份不变 |
| T4 | `FIRST_PASSED` | `FINAL_PENDING` | `MATERIAL_SUBMIT` | 材料六项齐全（`applicantName`、`phone` 11 位、`certType`、`certNo`、`certExpire` 或 `certLongTerm`、`attachments` 非空）；**新增**：材料已齐全时允许 `confirmOnly=true` 空提交确认 | USER（可代操作） | 写 `materialSubmittedAt`；流转记录；向总台投递终审待办（bizType=QUALIFICATION） |
| T5 | `FIRST_PENDING` | `FIRST_PENDING`（自环） | `MATERIAL_SUBMIT` | M3 材料前置：一审前提交材料；状态不变，仅记录 | USER | 写 `materialSubmittedAt`；刷新 `riskFlags`（清除 MATERIAL_MISSING）；流转记录（自环，供审计） |
| T6 | `FIRST_PASSED` | `REJECTED` | `FIRST_REVIEW_REJECT` | ADMIN 在一审环节复核驳回（现状兼容）；`note` 必填 | ADMIN | 同 T3 |
| T7 | `FIRST_PASSED` | `FIRST_PASSED`（自环） | `FIRST_REVIEW_PASS` | ADMIN 对已一审通过单的复核确认（现状兼容）；`note` 可选 | ADMIN | 仅流转记录 + 回执 |
| T8 | `FIRST_PENDING` / `FIRST_PASSED` | `WITHDRAWN` | `WITHDRAW` | 本人（或代操作）在终审前撤回；仅非终态可撤 | USER / ADMIN / AGENT（代操作） | 软终态；`AuditLog`；流转记录；**不发**用户回执（自助行为） |
| T9 | `REJECTED` / `WITHDRAWN` | `FIRST_PENDING` | `RESUBMIT` | ① `resubmitOfId` 指向本人已终态旧单；② kind 一致；③ 全量重走 T1 校验（含证件号唯一性） | USER | **新建**申请单（`resubmitOfId=旧单`）；旧单保持终态不变 |
| T10 | `FINAL_PENDING` | `APPROVED` | `FINAL_REVIEW_PASS` | 总台终审通过；可带 `corrections`（合并非空字段，仅终审通过时允许） | ADMIN | 写 `finalReviewedById/At`、`reviewNote`；**资格落地**（见 4.4）；流转记录；回执；删除终审待办消息 |
| T11 | `FINAL_PENDING` | `REJECTED` | `FINAL_REVIEW_REJECT` | 驳回；**`note` 必填** | ADMIN | 写 `finalReviewedById/At`；流转记录；回执；删除待办；身份不变 |
| T12 | `FINAL_PENDING` | `FIRST_PASSED` | `FINAL_REVIEW_RETURN`【新增】 | 终审发现材料问题但不愿直接驳回时打回补料；**`note` 必填**（= 整改要求） | ADMIN | 状态回退；流转记录；用户回执（待补资料）；**不**删除/重建总台待办（T4 再次进入 FINAL_PENDING 时自然重建） |
| T13 | `APPROVED` | `APPROVED`（自环） | `SETTLE_RETRY`【新增】 | `settleStatus=FAILED` 时重放落地步骤（幂等） | ADMIN / SYSTEM | 重跑 4.4 落地清单；更新 `settleStatus/settleError/settledAt`；流转记录 |
| T14 | 任意非终态 | 同状态（自环） | `REMIND`【新增】 | 申请人对超时未办的环节催办 | USER | 流转记录；向当前责任方发提醒消息 |
| T15 | 任意非终态 | 同状态（自环） | `TIMEOUT_ESCALATE`【新增】 | 阶段停留超过 SLA（见 10.1）；系统扫描触发 | SYSTEM | 流转记录；提醒 + 超时升级消息；**不改变 status** |

### 4.3 终态与恢复矩阵

| 终态 | 业务含义 | 恢复路径 | 恢复约束 |
|------|----------|----------|----------|
| `APPROVED` | 成功升级 | 无需恢复；`settleStatus=FAILED` 时 T13 重试 | 重试幂等；不产生新申请单 |
| `REJECTED` | 审核未通过 | T9 重提（新单） | 旧单保留为历史；统计 `historyCount` |
| `WITHDRAWN` | 本人中止 | T9 重提（新单） | 同上 |

> **状态回退规则总则**：管线内**唯一**允许的状态回退是 T12（终审打回补料，`FINAL_PENDING → FIRST_PASSED`），且必须原因必填、留痕。驳回与撤回一律「软终态 + 重提建新单」，禁止就地复活旧单、禁止物理删除。

### 4.4 资格落地清单（SETTLE，T10/T13 执行体）

终审 APPROVED 时按序执行（全部幂等，可整体重放）：

| 序 | 动作 | 幂等键 | 失败处理 |
|----|------|--------|----------|
| S1 | `User.role=SERVICE_PROVIDER`、`providerStatus=APPROVED`、`serviceRoles=校验后的 serviceScopes` | userId | 记 `settleStatus=FAILED` + `settleError`，T13 重试 |
| S2 | 归属固化：`regionPath=申请区域`；`agentId=resolveAgentId(regionPath)`（最长前缀匹配，无覆盖留空待人工分配，不阻断） | userId | 同上 |
| S3 | 实名联动：`realName=applicantName`、`realNameStatus=APPROVED`、`realNameVerifiedAt=now` | userId | 同上 |
| S4 | 钱包初始化：`ProviderWallet.upsert(providerId=userId)` | providerId | upsert 幂等 |
| S5 | 主合同草稿：`ensureProviderContract(userId, regionPath, 首个服务类型)`，partyA 恒为平台 | userId | 幂等创建 |

### 4.5 状态机不变量（实现铁律）

- **I1 单一活跃申请**：同一用户同一 kind 最多一条非终态申请（创建时去重复用，返回 `duplicated:true`）。
- **I2 流转必须留痕**：任何写入 `status` 的代码，必须在**同一数据库事务**内创建对应 `QualificationTransition`；禁止只改状态不落记录。
- **I3 驳回必填原因**：T3/T6/T11 的 `note` 为空时直接 400（用户无从整改 = 流程缺陷）。
- **I4 环节权限**：一审仅 AGENT（辖区前缀命中）或 ADMIN；终审/打回仅 ADMIN；身份落地仅 T10/T13。
- **I5 闭环判定**：`status=APPROVED` 且 `settleStatus=DONE` 才算链路闭合；`settleStatus=FAILED` 时前端显示「权益开通异常，待重试」。
- **I6 撤回窗口**：仅非终态可撤；撤回后唯一出路是 T9。
- **I7 重提约束**：`resubmitOfId` 必须指向本人、已终态、kind 一致的旧单。
- **I8 全程可追溯**：每条流转记录含操作人、角色、时间、原因、流转后快照。
- **I9 术语单一真源**：双端状态文案、阶段名、动作名一律从 `@h5design/qualification` 的注册表解析 key，禁止各端自建 map。
- **I10 辖区隔离**：AGENT 仅可查看/一审 `regionPath` 以其辖区为前缀的申请；无辖区 AGENT 一律 403/空列表。

---

## 5. 核心数据结构

### 5.1 `QualificationApplication`（扩展，现有表）

现有字段不变；【新增】字段如下（详见第 11 章迁移）：

| 字段 | 类型 | 默认 | 说明 |
|------|------|------|------|
| `code`【新增】 | `String @unique` | 生成 | 申请单号 `QA-YYMMDD-XXXX`（ cuid 尾 4 位大写）；双端展示与检索统一用它，取代前端各自 `cleanCode()`/`JA-` 拼接 |
| `settleStatus`【新增】 | `String` | `NONE` | 资格落地状态：`NONE`（未进入落地）/ `PENDING`（落地中）/ `DONE` / `FAILED` |
| `settleError`【新增】 | `String?` | — | 落地失败原因（S1–S5 首失败点） |
| `settledAt`【新增】 | `DateTime?` | — | 落地完成时间 |

现有关键字段语义（规范化声明，避免歧义）：

| 字段 | 语义 |
|------|------|
| `status` | 仅允许 4.1 六个取值；推进只能按 4.2 流转表 |
| `kind` | `provider`（本文档主例）/ `agent`（同构管线） |
| `reason` | 申请理由（≤500 字，提交必填） |
| `serviceScopes` | provider：服务类型多选（`DESIGN/PHOTO/VENUE/FLORAL/STEWARD/PERFORM`）；agent：空 |
| `regionPath` / `regionLabel` | 开展服务区域（provider 必填）/ 代理辖区（agent 必填、深度 3）；归属判定只认受核验的申请区域，不沿用用户自填值 |
| `applicantName/phone/certType/certNo/certExpire/certLongTerm/issuer/attachments` | 主体资质材料（M3 前置：可随申请提交） |
| `materialSubmittedAt` | 材料**正式提交**时间（区分「草填」与「已提交待审」）；T1 创建时材料齐全即写；**P1 修复**：现状 fill 路径（T4/T5）不落该字段，规范将其列为补料必填副作用（每次 MATERIAL_SUBMIT 都刷新） |
| `riskFlags` | 提交时自动预检旗标（码表见 5.4）；不阻断、仅标记 |
| `reviewNote` | 最近一次审核意见（历史意见以流转记录为准） |
| `firstReviewedById/At`、`finalReviewedById/At` | 一审/终审留痕（与流转记录互补：这两个字段是「当前单」摘要，transition 是全过程） |
| `resubmitOfId` | 重提溯源，指向旧单 |
| `notifiedAt` | 回执已投递时间 |

### 5.2 `QualificationTransition`【新增】— 状态流转记录

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | `String @id @default(cuid())` | |
| `applicationId` | `String @map("application_id")` | 所属申请单 |
| `fromStatus` | `String @map("from_status")` | 起始状态；首条为 `INIT` |
| `toStatus` | `String @map("to_status")` | 目标状态（自环时与 from 相同） |
| `action` | `String` | 4.2 表中的动作码（`SUBMIT`…`TIMEOUT_ESCALATE`） |
| `actorId` | `String @map("actor_id")` | 操作人 userId；系统动作为 `system` |
| `actorRole` | `String @map("actor_role")` | `USER` / `AGENT` / `ADMIN` / `SYSTEM` |
| `actorName` | `String?` | 操作人展示名快照（realName/nickname，防止人员改名后失真） |
| `reason` | `String?` | 原因 / 审核意见 / 整改要求（T3/T6/T11/T12 必填） |
| `snapshot` | `Json?` | **流转后**申请关键字段快照：`{ status, kind, serviceScopes, regionPath, applicantName, certNo, materialSubmittedAt, riskFlags }` |
| `createdAt` | `DateTime @default(now())` | 流转时间 |

索引：`@@index([applicationId, createdAt])`、`@@index([action])`、`@@index([actorId])`。

### 5.3 `QualificationStageCheck`【新增】— 阶段校验结果

承载需求 3「逐环节展开查看资格要求、所需资质材料、校验结果与不满足项说明」。静态要求定义见第 7 章（代码配置）；本表存**每次关卡的实测结果**。

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | `String @id @default(cuid())` | |
| `applicationId` | `String @map("application_id")` | |
| `stage` | `String` | `SUBMIT` / `FIRST_REVIEW` / `MATERIAL` / `FINAL_REVIEW` / `SETTLE` |
| `itemCode` | `String @map("item_code")` | 要求项编码（见 7.2 表） |
| `passed` | `Boolean` | 是否满足 |
| `level` | `String` | `HIGH` / `MID` / `LOW`（未满足时的影响级别） |
| `detail` | `String?` | 不满足项说明 / 通过说明（如「证件已于 2026-01-01 过期」） |
| `checkedAt` | `DateTime @default(now())` | 校验时间 |

索引：`@@index([applicationId, stage])`。

写入时机：T1 提交（SUBMIT 关）、T2/T3 一审（FIRST_REVIEW 关）、T4/T5 补料（MATERIAL 关）、T10 终审（FINAL_REVIEW 关，含实时预检结果）、T10 落地后（SETTLE 关）。

### 5.4 枚举值汇总（单一真源）

**状态（6）**：`FIRST_PENDING` / `FIRST_PASSED` / `FINAL_PENDING` / `APPROVED` / `REJECTED` / `WITHDRAWN`

**流转动作（12）**：`SUBMIT` / `MATERIAL_SUBMIT` / `FIRST_REVIEW_PASS` / `FIRST_REVIEW_REJECT` / `FINAL_REVIEW_PASS` / `FINAL_REVIEW_REJECT` / `FINAL_REVIEW_RETURN` / `WITHDRAW` / `RESUBMIT` / `SETTLE_RETRY` / `REMIND` / `TIMEOUT_ESCALATE`

**落地状态（4）**：`NONE` / `PENDING` / `DONE` / `FAILED`

**操作角色（4）**：`USER` / `AGENT` / `ADMIN` / `SYSTEM`

**阶段（5）**：`SUBMIT` / `FIRST_REVIEW` / `MATERIAL` / `FINAL_REVIEW` / `SETTLE`

**风险/校验旗标（统一码表，修复现状「提交码 ≠ 预检码」不一致）**：

| 码 | 级别 | 产生环节 | 含义 | 现状差异 |
|----|------|----------|------|----------|
| `MATERIAL_MISSING` | HIGH | 提交 / 预检 | 材料缺失 | 双端已有，保留 |
| `NO_REGION` | HIGH | 提交 | 未选区域 | 已有 |
| `NO_AGENT_COVERAGE` | MID | 提交 / 预检 | 辖区无代理商覆盖 | 已有 |
| `DUPLICATE_SUBJECT` | HIGH | 预检 | 证件号命中已入驻主体 | 预检已有；提交侧对应逻辑是**直接拦截**（见下） |
| `DUPLICATE_PENDING` | MID | 预检 | 证件号存在他人在途申请 | 同上 |
| `CERT_EXPIRED` | HIGH | 预检 | 证件已过期 | 预检已有 |
| `ACCOUNT_ABNORMAL` | HIGH | 预检 | 申请人账户非 ACTIVE | 预检已有 |
| `RESUBMIT_HISTORY` | LOW | 预检 | 申请人有历史驳回/撤回 | 预检已有 |
| `REGION_CONFLICT` | HIGH | 提交（agent） | 代理辖区与既有代理商重叠 | 提交侧已有（直接拦截） |

> 阻断类（提交时抛 400，不落旗标）：证件号已入驻主体、证件号他人在途、辖区重叠、材料不完整（强制模式）。

### 5.5 与既有模型的关系

| 模型 | 关系 | 说明 |
|------|------|------|
| `User` | N:1（申请人）；`firstReviewedById/finalReviewedById` → User | 终审通过时 User 落 role/providerStatus/regionPath/agentId/实名 |
| `Message` | 1:N（回执 + 待办 + 超时提醒） | 回执 scope=USER/recipientId=申请人；终审待办 bizType=QUALIFICATION（T10/T11 时 deleteMany 消解） |
| `AuditLog` | 1:N（管理侧审计） | 保留现有 `AGENT_QUALIFICATION_FIRST_REVIEW` / `ADMIN_QUALIFICATION_*` / `QUALIFICATION_WITHDRAWN`；transition 表面向全角色可视化，二者互补不替代 |
| `ProviderWallet` / `ProviderContract` | 1:1 / 1:N（T10 落地创建） | upsert 幂等 |
| `Region` | regionPath 前缀链 | 归属判定与辖区隔离基础 |

---

## 6. 可观测全链路设计

### 6.1 链路阶段模型（进度 = f(status)）

进度由共享内核纯函数计算，双端共用：

```ts
// packages/qualification/src/progress.ts
export function computeProgress(status: string, materialSubmittedAt: string | null) {
  // 返回 { currentStep, totalSteps: 5, percent, responsible, todo, phase: 'ACTIVE'|'SUCCESS'|'FAILED' }
}
```

| status | currentStep | 进度语义 | responsible | todo（待办文案 key） |
|--------|-------------|----------|-------------|----------------------|
| `FIRST_PENDING` | 2 | 步骤 1 完成，步骤 2 进行中 | `AGENT` | `todo.firstReview`（等待辖区代理商初审） |
| `FIRST_PASSED` | 3 | 步骤 2 完成，步骤 3 进行中 | `USER` | `todo.material`（请补充资料并提交终审） |
| `FINAL_PENDING` | 4 | 步骤 3 完成，步骤 4 进行中 | `ADMIN` | `todo.finalReview`（等待管理总台终审） |
| `APPROVED` | 5 | 全部完成（settleStatus=DONE） | — | `todo.done` |
| `APPROVED` + `settleStatus=FAILED` | 5 | 步骤 5 异常 | `ADMIN` | `todo.settleRetry`（权益开通异常，待重试） |
| `REJECTED` / `WITHDRAWN` | 中断于所在步 | 冻结并显示结果横幅 | `USER`（可选重提） | `todo.resubmit` |

材料前置（M3）兼容：`FIRST_PENDING` 且 `materialSubmittedAt` 非空时，步骤 3 展示为「已随申请提交」（DONE 样式），不阻塞步骤 2。`FIRST_PASSED` 且材料已齐全时，步骤 3 待办文案为「确认提交终审」（confirmOnly 路径）。

### 6.2 待办事项与责任方矩阵

| 当前状态 | 待办事项 | 责任方 | 投递方式 |
|----------|----------|--------|----------|
| `FIRST_PENDING` | 一审 | AGENT（辖区命中）；无覆盖时 ADMIN 代位 | 【新增】辖区命中即投递一审待办（bizType=QUALIFICATION）；队列可见 |
| `FIRST_PASSED` | 补料/确认提交终审 | USER | 回执消息（现有 FIRST_PASSED 通知） |
| `FINAL_PENDING` | 终审 | ADMIN | 待办消息（现有，T4 时投递，T10/T11 时消解） |
| `APPROVED` + settle FAILED | 落地重试 | ADMIN | 【新增】失败告警消息 + 详情页重试按钮 |
| 任意非终态超时 | 催办响应 / 超时处理 | 当前责任方 | 【新增】TIMEOUT_ESCALATE 提醒 + 升级 |
| `REJECTED`/`WITHDRAWN` | 可选重提 | USER | 回执含原因与重提入口 |

### 6.3 前端组件设计（双端共用视觉规范，各自实现）

| 组件 | 位置 | 职责 | 关键 testid |
|------|------|------|-------------|
| `UpgradeProgressTracker` | web `user/UpgradeProgress.tsx` / admin `components/qualification/ProgressTracker.tsx` | 5 步步骤条：当前节点高亮、已完成打勾、失败步红标、超时步沙漏标 | `upgrade-progress`、`upgrade-step-<n>` |
| `TransitionTimeline` | admin `components/qualification/Timeline.tsx`（web 复用同源） | 流转时间线：每条 = 动作徽章 + from→to + 操作人/角色 + 时间 + 原因 + 快照摘要 | `transition-item-<id>` |
| `StageRequirementsPanel` | 双端 | 逐环节手风琴：资格要求清单 + 校验结果 + 不满足项说明（第 7 章） | `stage-panel-<stage>`、`stage-check-<itemCode>` |
| `RiskFlagList` | admin 详情页 | 统一码表渲染风险旗标（修复现状 admin RISK_TEXT 缺 5 个码导致透传原始码的问题） | `risk-flag-<code>` |

展示规则：申请端默认看进度 + 本人相关流转（脱敏：不展示审核人手机号等）；审批端看全量流转 + 快照 + 校验结果。

---

## 7. 结构化阶段资格信息

### 7.1 设计

- **静态要求定义**（代码配置，`packages/qualification/src/stage-requirements.ts`）：每个 stage 一张要求清单，项 = `{ itemCode, title, required, verify, failHint }`。
- **动态校验结果**：`QualificationStageCheck` 行（5.3）+ 终审实时预检（现有 `precheck` 端点升级为统一码表输出）。
- **呈现**：`StageRequirementsPanel` 逐环节展开，显示「要求项 / 是否必填 / 校验结果 ✓或✗ / 不满足项说明」。

### 7.2 要求项定义表（provider kind）

**Stage `SUBMIT`（提交申请）**

| itemCode | 要求 | 必填 | 校验方式 | 不满足时说明（failHint） |
|----------|------|------|----------|--------------------------|
| `SUB_REASON` | 申请理由 | 是 | 非空且 ≤500 字 | 请填写申请理由 |
| `SUB_SCOPES` | 服务类型 ≥1 | 是（provider） | serviceScopes 非空且合法 | 请至少选择一项服务类型 |
| `SUB_REGION` | 开展服务区域 | 是 | regionPath 非空 | 请选择开展服务的区域 |
| `SUB_CERT_UNIQUE` | 证件主体唯一 | 是 | 证件号未命中已入驻/他人在途 | 该证件号码已是平台入驻主体 / 已有在途申请 |
| `SUB_MATERIALS` | 主体材料六项 | 分级 | `MATERIALS_REQUIRED` 强制；否则「填了须填全」 | 资料不完整，请补充：{missing} |

**Stage `FIRST_REVIEW`（代理商一审）**

| itemCode | 要求 | 校验方式 | 不满足时说明 |
|----------|------|----------|--------------|
| `FR_MATERIALS` | 材料完整性（一审审真材料，M3 前置） | 六项齐全 | 材料缺失：{missing} |
| `FR_REGION` | 区域归属确认 | 申请 regionPath 落在审方辖区前缀内 | 超出辖区范围 |
| `FR_CERT` | 主体唯一性复核 | 证件号无冲突 | 疑似重复主体 |

**Stage `MATERIAL`（补充材料）**

| itemCode | 要求 | 校验方式 |
|----------|------|----------|
| `MAT_NAME` | 申请人姓名 | 非空 |
| `MAT_PHONE` | 联系手机 | `/^\d{11}$/` |
| `MAT_CERT_TYPE` | 证件类型 | 枚举合法 |
| `MAT_CERT_NO` | 证件编号 | 非空 |
| `MAT_CERT_EXPIRE` | 有效期 | `certExpire` 非空或 `certLongTerm` |
| `MAT_ATTACHMENTS` | 资质附件 | 数组非空 |

**Stage `FINAL_REVIEW`（总台终审）** = 现有 precheck 升级（统一码表 + 落库 stageCheck）

| itemCode | 要求 | 级别 |
|----------|------|------|
| `FX_DUPLICATE_SUBJECT` / `FX_DUPLICATE_PENDING` / `FX_CERT_EXPIRED` / `FX_MATERIAL_MISSING` / `FX_NO_AGENT_COVERAGE` / `FX_ACCOUNT_ABNORMAL` / `FX_RESUBMIT_HISTORY` | 见 5.4 码表 | HIGH/MID/LOW |
| `FX_FIRST_PASSED` | 一审已通过（status=FINAL_PENDING） | HIGH |
| `FX_MATERIAL_SUBMITTED` | 材料已正式提交 | HIGH |

**Stage `SETTLE`（资格落地）** = 4.4 清单 S1–S6 逐项回填 `passed` + `detail`。

---

## 8. 接口设计

### 8.1 申请端（web，`/api/user`）

| 方法 | 路径 | 角色 | 说明 | 变更 |
|------|------|------|------|------|
| GET | `/qualifications` | USER/AGENT/ADMIN | 我的申请列表；响应项增补 `code`、`progress`、`responsible` | 增强 |
| GET | `/qualifications/:id` | USER/AGENT/ADMIN | 申请端详情：材料 + `transitions` + `stageChecks` + `progress` + `precheck`（脱敏） | 【新增】 |
| POST | `/qualifications` | 同上 | 提交（T1）；入参增补 `resubmitOfId`（已有）；响应对接 T1 副作用 | 增强 |
| POST | `/auth/apply-provider` | USER | **旧入口（待收敛）**：现仅收 `serviceRoles` 建单；P1 起改为转发正规入口全量校验或下线 | 收敛 |
| POST | `/qualifications/:id/fill` | 同上 | 补料/确认（T4/T5）；入参增补 `confirmOnly?: boolean`（材料已齐全时免重填直接进终审） | 增强 |
| DELETE | `/qualifications/:id` | 同上 | 撤回（T8） | 现状 |
| POST | `/qualifications/:id/remind` | USER（可代操作） | 催办（T14） | 【新增】 |
| POST | `/qualifications/:id/resubmit` | USER | 重提便捷入口（等价 POST `/qualifications` + `resubmitOfId`） | 【新增，可选】 |

### 8.2 审批端

| 方法 | 路径 | 角色 | 说明 | 变更 |
|------|------|------|------|------|
| GET | `/agent/qualifications` | AGENT/ADMIN | 辖区一审队列（regionPath 前缀隔离；默认隐藏 WITHDRAWN） | 现状 |
| PATCH | `/agent/qualifications/:id/review` | AGENT/ADMIN | 一审（T2/T3）；辖区越权 403；状态守卫（仅 FIRST_PENDING） | 增强：条件更新防并发 |
| PATCH | `/agent/qualifications/batch-review` | AGENT/ADMIN | 批量一审；逐条状态守卫，失败项进 `failed[]` | 现状 |
| GET | `/admin/qualifications` | ADMIN | 总台队列（status/kind 筛选） | 增强：响应带 `code/progress` |
| GET | `/admin/qualifications/:id` | ADMIN | 终审详情：材料 + 审核人 + `transitions` + `stageChecks` + `historyCount` + `notifiedAt` | 增强 |
| GET | `/admin/qualifications/:id/precheck` | ADMIN | 风险预检（统一码表输出） | 增强 |
| POST | `/user/qualifications/:id/review` | ADMIN | 终审（T10/T11）。**新参数 `decision?: 'PASS'\|'REJECT'\|'RETURN'`**；兼容旧 `pass`/`final`；RETURN = T12 打回 | 增强 |
| POST | `/admin/qualifications/:id/settle-retry` | ADMIN | 落地重试（T13） | 【新增】 |
| GET | `/admin/agent-review-quality` | ADMIN | 一审质量护栏（现状保留） | 现状 |

> 路径说明：终审端点现状挂在 `/api/user/qualifications/:id/review`（ADMIN 专用），本次不迁移路径，避免破坏现有前端；新增端点统一挂 `/api/admin/`。

### 8.3 详情响应结构（双端对齐）

```json
{
  "id": "cuid",
  "code": "QA-261025-9F3K",
  "kind": "provider",
  "status": "FINAL_PENDING",
  "settleStatus": "NONE",
  "progress": { "currentStep": 4, "totalSteps": 5, "percent": 60, "responsible": "ADMIN", "todoKey": "todo.finalReview", "phase": "ACTIVE" },
  "stages": [
    { "step": 1, "stage": "SUBMIT", "status": "DONE", "at": "2026-10-20T10:00:00+08:00", "actorName": "申请人" },
    { "step": 2, "stage": "FIRST_REVIEW", "status": "DONE", "at": "2026-10-21T09:12:00+08:00", "actorName": "王代理" },
    { "step": 3, "stage": "MATERIAL", "status": "DONE", "at": "2026-10-21T11:40:00+08:00" },
    { "step": 4, "stage": "FINAL_REVIEW", "status": "ACTIVE", "overdue": false, "dueAt": "2026-10-24T11:40:00+08:00" },
    { "step": 5, "stage": "SETTLE", "status": "PENDING" }
  ],
  "transitions": [
    { "id": "cuid", "fromStatus": "INIT", "toStatus": "FIRST_PENDING", "action": "SUBMIT", "actorName": "申请人", "actorRole": "USER", "reason": "用户自助提交入驻服务商申请", "createdAt": "..." },
    { "id": "cuid", "fromStatus": "FIRST_PENDING", "toStatus": "FIRST_PASSED", "action": "FIRST_REVIEW_PASS", "actorName": "王代理", "actorRole": "AGENT", "reason": "材料合规，同意上报", "createdAt": "..." }
  ],
  "stageChecks": [
    { "stage": "FINAL_REVIEW", "itemCode": "FX_CERT_EXPIRED", "passed": true, "level": "HIGH", "detail": "证件在有效期内" }
  ],
  "riskFlags": ["NO_AGENT_COVERAGE"],
  "historyCount": 1,
  "notifiedAt": "2026-10-21T09:12:33+08:00"
}
```

### 8.4 错误码（新增/规范化）

| 场景 | HTTP | message | 出现于 |
|------|------|---------|--------|
| 状态守卫冲突（并发/重复审核） | 409 | `申请状态已变更，请刷新后重试` | 一审/终审条件更新零命中 |
| 越权辖区 | 403 | `超出辖区范围` | 一审 |
| 驳回无原因 | 400 | `请填写驳回原因` | T3/T6/T11/T12 |
| 打回无原因 | 400 | `请填写打回原因（整改要求）` | T12 |
| 当前阶段不可操作 | 400 | `当前申请状态不可<动作>` | 各流转守卫 |
| 证件重复/辖区重叠/材料不全 | 400 | 见 7.2 failHint | T1/T9 |
| 落地重试条件不满足 | 400 | `当前申请无需重试落地` | T13（settleStatus≠FAILED） |

---

## 9. 关键交互与时序

### 9.1 主链路（正常路径）

```
USER                AGENT                 ADMIN                SYSTEM
 │ 提交申请 T1        │                     │                    │
 │──────────────────▶│ 创建 FIRST_PENDING    │                    │
 │                   │ 一审 T2/T3           │                    │
 │                   │──── 辖区队列可见 ───▶│                    │
 │  ◀── 回执（FIRST_PASSED，现有通知）──│                     │
 │ 补料/确认 T4       │                     │                    │
 │────────────────────────────────────────▶│ 投递终审待办        │
 │                   │                     │ 终审 T10            │
 │                   │                     │──── 资格落地 S1–S5 ▶│
 │  ◀────────────── 回执（APPROVED + notifiedAt）─────────────│
 │                   │                     │ 删除终审待办        │
```

### 9.2 驳回与重提

```
USER                AGENT/ADMIN            SYSTEM
 │ 提交 T1            │                     │
 │                   │ 驳回 T3/T11（原因必填）│
 │  ◀── 回执（REJECTED + 原因）───────────│
 │ 重提 T9（resubmitOfId=旧单）            │
 │───────────────────────────────────────▶│ 新建 FIRST_PENDING，旧单保留 REJECTED
 │                   │                     │ historyCount +1（终审参考）
```

### 9.3 撤回与打回

```
撤回 T8：USER → DELETE → 状态守卫（仅非终态）→ WITHDRAWN + AuditLog + transition；不发回执。
打回 T12：ADMIN 终审页选「打回补资料」→ 原因必填 → FINAL_PENDING → FIRST_PASSED + transition + 回执（待补资料）；
         用户补料 T4 再次进入 FINAL_PENDING，待办自然重建。
```

### 9.4 超时与催办

```
SYSTEM 周期扫描（建议 5 分钟粒度）：
  for each 非终态申请：
    stageEnteredAt = 最新一条进入当前状态的 transition.createdAt
    if now - stageEnteredAt > SLA[stage]:
       写 transition(action=TIMEOUT_ESCALATE, actorRole=SYSTEM)
       提醒当前责任方；FIRST_REVIEW 超时升级通知总台（NO_AGENT_COVERAGE 场景重点）
       ★ 不自动通过、不自动驳回（人工裁定原则）
USER 催办 T14：POST /remind → transition(action=REMIND) + 责任方提醒消息；频次限制（如 24h 内同环节最多 1 次，409/429 提示）。
```

---

## 10. 异常与边界处理

### 10.1 审批超时

| 项 | 规则 |
|----|------|
| SLA 定义 | `FIRST_REVIEW` 48h；`FINAL_REVIEW` 72h；`MATERIAL` 不设 SLA（申请人自主，仅展示停留时长） |
| 超时标记 | 详情响应 `stages[].overdue=true` + `dueAt`；前端步骤条沙漏标 |
| 超时动作 | TIMEOUT_ESCALATE 流转记录 + 责任方提醒 + 一审超时升级总台 |
| 超时不等于结果 | 超时**不**产生 APPROVED/REJECTED；申请保持非终态，直至人工处理 |
| 配置化 | SLA 常量化于共享内核（`SLA_HOURS`），预留运营配置入口（P3） |

### 10.2 异常中断（部分失败）

| 中断点 | 现象 | 恢复规则 |
|--------|------|----------|
| T10 落地中途失败（如 S2 后抛错） | status=APPROVED 但身份/权益不全 | `settleStatus=FAILED` + `settleError`；详情页展示「权益开通异常」+ 重试按钮（T13）；S1–S5 全部幂等可重放 |
| 回执/待办投递失败 | 状态已变更但用户无感知 | 通知写入 try/catch + 错误日志；`notifiedAt` 为空即「未通知」，管理端可见并提供补发入口（P2） |
| 进程在两段事务之间崩溃 | status 已改、transition 未落 | 迁移期兼容：启动时对 `status` 与最新 transition 不一致的单据补写补偿记录（actorRole=SYSTEM, action=同状态自环）；目标态由 I2 同事务消除 |
| 一审/终审并发双提交 | 两个审核人同时操作 | 条件更新（`updateMany where {id, status: <期望>}`），零命中返回 409（见 8.4） |

### 10.3 驳回、撤回、重提规则汇总

| 规则 | 条款 |
|------|------|
| 驳回原因 | 一审/终审/打回均必填；随回执发送给申请人 |
| 驳回后身份 | 不变（仍为 USER）；不清理已上传材料（重提时回填） |
| 撤回窗口 | 仅 FIRST_PENDING/FIRST_PASSED；撤回后不可再审 |
| 重提 | 建新单 + `resubmitOfId`；全量重走 T1 校验；层次（kind）须一致；旧单永不物理删除 |
| 重提次数 | `historyCount`（REJECTED+WITHDRAWN 计数）供终审参考；不设上限 |

### 10.4 边界场景清单

| 场景 | 处理 |
|------|------|
| 用户无辖区覆盖（NO_AGENT_COVERAGE） | 不阻断提交；终审参考旗标；一审待办改投总台代位（P2） |
| AGENT 无 regionPath | 一审 403「代理商未配置辖区」；队列返回空 |
| ADMIN 代操作提交（UpgradeActions） | 走 `/user/qualifications` + `userId`（resolveTarget 鉴权），与用户自助同链路 |
| 已是服务商再申请 | 转扩展业务管线（`pendingServiceRoles` 审核），不新建入驻单 |
| providerStatus 审核中再申请 | 400「您的服务商资质正在审核中」 |
| 终审通过时材料笔误 | `corrections` 合并非空字段（现状保留），变更写入 transition.snapshot |
| 申请单号展示 | 统一 `code`（`QA-YYMMDD-XXXX`）；JOIN 隧道保留既有 `JA-` 号，不混用 |
| 大量在途单扫描 | transition 表按 `(applicationId, createdAt)` 索引；超时扫描按 status 过滤 + 分页 |

---

## 11. 数据表与迁移设计

### 11.1 迁移清单

按项目迁移铁律执行：手写 `migration.sql` → `prisma db execute --file` → `prisma migrate resolve --applied` → `prisma generate`（generate 遇 EPERM 先停 watchdog + node）。

**迁移文件**：`20261026120000_qualification_pipeline/migration.sql`

```sql
-- 1. QualificationApplication 新增字段
ALTER TABLE "QualificationApplication" ADD COLUMN "code" TEXT;
ALTER TABLE "QualificationApplication" ADD COLUMN "settle_status" TEXT NOT NULL DEFAULT 'NONE';
ALTER TABLE "QualificationApplication" ADD COLUMN "settle_error" TEXT;
ALTER TABLE "QualificationApplication" ADD COLUMN "settled_at" TIMESTAMP(3);
CREATE UNIQUE INDEX "QualificationApplication_code_key" ON "QualificationApplication"("code");

-- 2. 状态流转记录
CREATE TABLE "QualificationTransition" (
    "id" TEXT NOT NULL,
    "application_id" TEXT NOT NULL,
    "from_status" TEXT NOT NULL,
    "to_status" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "actor_role" TEXT NOT NULL,
    "actor_name" TEXT,
    "reason" TEXT,
    "snapshot" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "QualificationTransition_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "QualificationTransition_application_id_created_at_idx" ON "QualificationTransition"("application_id", "created_at");
CREATE INDEX "QualificationTransition_action_idx" ON "QualificationTransition"("action");
CREATE INDEX "QualificationTransition_actor_id_idx" ON "QualificationTransition"("actor_id");

-- 3. 阶段校验结果
CREATE TABLE "QualificationStageCheck" (
    "id" TEXT NOT NULL,
    "application_id" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "item_code" TEXT NOT NULL,
    "passed" BOOLEAN NOT NULL,
    "level" TEXT NOT NULL,
    "detail" TEXT,
    "checked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "QualificationStageCheck_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "QualificationStageCheck_application_id_stage_idx" ON "QualificationStageCheck"("application_id", "stage");
```

（本项目迁移无外键 DDL，与既有约定一致；子表清理走显式 `deleteMany`。）

### 11.2 历史数据回填（backfill 脚本，一次性）

| 目标 | 规则 |
|------|------|
| `code` | `QA-<YYMMDD(createdAt)>-<id尾4大写>`；空/冲突时追加随机位保唯一 |
| `settleStatus` | `status=APPROVED` → `DONE`；其余 → `NONE` |
| `transitions` | 按 `createdAt` 合成 `SUBMIT`；有 `firstReviewedAt` 且 status∈{FIRST_PASSED,FINAL_PENDING,APPROVED} 合成 `FIRST_REVIEW_PASS`；status=REJECTED 且有 firstReviewedAt 合成 `FIRST_REVIEW_REJECT`（reason=reviewNote）、有 finalReviewedAt 合成 `FINAL_REVIEW_REJECT`；status=WITHDRAWN 合成 `WITHDRAW`；status=APPROVED 合成 `FINAL_REVIEW_PASS`（按 finalReviewedAt） |
| `stageChecks` | 不回填（仅对新流转生效；历史单的 MATERIAL/FINAL_REVIEW 关按需实时计算呈现） |

### 11.3 索引与查询要点

- 一审队列：`(status, kind)` + regionPath 前缀（现状 `@@index([kind, status])` 保留）。
- 超时扫描：按 `status IN (非终态)` 分页 + 每单取最新 transition 计算停留时长；禁止全表内存计算。
- 申请人历史：`(userId, status)` 统计 `historyCount`（现状 `@@index([userId])` 保留）。
- 证件查重：`@@index([certNo])`（现状保留）。

---

## 12. 实施计划与验收要点

| 阶段 | 内容 | 涉及文件 | 验收要点 |
|------|------|----------|----------|
| P0 数据与留痕 | 迁移 + 回填；所有写 `status` 路径同事务落 transition；`code` 生成；`settleStatus` 引入；条件更新防并发 | server：三个 controller + prisma | 任一状态变更都能查到对应 transition；并发双审返回 409；旧数据回填后 code 唯一 |
| P1 可视化 | 共享内核包 `@h5design/qualification`；申请端进度条 + 详情；审批端时间线 + 阶段面板；统一状态文案与风险旗标码表 | packages/qualification（新）；web Apply/NoticeFillPage；admin qualificationDetail/agentQualifications/qualificationReview | 双端同一状态文案一致（I9）；进度计算与状态机一致；时间线含操作人/时间/原因/快照；admin RISK_TEXT 全覆盖 5.4 码表 |
| P2 完备链路 | confirmOnly 补料确认；T12 打回；T14 催办；T15 超时扫描与升级；一审待办投递；落地失败重试入口 | server + 双端 | 超时不自动裁定；打回后补料可再进终审；settle FAILED 可重试至 DONE |
| P3 收敛与配置 | 抽取 `QualificationPipelineService` 收敛全部流转；SLA 运营配置化；通知补发入口 | server 重构 | 控制器无直连 `qualificationApplication.update`；回归既有 E2E 全绿 |

**E2E 验收要点（脚本进 `scripts/`，沿用防泄漏三件套）**：

1. 主链路：提交 → 一审通过 → 补料 → 终审通过 → role=SERVICE_PROVIDER + 钱包 + 合同 + settleStatus=DONE；
2. transition 记录数量与动作序列与状态机一致（含自环记录）；
3. 驳回必填原因（空原因 400）；打回后状态回退且可再次进入终审；
4. 撤回窗口外撤回 400；重提生成新单且旧单终态不变、historyCount+1；
5. 辖区越权一审 403；并发双审 409；
6. 双端状态文案与进度步数一致（I9/I6）；
7. 超时扫描产生 TIMEOUT_ESCALATE 记录且 status 不变。

---

## 13. 附录

### 13.1 现状实现位置索引（改造基线）

| 功能 | 文件 | 关键行 |
|------|------|--------|
| 提交（T1） | `apps/server/src/console/user-console.controller.ts` | `createQualification`（约 1173–1330） |
| 提交（旧入口，待收敛） | `apps/server/src/auth/auth.controller.ts` → `auth.service.ts` | `POST /auth/apply-provider`（约 92–99 行）→ `applyForProvider`（约 311–355） |
| 补料（T4/T5） | `apps/server/src/console/user-console.controller.ts` | `fillQualification`（约 1784–1840） |
| 撤回（T8） | 同上 | `withdrawQualification`（约 1489–1519） |
| 一审（T2/T3） | `apps/server/src/console/agent-console.controller.ts` | `reviewQualification`（约 575–624）、`batchReviewQualification`（约 934+） |
| 终审（T10/T11） | `apps/server/src/console/user-console.controller.ts` | `reviewQualification`（约 1543–1642）、`applyQualificationResult`（约 1697–1781）、`notifyQualificationResult`（约 1648–1689） |
| 总台队列/详情/预检 | `apps/server/src/admin/admin.controller.ts` | `listQualifications`（142）、`getQualification`（197）、`precheckQualification`（242）、`agentReviewQuality`（326） |
| 申请端 UI | `apps/web/src/user/Apply.tsx`、`NoticeFillPage.tsx` | 状态 map 91–109 行 |
| 审批端 UI | `apps/admin/src/pages/qualificationDetail.tsx`、`agentQualifications.tsx`、`qualificationReview.tsx`、`components/user/UpgradeActions.tsx` | STATUS_TEXT 各一份 |

### 13.2 兼容矩阵（接口演进）

| 旧调用 | 新语义 | 兼容期 |
|--------|--------|--------|
| `POST /user/qualifications/:id/review {pass:true, final:true}` | `decision:'PASS'` | 长期兼容（等价映射） |
| `{pass:false, final:true}` | `decision:'REJECT'` | 长期兼容 |
| `{pass:true, final:false}`（ADMIN 一审） | 一审通过（T7） | 长期兼容 |
| `{pass:false, final:false}` | 一审驳回（T6） | 长期兼容 |
| `{decision:'RETURN'}` | T12 打回 | 【新增】 |

### 13.3 共享内核包草案（`packages/qualification`）

```
packages/qualification/
  src/
    status.ts          # QUALIFICATION_STATUS / STATUS_META（术语、类别、责任方、todoKey）
    actions.ts         # TRANSITION_ACTIONS + 每动作的 from/to/必填项声明
    progress.ts        # computeProgress(status, materialSubmittedAt, settleStatus)
    stage-requirements.ts # STAGE_REQUIREMENTS（7.2 要求项定义）
    risk-flags.ts      # RISK_FLAG_REGISTRY（5.4 统一码表）
    sla.ts             # SLA_HOURS
    types.ts           # Transition / StageCheck / Progress 类型
  package.json         # name: @h5design/qualification（无运行时依赖，纯 TS）
```

> 遵循共享包铁律：不得依赖宿主 Tailwind；UI 组件一律内联 style；改后必须重建 dist 并跑 `pnpm --filter @h5design/qualification run typecheck`。

---

**结语**：本文档以现状代码为唯一事实基线，将「终端用户升级服务商」管线规范为「六状态机 + 全量流转记录 + 五阶段可观测 + 双端同源术语」的标准化链路。实施按 P0→P3 推进，每阶段可独立验证；全程遵循人工裁定、软终态重提、辖区隔离、单一活跃申请四项铁律，确保链路完整、全程可追溯。
