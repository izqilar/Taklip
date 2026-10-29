# SP 批量生成：分组重复映射 + ③字段配对 404 修复说明

> 日期：2026-10-24 / 25　目标：运营端服务商 `13800000001`「批量生成」页（`/sp/invitations/generate`）
> 流程：① 请柬模板选择 → ② 宾客名单选择 → ③ 字段配对

---

## 缺陷 1：共享名单同时出现在「自建代客名单」与「共享名单」两个分组

### 现状

选中「代客名单」单选后，下拉按两个 optgroup 展示：

- `自建代客名单` ← `GET /guest-lists?ownerType=CLIENT`
- `共享名单` ← `GET /social-circles/shared-with-me?kind=PROVIDER`

而「宾客名单」详情页代客区里的共享名单，**同时出现在两组**，同一名单重复展示。

### 根因（数据级取证）

「共享名单」分组里选中共享圈后，确认时前端走
`POST /social-circles/:id/create-guest-list` 把共享圈**物化**成一条名下的 `CLIENT` GuestList，
且 `createGuestListFromCircle` 的缺省名单名为 **`circle.name`**（与共享圈同名）。

于是下一次打开弹窗时：

| 数据源 | 返回内容 |
| --- | --- |
| `/guest-lists?ownerType=CLIENT` | 含「已物化的同名名单」→ 落入 **自建代客名单** 组 |
| `/shared-with-me?kind=PROVIDER` | 含「原共享圈」→ 落入 **共享名单** 组 |

两组各自都合法，但**指向同一份数据**，前端无法凭名称区分 → 重复展示。

> 这不是前端渲染 bug，而是**物化链路缺少溯源标记**：GuestList 上没有记录「我来自哪个圈」。

### 修复

**服务端：给 GuestList 加溯源字段 `sourceCircleId`**

1. `apps/server/prisma/schema.prisma`

   ```prisma
   sourceCircleId String? @map("source_circle_id") // 物化来源社交圈；自建为 null
   @@index([sourceCircleId])
   ```

2. 手写迁移 `prisma/migrations/20261024233000_guest_list_source_circle/migration.sql`
   → `db execute` → `migrate resolve --applied` → `prisma generate`（遵守项目迁移铁律，禁用 `migrate dev`）。
   > generate 遇 EPERM 须先停 watchdog + node（:3000 实测 PID 5384 / 80764）。

3. `guest-list.service.ts`
   - `createList(scope, name, templateId?, columnDefs?, sourceCircleId?)` 新增第 5 形参并写入；
   - `listLists` / `getList` 响应透出 `sourceCircleId`。

4. `social-circle.service.ts` → `createGuestListFromCircle` 物化时写入来源圈 id。

5. 存量回填脚本：按「有效 PROVIDER 共享（未撤销 + 圈未软删）× 同归属人 × CLIENT × 同名 × 无溯源 × 建于 `sharedAt` 之后」匹配，补写 `sourceCircleId`。

**前端：picker 按溯源去重**

`admin/src/pages/user/UserPersonPickerDialog.tsx`
「自建代客名单」组过滤掉 `sourceCircleId` 命中**当前有效共享圈**的名单：

```ts
const sharedCircleIds = new Set(sharedCircles.map((sc) => sc.circle.id));
const ownLists = lists.filter((l) => !(l.sourceCircleId && sharedCircleIds.has(l.sourceCircleId)));
```

共享圈本身仍在「共享名单」组展示 → 同一份数据**只出现一次**，且来源语义正确（共享 = 只读 + 可撤销）。

---

## 缺陷 2：点击「③ 字段配对」抛「资源不存在」

### 现状

完成 ①② 后点「③ 字段配对」，弹窗打不开，页面报 `404 资源不存在`。

### 根因（API 级复现）

`UserInvitationCenter.openFieldPair` 及两个保存 handler 只传 `{ subject }`：

```ts
await getInvitationHealth(picked.projectId, { subject });   // ✗
await getProjectElements(picked.projectId, { subject });    // ✗
await saveInvitationMapping(picked.projectId, m, { subject });      // ✗
await saveElementBindings(picked.projectId, eb, { subject });       // ✗
```

