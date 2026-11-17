# 长文本标准化模块 + AI 润色接入 · 开发规范

> **文档版本**：v1.0.0
> **最后更新**：2026-11-14
> **状态**：待评审（评审通过后进入分阶段实施）
> **代码基线**：`apps/web`（React18 + Vite + Tailwind，原生 `<textarea>`）、`apps/admin`（React + Refine + antd v5，`Input.TextArea`）、`apps/server`（NestJS + Prisma + PostgreSQL）
> **上位约束**（来自项目记忆，本次改造红线）：
> 1. 保持原有**数据绑定、校验规则、提交流程完全不变** —— 每个文本框只是「同契约替换」，禁止改动父组件的 state / Form.Item 绑定 / 提交 payload / 校验规则。
> 2. 四视角（USER / SERVICE_PROVIDER / AGENT / ADMIN）所有引用该标准化模块的长文本框统一行为。
> 3. 改动须可灰度、可回滚，每替换一处都需 `_verify_*` 双端一致性验收。

---

## 0. 目标与视觉规范（依据附件）

将「承载描述性长文本（约 200 字以上）」的文本框统一抽取为**标准化长文本模块**，并内置 **AI 润色**能力：

- **触发位置**：文本框**右下角**内嵌一个星形闪光图标按钮（附件 image#2 / #4）。
- **字符计数**：右下角显示 `当前字数 / 上限`（如 `0 / 500`），与现有 web 计数风格一致（附件 image#1）。
- **状态机**：`idle → loading → polished | error → idle`。
  - `loading`：图标变为旋转 spinner，禁止重复触发，文本框可只读遮蔽。
  - `polished`：润色结果**直接回填**到当前文本框（即「采纳」= 实时生效，随表单一并提交）；同时右下角出现**撤回（逆时针弯箭头）图标**（附件 image#3 / #5）。
  - `error`：行内错误提示 + 轻提示（toast），文本框内容保持不变，按钮回到 `idle`。
- **回退交互**：点击撤回图标 → 还原为润色前原文，撤回图标消失，回到 `idle`。
- **多语言**：按钮 tooltip / 状态文案须走 i18n（6 语言含 RTL），新增键集中在 `common:aiPolish.*` 与 `admin:aiProvider.*`。

---

## 1. 改动范围清单（涉及文件与场景）

扫描口径：web 原生 `<textarea>`（13 处，11 文件）；admin `Input.TextArea`（25 处，24 文件）。以下仅列入「描述性长文本」场景；纯展示型（如 `Reviews.tsx` 评论列表只读渲染）不入改造清单。

> 每个场景在 §5.3 映射到统一的**调用场景键**（如 `apply_reason` / `review_opinion` / `feedback` / `complaint` / `service_intro` / `message` / `note` / `comment`），供「渲染角色设置」按场景绑定人设与约束；下方表格的「场景」列即对应这些键。

### 1.1 web 端（原生 `<textarea>`，全部非 antd，可直接替换为 `LongTextInput`）

| # | 文件:行 | 场景 | 字段/语义 | 字数上限 | Form 绑定 | 优先级 |
|---|---------|------|-----------|----------|-----------|--------|
| W1 | `apps/web/src/user/ApplyForm.tsx:1104` | 业务申请 · 申请说明 | `reason` | 500 (`MAX_REASON`) | 受控 state `reason` | P0 |
| W2 | `apps/web/src/user/Feedback.tsx:130` | 我的反馈 · 反馈内容 | `content` | 无（建议补 1000） | 受控 state `content` | P0 |
| W3 | `apps/web/src/user/NewSocialCircle.tsx:251` | 社交圈 · 圈子简介/描述 | circle desc | 待定 | 受控 state | P1 |
| W4 | `apps/web/src/user/SocialCircleDetail.tsx:617` | 社交圈详情 · 描述编辑 | desc | 待定 | 受控 state | P1 |
| W5 | `apps/web/src/user/SocialCircleDetail.tsx:1250` | 社交圈详情 · 行内编辑描述 | `editDesc` | 待定 | 受控 state | P1 |
| W6 | `apps/web/src/user/CollectFieldDesigner.tsx:87` | 采集字段设计 · 字段说明 | field desc | 待定 | 受控 state | P2 |
| W7 | `apps/web/src/user/collectFieldPreview.tsx:162` | 采集字段预览 · 备注 | preview note | 待定 | 受控 state | P2 |
| W8 | `apps/web/src/user/GuestListEditor.tsx:526` | 宾客名单 · 宾客备注 | guest note | 待定 | 受控 state | P2 |
| W9 | `apps/web/src/wizard/QuickMakeWizard.tsx:212` | 快速制作 · 文案/描述 | wizard desc | 待定 | 受控 state | P2 |
| W10 | `apps/web/src/pages/Onboarding.tsx:327` | 新手引导 · 自述 | onboarding bio | 待定 | 受控 state | P2 |
| W11 | `apps/web/src/pages/ProjectList.tsx:544` | 作品列表 · 项目描述 | project desc | 待定 | 受控 state | P2 |
| W12 | `apps/web/src/user/shared.tsx:988` | 共享文本输入（需现场确认语义） | shared text | 待定 | 受控 state | P2（先确认） |

