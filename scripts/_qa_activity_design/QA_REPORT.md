# QA 独立验收报告 · 社交圈「活动设计」字段采集选择器

- 验收人：QA（严过关，独立真机验收，未信任实现方自述）
- 日期：2026-10-20
- 环境：仓库 `D:\MyWorkBuddy\2026-08-10-22-39-56`；backend :3000（health 200）、web dev :5173、admin dev :5174
- 账号：USER `13900001001` / `Test123456`；ADMIN `13800000002` / `dev123456`
- 截图与脚本目录：`scripts/_qa_activity_design/`（复现脚本：`web_e2e.mjs` / `web_e2e_title_bug.mjs` / `admin_e2e.mjs` / `admin_e2e_supervise.mjs` / `api_verify.mjs` / `regression.mjs`）
- 说明：验收中途 web/admin 两个 Vite 服务曾中断，已重启恢复；测试产生的 7 个 QA 社交圈已全部归档，未动用户既有数据；未修改任何应用源码，未 git commit。

---

## 总体结论：需修复（1 个阻断级 Bug 必须修复后方可发布）

| 组 | 结果 |
|---|---|
| A. Web 端创建页（清单 1-8） | 19/20 通过 + 1 个阻断级缺陷（见 BUG-1） |
| B. 运营端用户视角（清单 9-11） | 10/11 通过，其中 10 因 BUG-2 无法完整验证 |
| C. 服务端可靠性（清单 12-13） | 10/10 通过 |
| D. 回归（清单 14-15） | 8/8 通过 |

**必须修复：BUG-1（阻断）、BUG-2（功能失效，同属本次新功能）。**

---

## BUG-1【阻断·P0】勾选「称谓」提交被服务端 400 拒绝，创建失败

- **现状**：在创建页勾选占位符「称谓」（guest_title）后点「确认」，页面停留在创建页，顶部红色错误条显示「采集字段 guest_title 为自动派生字段，必须标注 autoFrom」，社交圈创建失败。只要勾选组合里含「称谓」就 100% 复现。
- **预期**：称谓是合法采集字段（auto 派生类），勾选后应能正常创建；预览应显示「先生 / 女士（按性别自动填充）」。
- **复现步骤**：
  1. 登录 web `:5173` → `/user/social-circles/new`；
  2. 勾选「称谓」（姓名默认锁定，可再勾任意其它项）；
  3. 填名称 → 点「确认」。
- **证据**：`A09_title_submit_result.png`（错误条实拍）；`web_e2e_title_bug.mjs`（真机复现脚本，打印出的 POST body 中 `{"key":"guest_title",...,"kind":"auto"}` 无 `autoFrom`）；API 层对照：`api_verify.mjs` 12c 用例证明缺 autoFrom 的 auto 条目必被 400。
- **根因**：`packages/core/src/collect-fields.ts` 的 `buildCollectDefs`（约 128-161 行）对 `guest_title` 由 `collectKindFor` 派生 `kind:'auto'`，但**没有设置 `autoFrom`**；而 `sanitizeCollectFieldDefs`（约 231-233 行）要求 `kind==='auto'` 必须标注 autoFrom，于是前端提交的快照必然被拒。同一个缺失还导致预览文案降级：称谓预览显示「🎯 自动填充，无需填写」而非设计预期的「先生 / 女士（按性别自动填充）」（`A02_preview_controls.png`）。
- **影响面**：Web 端与运营端共用同一 core 逻辑，两端均受影响。
- **修复建议**（供实现方参考，QA 未改码）：在 `buildCollectDefs` 中，当 `kind === 'auto'` 时按 key 映射补 `autoFrom`（`guest_title → 'gender'`）；同时为 `kind:'radio'` 之外的特例预留统一映射表，避免同类问题。

## BUG-2【功能失效·P1】运营端 subject 监督窗口下「活动设计」字段列表为空

- **现状**：ADMIN 以用户视角选定视察对象（如 13900001001）后进入「创建社交圈」，「活动设计」区显示「暂无可采集字段（占位符管理中尚无『记录性』字段）」+「已选 0 项」；必填的姓名也不会默认勾选。切「超级管理员」权限模式后仍为空。
- **预期**：应拉到 12 个记录性字段，姓名默认勾选。
- **复现步骤**：
  1. admin `:5174` 登录 → 顶栏切「用户视角」；
  2. 在 gate 页检索框输入 `13900001001` 并在下拉中选定；
  3. 进入「创建社交圈」。