SP 自身视角 `subject` 为空，且**缺 `ownerType` / `clientId`** → 服务端 `resolveScope` 回落 **SELF** 域
→ 查 ORG / CLIENT 项目必然落空 → `err404 资源不存在`。

实测复现（同一 projectId `cmvmixznv…`）：

| 请求 | 结果 |
| --- | --- |
| `GET /invitations/projects/:id/health`（无作用域） | **404 资源不存在** |
| `GET /invitations/projects/:id/health?ownerType=CLIENT` | **200** |
| `GET .../elements`（无作用域） | **404** |
| `GET .../elements?ownerType=CLIENT` | **200** |
| `PUT .../mapping` body 无 `ownerType` | **404** |
| `PUT .../mapping` body 带 `ownerType=CLIENT` | **200** |

即：与服务端 `resolveScope` 四参铁律一致 —— **必须传 `subject + ownerType + clientId`**。

### 修复

`UserInvitationCenter.tsx` 抽出统一的配对链路作用域：

```ts
const pairScope = useMemo(
  () => ({ subject, ownerType, clientId: clientIdForScope }),
  [subject, ownerType, clientIdForScope],
);
```

4 个调用点全部改传 `pairScope`。

---

## 附：连带发现的归属切换竞态（原缺陷 2 的「残留报错」）

修复 404 后 E2E 新断言仍报「页面存在资源不存在」。抓包定位：**不是配对链路，是竞态**。

- A9 选自营名单时复用的是 **ORG** 项目；
- 弹窗内点「代客名单」单选 → `onScopeChange` 把页面 `ownerType` 改成 CLIENT；
- 同一提交期内 `[projectId]` effect 因依赖变更先重跑，用**新的 CLIENT 作用域查旧的 ORG 项目** → 404，且错误条不清空、一直残留。

修复（`UserInvitationCenter.tsx`）：归属变更即清空派生态（模板保留，交给服务端把关）

```ts
if (prev !== ownerType && ownerType) {
  setPicked(null); setSelectedProjectId(''); setResults([]);
  setChecked(new Set()); setFieldPaired(false); setQuota(null);
  void loadProjects();
}
```

---

## 验证

| 套件 | 结果 |
| --- | --- |
| `scripts/_sp_person_picker_e2e.mjs`（新增 A13–A15b、B3 断言） | **73 / 73** |
| `scripts/_social_share_flow_e2e.cjs` | **41 / 41** |
| `scripts/_share_page_e2e.cjs` | **45 / 0** |
| `scripts/_circle_share_fix_verify.mjs` | **41 / 0** |
| `scripts/_circle_share_ui.mjs` | **39 / 0** |
| `scripts/_circle_share_admin_ui.mjs` | **30 / 0** |
| `apps/admin` `tsc --noEmit` | 通过 |
| `apps/server` `typecheck` + `build:compiled` | 通过 |

关键断言：

- A13 代客下拉两组**无同名重复**；
- A15 物化名单落入「自建代客名单」组（共享组不再重复），列定义含 `guest_name:姓名` / `table_no:桌号`；
- A15b ③ 字段配对弹窗**成功打开**（CLIENT 作用域 health/elements 200）；
- B3 仅传 subject → 404（复现根因）；subject + ownerType → 200（修复生效）。

---

## 附带修的历史夹具缺陷

`_social_share_flow_e2e.cjs` 的「外部名单导入」断言长期 `added:0 / skipped:1` 假失败：

- 原夹具取 alice 首个非空名单，其记录名与 alice 被历史 UI 冒烟改过的 `realName`（`UI冒烟主体`）撞名
  → `importMembers` 姓名去重 → 全部 skipped。
- 改为**自建独立夹具名单**（`POST /guest-lists` → `records/batch` → 导入 → finally 软删），
  且 `records/batch` 采用**标准键 + 婚礼键齐发**（`guest_name` / `husband_name` / `wife_name`），
  因为默认模板列定义可能是婚礼列，`normalizeGuestData` 会剔除不在列定义内的键。

---

## 保留项（未改动）

- 共享圈物化仍为「一次性快照」：物化后圈内后续增删不回写名单；
- 物化名单沿用共享圈名，未加时间戳/后缀（去重靠 `sourceCircleId` 而非名称）；
- web 端 `PersonPickerDialog` 无「自建 / 共享」分组特性，未同步（仅运营端有代客共享链路）。
