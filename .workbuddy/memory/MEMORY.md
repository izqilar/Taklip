# 项目长期记忆 — 庆柬云 / TAKLIP Cloud
> 仅跨轮铁律与索引；细节见 `.workbuddy/memory/YYYY-MM-DD.md`、`docs/*`、`scripts/*`。🔴=踩坑铁律。按 §N 引用历史日志。

## 1 架构/构建
- monorepo `github.com/izqilar/Taklip(main)`：server:3000 NestJS+Prisma+PG、admin:5174 Refine+antd5、web:5173 React18+Vite+Konva9+i18n 6语含RTL；共享 `@h5design/*`；UI 内联 style；金额分存。
- 🔴 server/packages 改动需重建 dist：`npx tsc -p apps/server/tsconfig.json`；改 core 先 `pnpm --filter @h5design/core build`；重建前停 watchdog+`node dist/main.js`；后台 server 随 shell 死，E2E 前探活；停 watchdog 的后台失败通知属预期。
- DB `postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform`；ADMIN 13800000002 / SP 13800000001 / AGENT 13900003004(Test123456) / 视察 13900009988 / CONSOLE 18963818841 / USER 13900001001~003；密码 dev123456 或 Test123456。
- 🔴 迁移禁 `migrate dev`：手写 SQL→`db execute --file`→`migrate resolve --applied`→`generate`；generate 遇 EPERM 先停 watchdog+node 再跑；schema 只认 `///`；表 PascalCase、列 snake_case。NestJS DI 依赖 service 须在本 Module imports；POST 默认 201。菜单真源：admin `config/resources.tsx`、web `USER_CENTER_NAV`。
- 🔴 账户详情「归属与作用域」：真源 `common/identity/superior-org.ts`（辖区 USER→精确 regionPath 的 ACTIVE+APPROVED 服务商取最新；SP→resolveAgentId 最长前缀代理商；AGENT/ADMIN→null）；注入 `auth.service::buildRoleExtra`（/auth/me + /admin/users/:id）+ `user-console.controller::dashboard`。🔴 dashboard 的 `regionNamePath`/`superiorOrg` 在**响应顶层**不在 profile 内，web `Account.tsx` 必须合并顶层到 prof；运营端 `ProfilePage.tsx` 读 profile 本身。代理商主管部门文案统一「庆柬云文化传媒有限公司」（ADMIN 仍「管理总台」）；web 角色门禁禁 AGENT/SP/ADMIN 落库会话。验证 `_verify_superior_org`/`_guard_account_detail_v3`/`_e2e_superior_org_v4`。

## 2 通用坑
- i18n：admin `common.json` LF 嵌套、web `locales/*.json` CRLF 按行改；新文案 `t(key,{defaultValue})`；键含冒号须 `nsSeparator:false`；admin fallback zh-CN、web en。
- CORS 仅 localhost:5173/5174；admin `API_URL` 含 /api；web+admin build 勿并行、UI 脚本勿并行；admin build `node apps/admin/node_modules/vite/bin/vite.js build <绝对路径>`（dist 清空守卫需沙箱绕过）。
- 🔴 antd 两字按钮插空格→`/保\s*存/`；运营端默认只读→点 `AccountPill .ap-mode`；Select 回填值在 `.ant-select-selection-item`，点 `.ant-select-selector`，rc-select 开下拉须派发 mousedown；Modal 截图前 sleep(400)；`Input allowClear` 图标是 input 兄弟节点、AutoComplete placeholder 在 `.ant-select-selection-placeholder`；🔴 React 受控 Input 中文清空不能用 clickCount:3+Backspace，须原生 setter+`input` 事件。
- E2E：try/finally 幂等清理，🔴 `finally` 变量须在 try 外声明；禁 `process.exit()`；真实 `/api/auth/login`（`type:'phone'`、顶层 `accessToken`）；登录限流 20/min/IP，缓存 token+429 退避。git 推送 `GIT_TERMINAL_PROMPT=0 git -c http.proxy=http://127.0.0.1:7890 -c credential.helper= push`；多会话「修改不提交、跨轮累积」。

