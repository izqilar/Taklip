# 运营端「宾客名单选择」弹窗 · 代客共享名单合并说明

> 2026-10-24 · 目标服务商：13800000001 · 运营端（admin :5174）服务商/监督视角
> 承接《SP宾客名单弹窗修复说明.md》（归属单选修复）之后的第二项改造。

## 1. 问题现象

服务商在「批量生成」页选好模板后点「② 宾客名单选择」，切到「代客名单」单选时：
弹窗下拉**只有服务商自建的 CLIENT 名单**，看不到「宾客名单」详情页代客区里那些
**用户共享给本服务商的社交圈名单**（红底「共享」徽章行）——两端数据不同步。

## 2. 根因

- 「宾客名单」页（`SPInvitationLists`）的代客区本来就是**双数据源合并**：自建 CLIENT 名单
  （`GET /guest-lists?ownerType=CLIENT`）+ 共享社交圈名单（`GET /social-circles/shared-with-me?kind=PROVIDER`）；
- 而②弹窗（`BatchUserPersonPicker`）只拉了 `/guest-lists` 一个源，**从未请求 shared-with-me**，
  共享名单自然不进下拉；
- 附加约束：批量项目模型 `BatchRenderProject` 只认 GuestList `listId`，共享圈没有 listId，
  不能直接建项目——需要一条「共享圈 → 名下代客名单」的物化通道。

## 3. 功能实现

### 3.1 下拉合并与清晰区分（核心）

代客归属下，下拉分为两个 `<optgroup>`：

| 分组 | 数据源 | 选项值 |
|---|---|---|
| 自建代客名单 | `GET /guest-lists?ownerType=CLIENT` | `list:<guestListId>` |
| 共享名单 | `GET /social-circles/shared-with-me?kind=PROVIDER` | `share:<shareId>` |

- 选项文案沿用「名称（人数）」口径；共享组人数 = 圈内可见成员数（服务端已滤 hidden + 仅 JOINED/PENDING）；
- 自营（ORG）归属不显示共享组（用户不会把圈共享成自营样板），行为与改造前一致；
- 用户视角（无 ownerType）完全不请求 shared-with-me，无回归。

### 3.2 共享名单的成员展示（只读脱敏视图）

- 成员**内联**于 shared-with-me 响应，无需额外 records 请求；
- 列定义按「至少一位成员有值」的可见字段动态生成（姓名/称谓/性别/社交关系/手机号/工作单位 + extra 授权键如桌号），标签优先取圈 `collectFieldDefs`；
- 手机号列展示服务端脱敏值 `phoneMasked`（与「宾客名单」页只读查看弹窗同口径，**绝不明文**）；
- 选中共享选项默认勾选全员（与自建名单「当前名单默认全选」口径一致），可手动取消；
- 弹窗内显示只读提示条：「共享名单（由 <归属人> 共享，只读）：手机号不随共享下发；确认后物化为名下的代客名单并继续批量生成」。

### 3.3 确认时的物化链路（完整链路可用）

共享圈无 GuestList id，确认选择时一次性物化后再走标准批量链路：

```
确认 → POST /social-circles/:circleId/create-guest-list
       { fieldKeys: 授权键剔手机号, memberIds: 勾选成员, name: 圈名, ownerType: 'CLIENT', subject? }
     → POST /invitations/projects { templateId, listId: 新名单id, ownerType: 'CLIENT' }（新建，不复用旧项目）
     → GET  /guest-lists/:新名单id/records → 全员记录 id 作为勾选
     → POST /invitations/projects/:项目id/selection { listId, selectedRecordIds }
     → onConfirm({ projectId, listId: 新名单id, selectedRecordIds }) → 向导进入③字段配对
```

物化后的名单即出现在「宾客名单」页代客组与②弹窗自建组（下次打开可见），可正常编辑/删除。

## 4. 改动清单

### 服务端（`apps/server/src/social-circle/`）

| 文件 | 改动 |
|---|---|
| `social-circle.service.ts` · `createGuestListFromCircle` | 新增**服务商代客共享路径**：非圈主且非圈成员时，凭有效 `CircleShare`（`targetId=scope.userId, shareKind=PROVIDER, revokedAt=null`）放行；字段白名单 = 该条共享的 `fieldKeys`（圈主授权范围，与 sharedWithMe 脱敏口径同源）；**手机号一律剔除**（接收方只见脱敏号，且共享可撤销而物化名单会长期残留，不能落明文）；成员口径对齐 sharedWithMe（滤 hidden + 仅 JOINED/PENDING）；extra 自定义字段按授权白名单放行（修复婚礼圈桌号 `table_no` 被 `isCreator` 门控丢掉的问题——`memberToGuestData` 增补 `includeExtra` 形参，缺省仍 = isCreator，owner 路径行为不变） |
| `social-circle.controller.ts` · `createGuestList` | body 增加 `ownerType`/`clientId`（物化名单落入代客 CLIENT 归属，不传则回落 SELF 会落错组）；🔴 `resolveScope` 补传第 4 参 `subject`——漏传会使 ADMIN+subject 监督窗误落 `FORBIDDEN_OWNER_TYPE` 400（该分支以形参为准，`eff.role` 仍是 ADMIN） |