> 说明：web 所有 `<textarea>` 均为受控组件（`value` + `onChange`），替换 `LongTextInput` 时**仅需把 `<textarea .../>` 换成 `<LongTextInput value=... onChange=... maxLength=... />`**，父组件 state / 校验 / 提交逻辑零改动。

### 1.2 运营端（antd `Input.TextArea`，分两类）

**A 类：独立文本框（未包 `Form.Item`）→ 直接替换为 `LongTextArea`（antd 同契约）**

| # | 文件:行 | 场景 | 语义 | 上限 | 优先级 |
|---|---------|------|------|------|--------|
| A1 | `components/detail/ReviewActions.tsx:77` | 审核意见 | review comment | 500 | P0 |
| A2 | `components/detail/DetailDrawer.tsx:174` | 详情描述（disabled） | detail desc | 4000 | P1 |
| A3 | `pages/agentContracts.tsx:424,454` | 代理合同 · 备注/条款 | contract note | 待定 | P1 |
| A4 | `pages/agentQualifications.tsx:392` | 代理商资质说明 | qual desc | 待定 | P1 |
| A5 | `pages/agentWithdrawReview.tsx:332` | 提现审核意见 | withdraw review | 待定 | P0 |
| A6 | `pages/flowTickets.tsx:313` | 流转工单 · 处理备注 | ticket note | 待定 | P1 |
| A7 | `pages/feedback.tsx:308,354` | 反馈处理 · 备注 / 详情描述 | fb note / detail | 2000 | P0 |
| A8 | `components/user/EvalModal.tsx:170` | 用户评价 · 评价内容 | eval content | 待定 | P2 |
| A9 | `pages/messages.tsx:580` | 消息 · 消息内容 | msg content | 4000 | P1 |
| A10 | `pages/agentInvest.tsx:127` | 招商 · 邀请链接（readOnly） | invite url | — | P2 |
| A11 | `pages/agentInvest.tsx:241` | 招商 · 意向说明 | recruit intro | 300 | P1 |
| A12 | `components/user/UpgradeActions.tsx:206` | 角色升级 · 审核意见 | upgrade review | 待定 | P0 |
| A13 | `pages/provider-review.tsx:328,451` | 服务商审核 · 意见 / 驳回原因 | sp review / reject | 待定 | P0 |
| A14 | `pages/providerDetailPages.tsx:230` | 服务商详情 · 协商要点 | negotiate note | 待定 | P1 |
| A15 | `pages/qualificationReview.tsx:540` | 资质审核意见 | qual review | 待定 | P0 |
| A16 | `pages/qualificationDetail.tsx:418,467` | 资质详情 · 备注 | qual note | 待定 | P1 |
| A17 | `pages/account/ProfilePage.tsx:639` | 账户 · 简介/备注 | profile bio | 待定 | P2 |
| A18 | `pages/spInvitationGroups.tsx:238` | 批量请柬 · 分组备注 | group note | 待定 | P2 |
| A19 | `components/ui/RedlineReviewModal.tsx:215` | 红线审核意见 | redline review | 待定 | P1 |
| A20 | `components/ui/ReviewModal.tsx:147` | 通用审核弹窗意见 | review opinion | 待定 | P0 |
| A21 | `pages/user/UserComplaintNew.tsx:148` | 用户投诉 · 投诉内容 | complaint content | 待定 | P0 |
| A22 | `pages/user/UserComplaintDetail.tsx:187` | 用户投诉 · 处理意见 | complaint handle | 待定 | P0 |
| A23 | `pages/user/UserApplyForm.tsx:944` | 用户申请 · 申请说明 | apply reason | 待定 | P0 |
| A24 | `pages/provider/SpApplyForm.tsx:762` | 服务商申请 · 申请说明 | sp apply reason | 待定 | P0 |

**B 类：包在 `Form.Item name=...` 内（强 Form 绑定）→ 替换为 `LongTextArea`（必须保持 `value`/`onChange` 契约与 `Input.TextArea` 完全一致，Form 校验/提交零改动）**