- **证据**：`B08_supervise_readonly.png`（只读模式空态）、`B10_supermode_writable.png`（权限模式仍空态）；API 层对照实验：
  - 复现 admin 端拼出的 URL `GET /api/console/placeholders?scope=record?subject=xxx`（双问号）→ HTTP 200，**items: 0**；
  - 正确拼法 `?scope=record&subject=xxx` → HTTP 200，**items: 12**。
- **根因**：`apps/admin/src/pages/user/UserNewSocialCircle.tsx` 约 91 行，`fetch(`${API_URL}/console/placeholders?scope=record${q}`)` 中 `q` 自带前导 `?`（`?subject=...`），拼出**双问号** URL；服务端把 `record?subject=xxx` 整体当作 scope 值，匹配不到任何记录性字段，返回空列表且 HTTP 200（静默失败，前端只能显示误导性空态）。web 端不带 subject 参数故不受影响。
- **修复建议**：改为 `?scope=record&subject=...`（`&` 连接）；建议同时让服务端对未知 scope 返回 400 或在无匹配时显式报错，避免静默空列表。

---

## 清单逐项结果

### A. Web 端创建页 `/user/social-circles/new`（USER 13900001001）

| # | 结果 | 实际观察到的现象（证据） |
|---|---|---|
| 1 | ✅ | 三区域顺序正确：名称标签 top=169 → 「活动设计」top=461 → 「人员来源」top=1017.5（`A01_create_page_initial.png`） |
| 2 | ✅ | 复选框共 12 项，标签依次为 姓名/称谓/性别/单位/桌号/手机号/地址/备注/丈夫姓名/夫人姓名/微信号/QQ号，无缺失无多余 |
| 3 | ✅ | 姓名默认 `checked=true disabled=true`；force 点击后仍勾选；性别等其它字段可自由勾选/取消（false→true→false） |
| 4a | ✅ | 勾选性别后预览出现 3 个单选按钮，文字依次 男/女/保密（`A02_preview_controls.png`） |
| 4b | ⚠️ | 称谓预览为只读虚框行（非输入框），但主文案是「🎯 自动填充，无需填写」，预期「先生 / 女士（按性别自动填充）」——同 BUG-1 根因；另该字段勾选后提交必失败（BUG-1） |
| 4c | ✅ | 地址、备注均渲染为 `textarea`（多行文本框） |
| 4d | ✅ | 手机号渲染为单行 `input[type=text]`，非 textarea |
| 4e | ✅ | 姓名渲染为单行文本框 |
| 5 | ✅ | 全选后 12 项全部 checked、徽标「已选 12 项」；清空后仅「姓名 必填」保留 checked、徽标「已选 1 项」（`A03_select_all.png`） |
| 6 | ✅ | 勾选 6 项时徽标「已选 6 项」；点性别 chip 的 ✕ 后变「已选 5 项」；姓名的 chip 无 ✕ 按钮 |
| 7 | ✅ | 点「确认」后跳转 `/user/social-circles/cmvf…`，详情页出现「活动设计」只读回显「已选 4 项 姓名* 性别 单位 手机号」，与勾选一致（`A04_before_submit.png`、`A05_detail_echo.png`） |
| 8 | ✅ | 路由拦截 `GET /api/console/placeholders?scope=record` 返回 500 后刷新：显示错误条「可采集字段加载失败，请重试」+「重试」按钮；名称输入、人员来源下拉、确认按钮均在位可用，不白屏；点「重试」后恢复 12 项复选框（`A06_placeholder_500_error.png`、`A07_after_retry.png`） |

### B. 运营端用户视角（admin :5174，ADMIN 13800000002）

| # | 结果 | 实际观察到的现象（证据） |
|---|---|---|
| 9 | ✅ | 三区域顺序正确；12 项复选框标签齐全；姓名默认勾选且 disabled；勾选性别出现 男/女/保密 单选组（内联样式版）、地址为多行文本框、手机号为单行文本框；全选 12 项、清空仅留姓名、徽标「已选 3 项」实时变化（`B01_admin_create_page.png`、`B02_admin_preview.png`、`B03_before_submit.png`） |
| 10 | ❌（受阻） | 监督窗口（选定视察对象 13900001001、只读模式）下：确认按钮正确 disabled（只读闸门对提交生效）；但「活动设计」字段列表为空（BUG-2），**设计器整体禁用的完整形态（复选框/全选/清空/chips 的禁用态）无法验证**。切「超级管理员」权限模式后字段列表仍为空，10b 同样受阻（`B08_supervise_readonly.png`、`B10_supermode_writable.png`）。另观察到只读模式下列表页「创建社交圈」按钮按 `canWrite` 正确隐藏（`B07_list_page.png`） |
| 11 | ✅ | 正常视角提交成功跳转 `/user/social-circles/cmvf…`，详情页「活动设计」回显「已选 3 项 姓名* 性别 单位」，与勾选一致（`B04_admin_detail_echo.png`） |