### 前端（`apps/admin/src/pages/user/UserPersonPickerDialog.tsx`）

| 改动 | 说明 |
|---|---|
| 新增共享适配层 | `shareMemberRows` / `shareMemberColumns` / `shareSafeFieldKeys` 三个模块级函数（成员→行/列映射键与服务端 `MEMBER_TO_GUEST_KEY` 同口径） |
| `sourceKey` 取代 `listId` | 下拉取值 `list:<id>` / `share:<shareId>` 双前缀； records/项目 effect 仅在 list 源触发 |
| 共享名单加载 effect | 仅 SP 视角 + 代客归属时请求 `shared-with-me?kind=PROVIDER`（不带 ownerType，只认 subject）；失败静默退化为纯自建名单 |
| 下拉 optgroup 分组 | 「自建代客名单」/「共享名单」两组；禁用条件改为两组皆空 |
| 表格渲染 | `displayRows`/`displayCols` 双源切换；共享源用内联成员映射 |
| confirm 物化分支 | 共享源：safeKeys 为空则前端拦提示；否则物化 → 建项目 → 取全员记录 → 落 selection → 回传；跨归属不复用旧项目的守卫对共享源同样生效 |
| 只读提示条 + 确认按钮 | 琥珀色提示条；确认禁用条件增加 `!shareSel` 豁免（共享源无 batchProjectId） |

## 5. 验证结果

**E2E `scripts/_sp_person_picker_e2e.mjs`：59/59 全绿**（Part A 自营/代客全流程 + Part A2 共享名单 14 断言 + Part B 用户视角回归）：

- A5 代客下拉分两组：自建 2 + 共享 1（`share:cmvkj2woc...`）；
- A11–A13 共享选项 → 2 行成员渲染、表头「姓名/桌号」（extra 授权键）、只读提示条、默认勾选全员（已选 2 人）；
- A14 确认 → 弹窗关闭、向导「已选 2 人」、③ 字段配对可用（物化+建项目+落勾选全链路贯通）；
- A15 API 验证：物化名单出现在代客组、列定义 `guest_name:姓名`+`table_no:桌号`、**table_no round-trip 非空**；
- A16 清理：批量项目（草稿物理删）+ 物化名单（软删）后代客自建名单数恢复 2，无夹具残留；
- Part B 用户视角无归属单选、68 个 SELF 名单正常、标准五列+空态对齐截图；运行期无 JS 异常。

**API 冒烟 `scripts/_smoke_shared_admin_subject.cjs`**（监督窗路径，E2E 未覆盖）：

- ADMIN+subject=SP 拉 shared-with-me：200（effectiveUserAsRole 落主，无误拒）；
- ADMIN+subject 物化：修复 `resolveScope` 漏传 subject 前为 **400 FORBIDDEN_OWNER_TYPE**，修复后 200；
- SP 本体验证物化名单归属正确（ownerId/orgId=SP、ownerType=CLIENT）；清理后 CLIENT 名单数恢复 2。

**typecheck / build**：server 0 错误、admin 0 错误；admin 生产构建 11.84s 通过；服务重启加载新代码。

**回归**：`dbg_msgE_admin_sp.mjs` SP 视角配对记录表正常渲染（剩余「B radio 点击失败」为该脚本既有诊断目标：购买弹窗取消后 ant-modal-mask 残留，与本改造无关）。

## 6. 边界与设计取舍

- **手机号不物化**：共享视图只给脱敏号，物化名单若落明文等于把共享数据永久复制到服务商域（共享撤销也收不回）→ 前端剔敏 + 服务端双保险剔除；仅共享了手机号的圈，前端提示「未开放可用于批量生成的字段」。
- **物化时机 = 确认时**（非选中时）：避免浏览下拉就产生名单垃圾；每次确认物化一次（与既有「从圈建名单」接口语义一致，不按名复用，防陈旧数据）。
- **物化名单归属 CLIENT**：与用户所选「代客名单」单选一致，出现在宾客名单页代客组；控制器不传 ownerType 会回落 SELF 落错组，故显式透传。
- **监督窗（ADMIN+subject）**：shared-with-me 走 effectiveUserAsRole（role 校验），物化走 effectiveUser + resolveScope(_, _, _, subject)（orgId=subject），两条路径都已验证。
- **用户视角零回归**：不显示归属单选、不请求 shared-with-me、下拉为平铺选项（无 optgroup），与改造前完全一致。