| # | 文件:行 | 场景 | Form 字段 | 上限 | 校验 | 优先级 |
|---|---------|------|-----------|------|------|--------|
| B1 | `pages/providerDetailPages.tsx:420` | 模板简介 | `intro` | 200 | — | P1 |
| B2 | `pages/providerDetailPages.tsx:600` | 服务简介 | `intro` | 60 | required | P1 |
| B3 | `pages/providerSettingsPages.tsx:166` | 资质说明 | `description` | 50 | — | P1 |
| B4 | `pages/providerSettingsPages.tsx:267` | 备注 | `note` | 待定 | — | P1 |
| B5 | `pages/providerSettingsPages.tsx:416` | 向客户发送内容 | (inline) | 500 | — | P1 |
| B6 | `pages/providerSettingsPages.tsx:555` | 反馈内容 | `content` | 1000 | required+max | P1 |
| B7 | `pages/providerSettingsPages.tsx:654` | 申请说明 | `reason` | 500 | — | P1 |
| B8 | `pages/providerPages.tsx:755` | 服务商页 · 描述 | (inline) | 待定 | — | P2 |

> **替换原则（红线）**：B 类必须保持 `<Form.Item name=...><LongTextArea .../></Form.Item>` 结构不变；`LongTextArea` 仅比 `Input.TextArea` 多渲染一个右下角 AI 按钮 + 计数，其余 props（含 `status`、`disabled`、`autoSize`）透传。

### 1.3 不参与改造的排除项

- `Reviews.tsx` 等纯展示列表（只读渲染 `r.content`）——无输入，不改造。
- 单行 `input`（手机号、姓名、标题等短文本）——不在「长文本」范围。
- `agentInvest.tsx:127` 邀请链接只读框——润色无意义，仅保留计数样式，AI 按钮默认关闭（`aiEnabled={false}`）。

---

## 2. 架构与目录

```
packages/long-text/                # 新增共享包（antd-free，web/admin 共用）
  src/
    index.ts
    AiPolishContext.tsx            # 全局开关 + 默认 provider 信息（一次拉取）
    useAiPolish.ts                 # 状态机 hook：idle/loading/polished/error
    AiPolishButton.tsx             # 星形按钮 + spinner + 撤回箭头 + tooltip（纯展示）
    LongTextInput.tsx              # web 用：原生 <textarea> + 计数 + AI 按钮（Tailwind）
    types.ts                       # AiPolishState / VendorPreset 等类型
  package.json                     # name: @h5design/long-text

apps/admin/src/components/ui/
    LongTextArea.tsx               # admin 用：antd Input.TextArea 包裹 + AI 按钮覆盖层（透传全部 antd props）

apps/server/src/ai/                # 新增后端模块
    ai.module.ts
    ai.controller.ts               # /api/ai/polish, /api/admin/ai-providers*
    ai.service.ts                  # OpenAI 兼容代理 + 厂商预设
    ai.dto.ts
    ai-roles.controller.ts         # /api/admin/ai-roles*（渲染角色管理）
    ai-roles.service.ts            # 角色 CRUD + scene→role 解析
    vendor-presets.ts              # openai/google/claude/ollama/ccswitch/custom

apps/admin/src/pages/ai-providers.tsx     # 「AI接入」详情页（模型接入 + 渲染角色设置 双页签）
apps/admin/src/config/resources.tsx       # 注册 admin/ai-providers（平台设置组）
apps/admin/src/App.tsx                    # 路由 + lazy import
apps/admin/src/i18n/locales/*/admin.json  # aiProvider.* / aiRole.* 键（厂商接入 + 渲染角色）
apps/web/src/i18n/locales/*/common.json    # aiPolish.* 键（6 语言含 RTL）
```

依赖：`apps/web` 与 `apps/admin` 在 `pnpm-workspace.yaml` 内新增 `@h5design/long-text`；admin 的 `LongTextArea` 额外依赖 `antd`（已存在）。

---

## 3. 标准化文本模块 · 接口定义

> **类型别名**：`type AiTone = 'formal' | 'concise' | 'warm' | 'polite'`；`type AiSceneKey = 'apply_reason' | 'review_opinion' | 'feedback' | 'complaint' | 'service_intro' | 'message' | 'note' | 'comment'`（调用场景键，与 §5.3 一一对应）。

### 3.1 `LongTextInput`（web 端，原生 textarea 封装）

```ts
interface LongTextInputProps {
  value: string;
  onChange: (v: string) => void;
  maxLength?: number;                 // 默认 500；控制计数上限与硬截断
  rows?: number;                      // 默认 4
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  /** AI 润色入口；默认 true（全局开关关闭时组件内部自动隐藏按钮） */
  aiEnabled?: boolean;
  /** 调用场景键：对应「渲染角色设置」中的场景（如 apply_reason / review_opinion）；
   *  缺省时由组件按所在页面推断，或从 AiPolishContext 取全局默认角色；详见 §5.3。 */
  aiScene?: AiSceneKey;
  /** 显式指定渲染角色 key（覆盖 aiScene 的默认映射），一般无需透传 */
  aiRole?: string;
  /** 语气微调（在角色人设基础上追加）：formal/concise/warm/polite，默认 formal；
   *  与 aiScene/aiRole 正交，可叠加（见 §4.3 系统提示构造）。 */
  aiTone?: AiTone;
  /** 透传到原生 textarea 的其余属性（onBlur、name 等） */
  textareaProps?: React.TextareaHTMLAttributes<HTMLTextAreaElement>;
  /** 可选：校验错误态（红框），与现有 fieldErrors 对接 */
  error?: string;
}

// 事件：无独立回调；润色/回退均在组件内部完成，最终仍通过 onChange 把文本回流给父组件。
// 即「采纳」= onChange(polished)，「回退」= onChange(original)。
```