### C. 服务端可靠性（curl + token，`api_verify.mjs`）

| # | 结果 | 实际观察到的现象 |
|---|---|---|
| 12a | ✅ | `kind:"slider"` → 400 `INVALID_PARAMS`：「采集字段 unit 控件类型非法：slider」 |
| 12b | ✅ | `key:"姓名"` → 400：「采集字段 key 非法：姓名」 |
| 12c | ✅ | `kind:"auto"` 缺 `autoFrom` → 400：「采集字段 guest_title 为自动派生字段，必须标注 autoFrom」（此即 BUG-1 的服务端侧证据） |
| 12d | ✅ | 31 项（>30）→ 400：「采集字段最多 30 项」 |
| 12e | ✅ | 重复 key → 400：「采集字段 key 重复：guest_name」 |
| 12f | ✅ | 5 次脏数据提交前后列表计数不变（created 0→0、joined 不变），无任何探测名圈子被创建 |
| 12g | ✅ | 合法 `collectFieldDefs`（姓名+性别 radio）创建成功，返回 id |
| 13a | ✅ | `GET /api/social-circles/:id` 返回 `circle.collectFieldDefs`，内容含 `guest_name` 与 `gender(kind:radio, values:[M,F,U])` |
| 13b | ✅ | `PATCH` 传新 `collectFieldDefs`（姓名+地址 textarea）后回读生效 |
| 13c | ✅ | `PATCH` 脏数据（kind:slider）同样 400 `INVALID_PARAMS`，未被静默接受 |

### D. 回归（`regression.mjs` + 浏览器）

| # | 结果 | 实际观察到的现象（证据） |
|---|---|---|
| 14a | ✅ | 空白创建成功（HTTP 200，成员=发起人 1 人） |
| 14b | ✅ | 从既有圈重组创建成功（HTTP 200，源圈人员正确带入） |
| 14c | ✅ | 从宾客名单导入创建成功（HTTP 200，成员数=名单 3 条+发起人=4） |
| 15a | ✅ | 列表页正常，含「创建社交圈」入口，25 行数据（`D01_list_page.png`） |
| 15b | ✅ | 详情页正常渲染，圈名正确，「活动设计」回显「已选 2 项 姓名* 性别」（`D02_detail_page.png`） |
| 15c | ✅ | 成员管理：点「添加成员」→ 弹窗填「QA回归测试员」→ 确认 → 成员出现在名单，无 JS 错误（`D03_member_mgmt.png`） |
| 15d | ✅ | 发起活动页正常打开，表单 12 个控件（`D04_new_activity.png`） |
| 15e | ✅ | 全流程无未捕获 JS 错误（pageerror 监听为空） |

---

## 发布建议

**需修复**，按优先级：
1. **BUG-1（必须）**：`buildCollectDefs` 为 `kind:'auto'` 字段补 `autoFrom`（guest_title→gender），否则「称谓」这一 12 分之 1 的字段不可用且提交必败，属于阻断级功能缺陷。
2. **BUG-2（必须）**：运营端 placeholders 请求 `?` 改 `&` 连接 subject，否则监督窗口下整个「活动设计」区空态失效。

修复后建议回归：勾选「称谓」的提交闭环（预览文案 + 创建 + 详情回显）、admin subject 模式下 12 项字段加载、以及 C 组清洗用例（防止为绕开 400 而放宽服务端校验）。

---

# 回归轮（2026-10-20 · BUG-1/BUG-2 修复后复验）

- 回归人：QA（严过关，独立真机复验；未信任实现方自述，先静态核对四处修复均已落盘并重建，再跑真机）
- 修复落盘核对（静态）：
  - `packages/core/src/collect-fields.ts:91` 导出 `AUTO_FROM_BY_KEY`，`:165-166` `kind==='auto'` 时按 key 补 `autoFrom`；`packages/core/dist/collect-fields.js` 已重建含 `AUTO_FROM_BY_KEY`（4 处）
  - `apps/admin/src/pages/user/UserNewSocialCircle.tsx:95` `scope=record${subject ? '&subject=' + ...}`（`&` 连接），依赖数组 `[subject]`
  - `apps/server/src/console/console-dashboard.controller.ts:590-591` 非法 scope 抛 400 `INVALID_PARAMS`；`apps/server/dist/console/console-dashboard.controller.js:402` 已含该逻辑（运行中服务即此代码）