## 3 业务域索引
- 资格：`src/qualification` pipeline(transition 唯一入口)，禁直连 `update({status})`；幂等 L1/L2/L3；主体资质↔身份认证同一 User 两视图，9 字段真源 `packages/qualification/src/identity-material.ts`，材料变更撤销 identityMaterialVerified；真源 region/join-actions/role/apply-content，label `split('（')[0]`；CONSOLE 隧道虚拟团队 `orgId='console'`。
- 流转：flow-domain-sync 双写同事务+reconcile；flow-scope 资源级 404；mirrorOnly 零回写；分页 `size` 非 `take`；TEAM_JOIN 镜像单 owner=COUNTERPART、标题 JA-*。🔴 InspectSubjectGuard 类级 `/api/provider/*`：ADMIN+GET+合法 subject 改 `req.user.role` 留 `originalRole`；深链 `?org=`→`teamManage.tsx::flowSubjectOf()`。
- 登录/账户：真源 `policy/member-state.constants.ts`，写只走 MemberStateService(CAS)；FeaturePolicyGuard method+path 首命中高危排前，新路由跑 `_policy_catalog_check.py`；注册 PRE_ACTIVE+guide=/user/account，转正共同5项+SP/AGENT 加 realName/contactAddress；web 唯一 `/user/account`；PATCH reason 必填、目标 ADMIN 403。AgentWallet/FEATURE_AGENT_SPLIT/FEATURE_AGENT_WITHDRAW 默认关。
- 编辑/渲染：预览+导出同一 `packages/render/src/SchemaRenderer.tsx`；无填充唯一真值 `el.fill==='transparent'`；两端对齐 Konva justifySceneFunc、DOM 非末行 pre-wrap、kashida(U+0640)。
- AI：`apps/admin/src/pages/ai-providers.tsx`+`apps/server/src/ai`；`/api/ai/*` 登录即可、`/api/admin/ai-*` ADMIN；空正文 `AI_UPSTREAM_THINKING_ONLY`、`finish_reason=length`，fetch 60s；`ai-config-sync.ts` 广播 `h5_ai_config_version`+1.5s reload；AutoComplete 手打未选不写回 Form；web LongTextInput/admin LongTextArea 无条件接入禁原生 textarea。
- 画像字典：真源 ProfileTag+Version，code 不可变、改名=新建+停用+映射、口径变更 version+1+快照、启停不升版、6语 labels 必填；端点 `api/console/profile-tags*`，前端 `pages/profileTagDict.tsx`。

## 4 身份/权限模型
- 文档 `docs/入团用户身份改造-标准化开发文档.md` v2.4.0、`docs/运营端权限分配模块-改造优化方案.md` v1.2。
- 🔴 身份四轴 User.role/OrgStaff(ACTIVE/PENDING/DISABLED/EXITED)/岗位授权/ActiveContext；入团不改 User.role，成员永不推导 ADMIN。
- 🔴 grantState 推导不落列：GRANTED=ACTIVE∧岗位在池∧funcPerms 非空；UNSET=ACTIVE 但岗位/权限空；REVOKED=清权限+`STAFF_GRANT_REVOKED`；真源 `packages/core/src/member-landing.ts`。
- 成员判定 `common/identity/membership.ts`+jwt activeContext+`/auth/access`；OrgAccessGuard ACTIVE∩层匹配∩GRANTED∩requirePerm；RolesGuard 仅成员层↔所有者角色，CONSOLE 成员 ADMIN-only 恒 403；member-scope self/service 查空 fail-closed、`@AllowSelfWrite()` 豁免、provider subjectId 返 NO_SCOPE_SENTINEL。
- 授权写 staff.service 委托 authorization command；acceptJoin 建 ACTIVE+funcPerms=[]；端点 `{admin|agent|provider}/team/:id/grant|revoke` requirePerm team:manage。
- 前端 `packages/member-workspace` 三层共用；PENDING/UNSET/REVOKED→`/member/waiting`；🔴 菜单真源 `MEMBER_MENU_PERMS`+`memberMenuPerm()` fail-closed；`IDENTITY_REFRESH_EVENT` 刷新。契约 `packages/core/src/authorization-model.ts`，alias 真源 `staff-roles.ts`，三端 options `GET {admin|agent|provider}/authorization/options`。`/admin/audit-logs` 返回数组、`/admin/team` 只含 CONSOLE；18963818841=客服/工单(all 无 qualification:manage)。