**行为契约**：`value`/`onChange` 与现有 `<textarea value onChange>` 完全同构 → 父组件 state/校验/提交零改动。

### 3.2 `LongTextArea`（运营端，antd `Input.TextArea` 同契约封装）

```ts
import type { TextAreaProps } from 'antd';

interface LongTextAreaProps extends Omit<TextAreaProps, 'onChange'> {
  value?: string;
  onChange?: (e: React.ChangeEvent<HTMLTextAreaElement>) => void; // 与 antd 完全一致
  aiEnabled?: boolean;
  aiScene?: AiSceneKey;
  aiRole?: string;
  /** 语气微调（在角色人设基础上追加）：formal/concise/warm/polite，默认 formal；与角色正交 */
  aiTone?: AiTone;
  /** 覆盖层定位容器类名（默认相对父级 Panel 定位） */
  wrapClassName?: string;
}
// 透传 rows / maxLength / placeholder / disabled / status / autoSize / showCount 等全部 antd props
// Form.Item 用的就是 value/onChange 契约 → 直接替换 Input.TextArea 即可，Form 校验与提交不变
```

### 3.3 `useAiPolish` hook（共享状态机）

```ts
type AiPolishState = 'idle' | 'loading' | 'polished' | 'error';

interface UseAiPolishOptions {
  text: string;                       // 当前文本框内容（润色前原文）
  enabled?: boolean;                  // 默认读 AiPolishContext.globalEnabled
  scene?: AiSceneKey;                 // 调用场景键，用于解析渲染角色（见 §5.3）
  role?: string;                      // 显式角色 key，覆盖 scene 映射
  tone?: AiTone;                     // 语气微调（可选，与角色正交）
  onError?: (msg: string) => void;    // 用于 toast；默认内部行内提示
}

interface UseAiPolishResult {
  state: AiPolishState;
  polishedText: string | null;        // 最近一次润色结果
  errorMsg: string | null;
  /** 触发润色：快照原文到 originalText，调用 /api/ai/polish */
  polish: () => Promise<void>;
  /** 回退：恢复 originalText（由调用方 onChange 写回） */
  revert: () => void;
  /** 当前是否可显示「撤回」图标 */
  canRevert: boolean;
}
```

### 3.4 `AiPolishButton`（纯展示组件）

```ts
interface AiPolishButtonProps {
  state: AiPolishState;               // 决定图标：idle=星形 / loading=spinner / polished=撤回箭头 / error=星形(红)
  onPolish: () => void;               // idle/error 时点击 → polish
  onRevert: () => void;               // polished 时点击 → revert
  disabled?: boolean;
  title?: string;                    // i18n tooltip
}
// 视觉：右下角绝对定位，16–20px，星形闪光图标（附件 image#2/#4）；
// loading 时同位置 spinner；polished 时切换为逆时针弯箭头（附件 image#3/#5）。
```

### 3.5 `AiPolishContext`

```ts
interface AiRenderRoleLite {
  key: string;                        // 场景/角色键
  name: string;                       // 展示名
  persona: string;                    // 人设提示词
  defaultTone: AiTone;                // 该角色默认语气
}

interface AiPolishContextValue {
  globalEnabled: boolean;             // 后端是否配置了默认 provider
  defaultVendor?: string;             // 用于按钮 tooltip 提示（如「由 OpenAI 润色」）
  roles: AiRenderRoleLite[];          // 启用的渲染角色（来自 GET /api/ai/roles）
  /** 解析某场景使用的渲染角色：显式 role > scene 映射 > 全局默认角色 > undefined（走通用润色） */
  resolveRole: (scene?: AiSceneKey, role?: string) => AiRenderRoleLite | undefined;
}
// Provider 在应用根部挂载，进入页面时并行 GET /api/ai/config 与 GET /api/ai/roles 一次，缓存结果。
// 未配置默认 provider → globalEnabled=false → 所有 LongText* 自动隐藏 AI 按钮（优雅降级）。
// 角色解析失败（scene 未配置角色）不阻断润色，仅退化为通用润色（tone 仍生效）。
```

---

## 4. 后端「AI 接入」· 接口定义

### 4.1 数据模型（`prisma/schema.prisma`，新增，走手写迁移流）