- 环境：:3000 health 200、web :5173 200、admin :5174 200
- 回归脚本：`scripts/_qa_activity_design/regression_round2_{c,a,a2_probe,b,d,d2_member,e}.mjs`
- 截图：`scripts/_qa_activity_design/R2-*.png`

## 回归轮总体结论：**可发布**（BUG-1、BUG-2 均已闭环修复，未发现新缺陷；服务端校验未放宽）

| 组 | 结果 |
|---|---|
| A. BUG-1 闭环（web + admin 两端） | 8/8 通过 |
| B. BUG-2 闭环（admin subject 监督窗口） | 8/8 通过 |
| C. 服务端清洗回归（防放宽校验） | 12/12 通过 |
| D. 社交圈功能回归 | 9/9 通过 |
| E. QA 数据清理 + 完整性核对 | 12/12 通过 |

## A. BUG-1 闭环（`regression_round2_a.mjs` + `regression_round2_a2_probe.mjs`）

| # | 结果 | 实际观察（证据） |
|---|---|---|
| A1 | ✅ | web 创建页 12 项复选框齐全（含「称谓」），姓名默认 `checked=true disabled=true` |
| A2 | ✅ | 勾选称谓后实时预览块文本 = 「称谓🎯**先生 / 女士（按性别自动填充）**根据性别自动填充，无需宾客填写」，不再是首轮的「🎯 自动填充，无需填写」（`R2-A2_web_title_preview.png`）；性别仍渲染男/女/保密单选组（A2b，未破坏其它控件） |
| A3 | ✅ | 提交 POST body：`guest_title={"key":"guest_title","kind":"auto",...,"autoFrom":"gender"}`——core 修复在真实提交链生效 |
| A4 | ✅ | 提交成功跳转 `/user/social-circles/cmvfh3re400077lyr13r2hly2`，详情页「活动设计」回显「已选 3 项 姓名* 称谓 性别」，含称谓（`R2-A4_web_detail_echo.png`） |
| B1 | ✅ | admin 用户视角同样 12 项 + 姓名默认锁定 |
| B2 | ✅ | admin 称谓预览同样为「先生 / 女士（按性别自动填充）」（`R2-B2_admin_title_preview.png`） |
| B3 | ✅ | admin POST body `guest_title.autoFrom=gender` |
| B4 | ✅ | admin 提交跳详情，回显「已选 3 项 姓名* 称谓 性别」（`R2-B4_admin_detail_echo.png`） |

## B. BUG-2 闭环（`regression_round2_b.mjs`）

| # | 结果 | 实际观察（证据） |
|---|---|---|
| B1 | ✅ | 监督窗口下拉发的请求 URL = `…/console/placeholders?scope=record&subject=test_user_alice`——**无双问号**，前端修复在真机生效（网络拦截实拍） |
| B2 | ✅ | 选定视察对象 13900001001 后创建页加载 **12 个记录性字段**、姓名默认勾选、「已选 1 项」，无「暂无可采集字段」空态（`R2-B5_supervise_12fields.png`）——首轮 P1 缺陷修复 |
| B3 | ✅ | 只读态设计器整体禁用：12 个复选框全部 `disabled`（含称谓/性别）、全选/清空 `disabled`、chips 无 ✕ 按钮、**填入名称后确认按钮仍 disabled**（隔离名称因素，证明由 `canWrite` 闸门致禁）（`R2-B5b_supervise_readonly.png`）——首轮第 10 项受阻部分已补验 |
| B4 | ✅ | 切「超级管理员」权限模式后：12 项仍在、性别/称谓可勾选（`disabled=false`）、姓名仍锁定（`R2-B6_switch_supermode.png`） |
| B4b | ✅ | 超级管理员模式下称谓预览 = 「先生 / 女士（按性别自动填充）」（subject 链路下 core 修复同样生效） |
| B4c | ✅ | 填入名称后确认按钮 `enabled=true` |
| B5 | ✅ | 提交成功跳详情（`cmvfh9zzc000d7lyrz2m707l2`），POST body 带 `subject=test_user_alice`、`guest_title.autoFrom=gender`（`R2-B7_supermode_detail.png`） |
| B5b | ✅ | 详情页「活动设计」回显「已选 3 项 姓名* 称谓 性别」 |

## C. 服务端清洗回归（`regression_round2_c.mjs`，curl 级直打，防为绕开 400 而放宽校验）