## 5 组织治理/数据范围
- 文档 `docs/组织与权限治理改造方案.md` v1.2；三表 OrgPost/StaffRoleTemplate/OrgDept + OrgStaff.deptId|templateIds；seed=core STAFF_ROLE_TEMPLATES+TEAM_SVC_META；迁移 `20261120000000_org_governance`。
- 🔴 分层：岗位字典平台级（ADMIN 写、下层只读）；角色模板/部门/成员台账组织级（orgId 隔离+team:manage+ACTIVE∩GRANTED）；操作日志组织级只读。总台跨组织、下层仅本 orgId。
- 端点 `apps/server/src/authorization/org-governance.service.ts|+controller.ts`(`api/org-governance`)；🔴 `assertOrgManager`(写)/`scopeReadOrg`(读) 双门禁，orgType/orgId 不信任前端、update/delete 以库中记录复核。前端 `pages/orgGovernance.tsx` 三页参数化 GovernanceScope；治理菜单不进 MEMBER_MENU_PERMS；权限文案真源 `i18n/permLabel.ts`。
- dept/deptAndBelow：仅两档、不改 fail-closed、无迁移；`member-scope.ts` `deptWhere/deptAncestorIds`（ancestors.split(',').includes 精确）；🔴 `provider-console.subjectId()`/`agent-console.resolveAgentScope()` 查空闸门；E2E `_e2e_data_scope_dept.mjs` 19/19。

## 6 权限树/岗位/员工/部门
- `docs/权限配置树形化改造方案.md` v1.2：真源 `config/menuPermDeclarations.ts`（`_ia_menu_perm_map.py` 生成，现 **119 菜单/3 视角**）；组件 `components/perm/MenuPermTree.tsx`+`menuPermTreeLogic.ts`。🔴 新增/改菜单必须补 `MENU_MAP` 并重生成（否则 `--check` 与 `_verify_menu_sync_drill.mjs` 失败）；虚拟组只收池内未挂菜单权限，wallet:own/withdraw 不进树；树滚动错乱根因=叶子 key 重复+`<Tree height>` 复用错位→`buildPermTree` 加 `mounted` Set 去重。默认菜单视图。
- §12 `agent:review|qualification|upgrade` 仅 CONSOLE 池；`agent.controller.ts` 5 端点改 `@OrgAccess('CONSOLE',{requirePerm,requireScope:'all'})`；改 core/server 后必重建 dist。
- 岗位 v1.6：🔴 列表删排序列、表单删编码/排序；编码后端隐式生成 `${层代号}::${名}`（PROVIDER→SP），submit 剥离 code/sort；内置岗位不可 API 删，清理走 DB 直连；顶部三 Radio.Button 默认 CONSOLE，下层锁定。`assertPostLayerManager`：ADMIN 任意/拥有者精确/成员 层匹配∩GRANTED∩team:manage。E2E 251 断言全绿。
- 员工 v3：权限单一真源=角色管理，表单只留「承担角色」多选+授权滑块；派生 `deriveFromTemplates()`；PATCH 不回写授权字段。🔴 `OrgStaff.templateIds String[]`（迁移 `20261122000000_staff_multi_templates`）。
- 部门 v2.9 最终口径（演进细节见 `2026-11-25.md`/`2026-11-26.md`）：`orgGovernance.tsx`+`components/dept/CollapsibleDeptTree.tsx`，虚拟根 `DEPT_ROOT.id='__platform_root__'` 不落库、parentId=null 直属根，防环+级联 ancestors；🔴 禁 antd Table 原生树→自管控 `flattenDeptTree(expandedKeys)`+`DeptNameCell`，扁平化剥离 children、leaf 显式 isLeaf、默认展开合并 key。顶部双选「管理总台/全平台」，列头开关 `deptNameColumn`+`expandKeysForTree`+`manualKeys`；全平台树 `GET /api/org-governance/platform-tree`（ADMIN-only 4 SQL 并行 + in-flight 去重）固定层级：庆柬云→省全名→州/地区（地级市直接三级）→城市·代理商→辖区·服务商，未绑定进「其他」，agentId 优先→最长 regionPath→claimed 去重，折叠态只显二级。
- 🔴 表单上级树三视角统一三层：庆柬云(disabled 默认)→组织昵称(虚拟 `__org_node__`，总台「庆柬云」/代理商昵称/服务商**自己昵称**，选中折算 null)→真实部门；后端 `depts/org-context` 返回 `orgName`（JWT scope 收窄）。列表树下层二级也用 `formOrgName`（非 `agentName`），虚拟标记 `virtualOrg`。超管视察下层 `useOrgScope` 必须取 `objectScope.id`（落到 ADMIN 自身 `dev_admin_001` 会导致昵称/部门错），`OrgDeptsPage` effect 同步 `scope.orgId`。🔴 antd TreeSelect value 不在 treeData 时直接回显原始 id，异步默认值必须数据源就绪后同步或保留兜底 label；编辑 excludeId 防环。
- 验证脚本 `_verify_dept_management.mjs`/`_e2e_dept_tree_v2_1.mjs`/`_e2e_dept_provider_v2_6.mjs`/`_e2e_dept_parent_tree_v2_8.mjs`/`_e2e_dept_nick_v2_9.mjs`。未 commit。