```prisma
model AiProviderConfig {
  id          String   @id @default(cuid())
  name        String                      // 展示名，如「生产-OpenAI」
  vendor      String                      // openai|google|claude|ollama|ccswitch|custom
  baseUrl     String                      // OpenAI 兼容 /v1 基址
  apiKey      String?                     // ollama 可空
  model       String                      // 模型名，如 gpt-4o-mini / qwen2.5:7b
  isDefault   Boolean  @default(false)
  extra       Json?                        // 厂商扩展（temperature、org 等）
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
}
// 约束：isDefault 全局至多一个（service 层保证切换时互斥）

model AiRenderRole {
  id          String   @id @default(cuid())
  key         String   @unique            // 场景/角色键，如 apply_reason（与 AiSceneKey 一致）
  name        String                      // 展示名，如「申请文书润色师」
  scene       String                      // 适用场景分类键（与调用场景键一致）
  persona     String                      // 系统人设提示词（智能体角色设计核心）
  defaultTone String   @default("formal") // 该角色默认语气：formal/concise/warm/polite
  constraints String?                     // 配置约束说明（如「不得杜撰资质事实」）
  enabled     Boolean  @default(true)
  priority    Int      @default(0)        // 多角色命中同场景时的优先级（大者优先）
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
}
// 约束：key 唯一；同一 scene 可配多个角色，由 priority 决定取用；enabled=false 不参与解析。
```

### 4.2 端点

**用户侧润色（四视角通用，需登录）**

```
POST /api/ai/polish
Auth: Bearer JWT（任意已登录角色）
Body:   { text: string, providerId?: string, scene?: string, role?: string,
          tone?: 'formal'|'concise'|'warm'|'polite', lang?: string }
Resp:   200 { text: string, provider: string, model: string, role?: string, tokens?: number }
Errors: 400 文本为空/超长 | 401 未登录 | 404 无可用 provider（globalEnabled=false）
        429 触发限流 | 502 上游失败（body:{ message }）
// 角色解析优先级：显式 role > scene 映射角色（取 priority 最大） > 全局默认角色 > 无（通用润色，仅 tone 生效）。
// scene/role 与 tone 正交：系统提示 = 角色 persona（+约束） + tone 指令（见 §4.3）。
```

**管理侧 provider 管理（ADMIN 且仅超级管理员）**

```
GET    /api/admin/ai-providers          → AiProviderConfig[]
POST   /api/admin/ai-providers          → 新增（body 见 4.1 字段；isDefault 互斥处理）
GET    /api/admin/ai-providers/:id      → 单条（apiKey 脱敏返回 maskedKey）
PATCH  /api/admin/ai-providers/:id      → 更新（apiKey 仅当非空时覆盖）
DELETE /api/admin/ai-providers/:id      → 删除（默认项删除后置空 default）
POST   /api/admin/ai-providers/:id/test → { ok: boolean, latencyMs?: number, model?: string, error?: string }
GET    /api/ai/config                   → { globalEnabled: boolean, defaultVendor?: string }  // 供前端 Context
GET    /api/ai/roles                    → AiRenderRoleLite[]（enabled=true 的角色，供前端 Context 解析 scene→role）

# 渲染角色（智能体角色设计）管理，ADMIN 且仅超级管理员
GET    /api/admin/ai-roles              → AiRenderRole[]
POST   /api/admin/ai-roles              → 新增（body 见 §4.1 AiRenderRole 字段；key 唯一）
GET    /api/admin/ai-roles/:id          → 单条
PATCH  /api/admin/ai-roles/:id          → 更新（persona/defaultTone/constraints/enabled/priority 等）
DELETE /api/admin/ai-roles/:id          → 删除（仅停用引用，不影响历史润色结果）
```

### 4.3 协议适配（`vendor-presets.ts` + `ai.service.ts`）

统一以 **OpenAI 兼容 `/v1/chat/completions`** 为内部标准；各厂商预设仅差异 `baseUrl` / 鉴权头 / 模型名：

| vendor | baseUrl 默认 | 鉴权 | 备注 |
|--------|-------------|------|------|
| `openai` | `https://api.openai.com/v1` | `Authorization: Bearer` | 标准 |
| `google` | `https://generativelanguage.googleapis.com/v1beta/openai` | `Bearer` | Gemini 的 OpenAI 兼容层 |
| `claude` | `https://api.anthropic.com/v1` | `x-api-key` + `anthropic-version` | 或用户填 OpenAI 兼容网关 |
| `ollama` | `http://localhost:11434/v1` | 无 | 本地，apiKey 可空 |
| `ccswitch` | 用户填（OpenAI 兼容网关） | `Bearer`（可选） | 本地/中转统一接入 |
| `custom` | 用户填 | `Bearer`（可选） | 任意 OpenAI 兼容 |