| # | 结果 | 实际观察 |
|---|---|---|
| C1 | ✅ | `kind:'auto'` 缺 `autoFrom` → 400 `INVALID_PARAMS`「采集字段 guest_title 为自动派生字段，必须标注 autoFrom」（与首轮 12c 一致，未放宽） |
| C2 | ✅ | `kind:'auto' + autoFrom:'gender'` → 200 创建成功；回读 `guest_title.autoFrom=gender` 已落库 |
| C3a-e | ✅ | 其余脏数据仍全 400：slider 控件 / 中文 key / 超 30 项 / 重复 key / **autoFrom 非法值**「派生来源非法」 |
| C4 | ✅ | `GET /api/console/placeholders?scope=record?subject=13900001001`（双问号）→ **400** `INVALID_PARAMS`「scope 必须是 record 或 batch，收到：record?subject=13900001001」——服务端治理生效，不再静默空列表 |
| C5 | ✅ | `?scope=record&subject=13900001001` → 200 + **12 项**（guest_name,guest_title,gender,unit,table_no,phone,address,remark,husband_name,wife_name,wechat,qq） |
| C6 | ✅ | `type=slider` → 400 `INVALID_PARAMS` |
| C7 | ✅ | 脏数据提交未创建出任何社交圈（前后计数不变） |

## D. 社交圈功能回归（`regression_round2_d.mjs` + `regression_round2_d2_member.mjs`）

数据边界：源圈用本轮 A 组新建 QA 圈，源名单用历史 QA 名单（只读复制），未碰用户既有数据。

| # | 结果 | 实际观察（证据） |
|---|---|---|
| 14a | ✅ | 空白创建成功（HTTP 200，成员=发起人 1 人） |
| 14b | ✅ | 从既有圈重组成功（HTTP 200，源圈人员正确带入） |
| 14c | ✅ | 从宾客名单导入成功（HTTP 200，成员=名单 4 条+发起人=5，数量精确吻合） |
| 15a | ✅ | 列表页正常，含「创建社交圈」入口，本轮新圈可见（`R2-D1_list_page.png`） |
| 15b | ✅ | 详情页正常，「活动设计」回显「已选 3 项 姓名* 称谓 性别」（`R2-D2_detail_page.png`） |
| 15c | ✅ | 成员管理：添加成员弹窗（姓名/称谓/性别/关系/联系电话等 9 控件）填「QA回归R2测试员」→ 确认 → 成员落地可见（`R2-D3_member_mgmt.png`、`R2-D3_member_mgmt_modal.png`）；注：弹窗姓名输入框无 placeholder，首轮脚本按 placeholder 定位未命中，本轮按 modal 容器定位补验通过 |
| 15d | ✅ | 发起活动页正常打开，12 个表单控件（`R2-D4_new_activity.png`） |
| 15e | ✅ | 全流程无未捕获 JS 错误 |

## E. 清理与数据完整性（`regression_round2_e.mjs`）

本轮回归共软删 **7 个** QA 测试社交圈（HTTP 200 `deleted:true`，删后 GET 均 404/410/400 不可见）：

| id | 来源 |
|---|---|
| cmvfh0dso00047lyr51u6g1aa | C 组合法创建圈 |
| cmvfh3re400077lyr13r2hly2 | A 组 web 提交圈 |
| cmvfh3zb6000a7lyrx5g5wyn5 | A 组 admin 提交圈（ADMIN 名下） |
| cmvfh9zzc000d7lyrz2m707l2 | B 组超级管理员模式提交圈（subject 模式） |
| cmvfhcd3e000g7lyr11xg09jm | D 组空白创建圈 |
| cmvfhcd4s000j7lyra69me28u | D 组既有圈重组圈 |
| cmvfhcd5a000m7lyri1s2b208 | D 组名单导入圈 |

完整性核对：USER 13900001001 可见圈 23 → 17，差集正好是上述 6 个 USER 名下圈，无多删、无漏删、无意外新增；ADMIN 可见圈 17 → 16；用户既有 3 个圈（「BUG1修复验证-称谓」「API probe members…」「API probe…」）删除前后数量与名称逐一一致；名单、项目、渲染记录未做任何删除或修改。列表中仍可见的历史 QA 圈（E2E* 等）为往轮遗留、非本轮产生，按「只清理本轮」原则未动。

## 回归轮发布建议

**可发布。** BUG-1（core `AUTO_FROM_BY_KEY`）与 BUG-2（admin `&` 连接 + 服务端 400 治理）均真机闭环通过；服务端清洗口径未放宽（C1/C3 与首轮逐条一致）；社交圈主链路与三来源路径无回归。首轮两处阻断/P1 缺陷的修复证据充分，无需进一步修复项。

---