## 7 角色管理 v2.x（2026-11-24）
- 三视角共用 `RoleTemplatesPage`（`orgGovernance.tsx`，`/admin|agent|sp/role-templates`）；列表首列序号无岗位列、默认+状态 Switch；权限范围单一真源 `scopeSelectOptions(org)`（all/custom，custom 不进 core 白名单，batchGrant 收窄 self）；顶部三 Radio.Button 默认 CONSOLE+状态检索。
- v2.3~v2.5：🔴 编辑态组织层可改并带 `editing.orgId`，服务端源/目标层双重 `assertOrgManager`；「数据权限域」弹窗角色名/层 disabled；三层均可存 all，授予成员统一走 core `templateScopeToMemberScope()`（all→CONSOLE all/AGENT agent/PROVIDER provider，custom→self）。脚本 `_guard/_verify/_e2e_role_management_v2.mjs` 56/24/54 全绿；截图 `shots/_e2e_role_v2_*`。

## 8 平台字典管理（2026-11-26）
- `PlatformDict` 模型+迁移 `20261127000000_platform_dict`；端点 `api/console/platform-dicts`（GET/POST + PATCH/DELETE :id，ADMIN-only；GET 支持 category/keyword/status）；四类 DEPT_NAME / ROLE_NAME / POST_NAME / KEY_VALUE；命名复用应用规范：POST_NAME=`{层代号}::{名}`（PROVIDER→SP，取首个适用层）、其余含 KEY_VALUE 留空=name（🔴 旧「键必填」已废）；code/category 创建后不可变，所有写操作写 AuditLog。本表是**名称标准库**，不直接改写 OrgDept/StaffRoleTemplate/OrgPost。
- 🔴 适用层多选逗号串：前端 Checkbox.Group，`normalizeOrgType`（空/全选→null 通用，部分按 `CONSOLE/AGENT/PROVIDER` 定序）；全选后岗位编码前缀为 CONSOLE。`sortOrder` 已从 DTO/service/view 移除（DB 列保留 default 0 免迁移）。
- 前端 `pages/platformDict.tsx` 同入口四 Tab（加 `destroyInactiveTabPane` 防隐藏 DOM 残留）；UI 重构：Tab 等宽+朱砂描边活动态、稳定标识只留动态 placeholder 不回填、状态 Switch、备注 `LongTextArea`+AI、去掉排序；菜单 `admin/platform-dicts`（平台设置组 BookOutlined）、路由 `/admin/platform-dicts`、accessControl ADMIN-only。
- 🔴 NestJS 类级重复 `@UseGuards` 会覆盖 → RolesGuard 先跑、req.user 空 → 403「需要登录后访问」；须合并为 `@UseGuards(AuthGuard('jwt'), RolesGuard)`。🔴 antd 5.21 `Tabs.indicator` 无 color 字段，描边继承 colorPrimary。验证 `_e2e_platform_dict.mjs` 24/24、后端 9/9、归一化 4/4。未 commit。