请求构造（双层组合）：
- 角色层（来自 渲染角色设置，可选）：`system` 以角色 `persona` 为基，追加 `constraints`（如「不得杜撰资质事实；保持原意，不新增未提及信息」）。
- 语气层（可选）：在 system 末尾追加 tone 指令 —— formal=「正式书面」/ concise=「精炼扼要」/ warm=「温和有礼」/ polite=「谦恭得体」。
- 兜底：未解析到角色时，system = 「你是文本润色助手，将用户文本润色为 {tone} 风格，保持原意与语种，仅返回润色后文本，不要解释。」（即原通用润色）。
- `user` = 原文。超时 60s，失败映射为 502。

### 4.4 润色输出纯净契约（P0 后端出口，强制）

> 本节为 §4.3 的**输出侧补充与修订**：system 末尾不再是 tone 指令，而是下述「输出规则｜最高优先级」；超时以 60s 为准。

**契约**：回填到「申请说明」等长文本框的内容，**有且只有对用户原文的改写结果本身**。

- 禁止：标题/提示字样（如 `**润色后的文本：**`、`润色结果：`、`Here is the polished version:`）、解释性说明、修改说明、前后缀、寒暄致谢、代码块、引号/加粗/markdown 等任何额外格式标记。
- 禁止：新增、删减、推断原文未提及的事实、数据、理由、政策依据、称呼、承诺或落款；不得扩写、总结、举例、改变语种。
- 保持：原意、信息范围、语种；只调整措辞、语序、语法、标点与冗余表达。

**两层防线（缺一不可）**

| 层 | 落点 | 职责 |
|----|------|------|
| 语义层 | `ai.service.ts / buildSystemPrompt()` 末尾追加「【输出规则｜最高优先级，覆盖以上全部角色设定与约束】」6 条 | 让模型不产生包装与额外信息；必须放在 persona/constraints **之后**（recency），并显式声明覆盖管理员配置 |
| 结构层 | `ai/polish-output.util.ts / cleanPolishedText()`（唯一真源） | 兜底确定性剥离：纯标题/引导行、代码块围栏、成对引号/加粗包裹、「原文→润色后」分节、尾部说明与寒暄、全段 `>` 引用、单行 `#` 标题符 |

**清洗红线**：`undecorate()` 只用于「整行是否为标签」的判定，判定为正文后**输出原始行**；不做全局 markdown 清洗，不改写正文内部字符；尾部说明仅在「与上文有空行分隔」或命中强特征（`注：` / `说明：`）时剥离，且以剥离后仍有非空正文为前提。

**空值安全**：净化后为空 → 后端抛 `502 AI_UPSTREAM_EMPTY_AFTER_CLEAN`（绝不把空串回填清空原文）；前端 `useAiPolish` 同样拒绝 `!out.trim()` 的结果并进入 error 态。

**验收**：`scripts/_verify_polish_output_clean.mjs`（正向净化 / 空值 / 负向保护 / 源码接线）、`_verify_ai_polish_e2e.mjs` §6.5（脏输出 case）、`_verify_ai_ollama_e2e.mjs` §D（真实思考型模型输出纯净断言）。

---

## 5. 运营端「AI接入」详情页 · 接口定义

### 5.1 路由与资源注册

- `apps/admin/src/config/resources.tsx` 在 `system`（显示名「平台设置」）组内新增：
  ```ts
  { name: 'admin/ai-providers', list: '/admin/ai-providers',
    meta: META('AI接入', 'console', { group: 'system', icon: <ThunderboltOutlined /> }) }
  ```
- `apps/admin/src/App.tsx` 新增 `lazy(() => import('./pages/ai-providers'))` + `<Route path="/admin/ai-providers" .../>`，权限沿用 `settings:manage`（与 `admin/settings` 同口径）。

### 5.2 页面结构（`AiProvidersPage`）

- **顶部**：`PageHead`（标题 `AI接入`，chip `总台 · 平台设置`，sub `配置大模型接入与渲染角色，供全平台长文本框 AI 润色使用`）。
- **页签（Tabs）**：`模型接入`（下方列表区）｜`渲染角色设置`（见 §5.3）。两页签共享同一权限 `settings:manage`。
- **列表区（模型接入）**（`Panel` + `DataTable`）：列 = 名称 / 厂商（带厂商徽标配色）/ 模型 / 默认(星标) / 状态(已连通·未测试·异常) / 操作(编辑·测试·删除·设为默认)。
- **新增/编辑抽屉**（`Drawer` + `Form`）：
  - `name` 名称（必填）
  - `vendor` 厂商（Select：OpenAI / Google / Claude / Ollama / cc-switch / 自定义，选后自动带默认 baseUrl）
  - `baseUrl` 接口地址（必填；ollama 默认 `http://localhost:11434/v1`）
  - `apiKey` 密钥（Password 框，留空表示不填；编辑时留空=不覆盖）
  - `model` 模型名（必填，带厂商示例 placeholder）
  - `isDefault` 设为默认（Switch；开启则互斥关闭其他默认）
  - `extra.temperature` 温度（Slider 0–1，默认 0.3）
  - 底部：「测试连接」按钮（调 `:id/test` 或临时校验）、「保存」
- **测试连接反馈**：inline 状态条（延迟 ms + 模型回显 / 错误原因），不落库。
- **空态**：引导「添加第一个模型接入」。

### 5.3 渲染角色设置（智能体角色设计）

为不同**调用场景**分别定义 AI 润色时的「智能体角色」：人设（persona）、默认语气与配置约束。文本模块按 `aiScene` 命中对应角色，使润色结果在「风格 / 边界 / 合规」上符合该场景预期。

**数据模型**：见 §4.1 `AiRenderRole`（key / name / scene / persona / defaultTone / constraints / enabled / priority）。
**接口**：见 §4.2 `/api/admin/ai-roles*` 与 `/api/ai/roles`。

**页签结构（`AiProvidersPage` 第二页签）**：
- **角色列表**（`Panel` + `DataTable`）：列 = 场景键 / 角色名 / 默认语气 / 约束 / 启用(开关) / 优先级 / 操作(编辑·删除)。
- **新增/编辑抽屉**（`Drawer` + `Form`）：
  - `key` 场景键（需与下方调用场景键一致；唯一）
  - `name` 角色展示名（必填，如「申请文书润色师」）
  - `scene` 适用场景分类（与 key 同源，决定命中范围）
  - `persona` 人设提示词（多行，核心；如「你是一名严谨的申请文书润色师，仅优化表达与条理，不增删事实。」）
  - `defaultTone` 默认语气（Select：formal/concise/warm/polite，默认 formal）
  - `constraints` 配置约束（多行，如「不得杜撰资质、联系方式等未提及信息；保持原文语种。」）
  - `enabled` 启用（Switch，默认开）
  - `priority` 优先级（Number，多角色命中同场景时取大者）
  - 底部：「保存」
- **空态**：引导「为调用场景添加第一个渲染角色」。

**调用场景键与适用边界 / 角色取值 / 配置约束**（与 §1 清单逐项对应）：

| 场景键 | 适用边界（命中文本框） | 角色取值（默认建议） | 配置约束（建议） |
|--------|------------------------|----------------------|------------------|
| `apply_reason` 申请说明 | W1、A23、A24、B7 | 申请文书润色师 | 不杜撰资质/业绩；保持事实与语种；不替用户承诺。 |
| `review_opinion` 审核意见 | A1、A5、A12、A13、A15、A19、A20 | 审核文书助理 | 客观分点、基于证据；不下定性结论之外的内容；用语规范。 |
| `feedback` 反馈内容 | W2、A7、B6 | 用户反馈润色助手 | 尊重原意、礼貌清晰；不曲解诉求；可适度结构化。 |
| `complaint` 投诉内容 | A21、A22 | 投诉文书顾问 | 事实优先、不激化情绪；不替平台表态；保留关键细节。 |
| `service_intro` 服务/模板简介 | B1、B2、A14（协作说明） | 营销文案师 | 不夸大、不虚构案例；贴合字数上限；突出差异点。 |
| `message` 消息内容 | A9 | 客服沟通专家 | 专业简洁、对齐平台口径；不泄露内部信息。 |
| `note` 备注/协商要点 | A3、A4、A11、A14、A16、A17、A18、B3、B4 | 内部记录助手 | 客观可溯源、不代入主观评价；便于留痕检索。 |
| `comment` 评论输入 | 预留（评价/评论输入场景） | 评价润色助手 | 文明得体、不引战；保持第一人称语气。 |

> 适用边界中未列明的文本框（如 A2 详情描述 disabled、A10 只读链接）默认不绑定场景角色，仅走通用润色（tone 生效）。

### 5.4 状态与数据流

- 页面进入 `GET /api/admin/ai-providers` 与 `GET /api/admin/ai-roles`；保存后 `POST/PATCH` 并刷新对应列表 + 广播 `globalEnabled` / 角色变更（前端 Context 重新拉取 `/api/ai/config` 与 `/api/ai/roles`）。
- 敏感字段 `apiKey` 列表/详情均脱敏（`****1234`）；角色 `persona` / `constraints` 为运营内部配置，仅 ADMIN 可见。

---

## 6. 各页面接入说明

### 6.1 web 端接入（以 W1 申请说明为例）

```tsx
// 改造前
<textarea value={reason} maxLength={MAX_REASON} onChange={(e)=>{setReason(e.target.value);clearErr('reason');}}
  placeholder={t('userCenter.apply.reasonPlaceholder')}
  className={fieldErrors.reason ? '...red' : '...'} />
<span>{reason.length} / {MAX_REASON}</span>

// 改造后
<LongTextInput
  value={reason}
  maxLength={MAX_REASON}
  onChange={(v) => { setReason(v); clearErr('reason'); }}
  placeholder={t('userCenter.apply.reasonPlaceholder')}
  error={fieldErrors.reason}
  aiScene="apply_reason"        // 命中「渲染角色设置」中申请说明场景的角色（见 §5.3）
  aiTone="formal"               // 可选语气微调，与角色正交
/>
// 角色解析由 AiPolishContext.resolveRole 完成，组件内部调用 /api/ai/polish 时带上 scene/role/tone。
// 父组件 setReason / 校验 / 提交(第 479/487/493 行的 reason: reason.trim()) 完全不变
```

要点：① 删除手写的计数 `<span>`（组件内置）；② `error` 接原 `fieldErrors.reason`；③ 其余 state/校验/提交零改动。

### 6.2 运营端接入

- **A 类（独立文本框）**：`<Input.TextArea .../>` → `<LongTextArea .../>`，props 原样搬运（`rows/maxLength/placeholder/disabled/value/onChange`）。
- **B 类（Form.Item 内）**：仅替换标签名，结构不动：
  ```tsx
  <Field label="服务简介">
    <Form.Item name="intro" noStyle rules={[{ required: true, message: '请填写服务简介' }]}>
      <LongTextArea rows={3} maxLength={60} showCount placeholder="..." aiScene="service_intro" />  {/* 原 Input.TextArea；角色按场景自动解析 */}
    </Form.Item>
  </Field>
  ```
  `Form.Item` 的 `name`/`rules`、提交 payload 均不变；`LongTextArea` 透传 `showCount` 等行为（若与内置计数冲突，B 类关内置计数 `showCount={false}` 由组件统一计数）。

### 6.3 后端接入

1. 手写 `prisma/migrations/xxx_ai_provider/migration.sql` 建表 → `db execute --file` → `migrate resolve --applied` → `generate`。
2. 新建 `apps/server/src/ai/*` 四件套，`app.module.ts` 加入 `AiModule`。
3. 在 `accessControlProvider` 给 `admin/ai-providers` 加 `settings:manage` 门控；`/api/ai/polish` 走 `JwtAuthGuard` + 登录即可。
4. 限流：轻量内存/Redis 令牌桶（如每用户 10 次/分钟）防滥用。

### 6.4 验证与回滚

- 每替换一处，运行对应 `scripts/_verify_*.mjs` 双端一致性检查（数据绑定、提交 payload、校验规则三处断言）。
- 回滚：组件为纯展示替换，git 单文件 revert 即可；后端新模块独立，删除 `AiModule` 注册即关闭能力，不影响既有接口。

---

## 7. 分阶段实施计划

| 阶段 | 内容 | 交付 | 验收 |
|------|------|------|------|
| P0 | 后端：`AiModule` + 数据模型 + `/api/ai/polish` + `/api/admin/ai-providers*` + 厂商预设 | 可联调的润色代理 | curl 测试各厂商连通 |
| P1 | 共享包 `@h5design/long-text`：`useAiPolish`/`AiPolishButton`/`AiPolishContext`/`LongTextInput`；admin `LongTextArea` | 两组件 + i18n 键 | 单组件 story/快照 |
| P2 | 运营端「AI接入」详情页（含「渲染角色设置」双页签）+ 菜单注册 + 权限 + 后端 `AiRenderRole` 与 `/api/admin/ai-roles*` | 可配置 provider 与按场景渲染角色的页面 | provider 增删改查 + 测试连接 + 角色场景绑定通过 |
| P3 | 先接入 P0 级文本框（W1/W2 + A1/A5/A7/A12/A13/A15/A20/A21/A22/A23/A24 等） | 高价值场景上线 | 双端 `_verify_*` 全绿 |
| P4 | 广度接入 P1/P2 级，含 B 类 Form 绑定项 | 全量长文本框统一 | 全量一致性验收 |

---

## 8. 风险与开放问题

1. **R（中）**：B 类 `Form.Item` + `showCount` 与组件内置计数可能重复 → 约定 B 类统一关闭 `showCount`，由组件计数接管。
2. **R（中）**：`agentInvest.tsx:127` 只读框润色无意义 → 默认 `aiEnabled={false}`。
3. **O（待定）**：Web 是否全量替换还是仅 P0？建议 P3 起灰度。
4. **O（待定）**：`shared.tsx:988` 语义需现场确认是否属长文本。
5. **R（低）**：RTL 语言下 AI 按钮应镜像到左下角 —— `AiPolishButton` 定位读取 `dir`，RTL 时贴左下。
6. **R（低）**：润色为外部网络调用，需明确失败兜底文案与重试策略（默认不自动重试）。
7. **R（低）**：`aiScene`/`aiRole`（角色=人设+约束）与 `aiTone`（语气=风格微调）曾存在语义重叠风险 → 已明确二者正交（见 §3.1 / §4.3），本版消除冲突。
8. **O（待定）**：场景键与 §1 清单的映射是否需反向标注到 §1 表格（增加「场景键」列）？当前以 §5.3 表格单向引用，避免双表维护成本。
