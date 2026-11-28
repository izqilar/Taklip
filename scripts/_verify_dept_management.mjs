/**
 * 部门管理模块 E2E（标准化开发文档 v1.1）
 * 覆盖：三端入口/虚拟根单一真源（源码断言）、8 字段表单、负责人候选与手输、邮箱联动与手填、
 *       防环、CRUD、校验、组织隔离。
 * 规范：try/finally 清理；禁 process.exit()；真实登录；token 缓存 + 429 退避。
 */
const BASE = 'http://localhost:3000';
const FS = await import('node:fs');
const PATH = await import('node:path');
const ROOT = process.cwd();

let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  PASS', n, d); } else { fail++; console.log('  FAIL', n, d); } };

// 登录（ADMIN 总台）+ 429 退避
let token = '';
async function login(account, password) {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'phone', account, password }),
    });
    if (r.status === 429) { await new Promise((res) => setTimeout(res, 3000 * (i + 1))); continue; }
    const b = await r.json();
    const t = b.accessToken || b?.data?.accessToken;
    if (t) return t;
    await new Promise((res) => setTimeout(res, 1000));
  }
  return '';
}
let H = {};
const api = (p, m = 'get', b) => fetch(`${BASE}/api/org-governance${p}`, {
  method: m.toUpperCase(), headers: H, body: b ? JSON.stringify(b) : undefined,
}).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

const RUN = Date.now().toString().slice(-6);
const createdDeptIds = [];

try {
  token = await login('13800000002', 'dev123456');
  ok('ADMIN 登录', !!token);
  H = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  console.log('\n[1] 员工候选端点 staff-candidates（D1-a 总台可见三端 + 邮箱联动）');
  const cand = await api('/depts/staff-candidates');
  ok('候选端点 200', cand.status === 200, `status=${cand.status}`);
  const list = Array.isArray(cand.body) ? cand.body : [];
  ok('候选非空', list.length > 0, `count=${list.length}`);
  // v2.0：phone 为部门表单「联系电话」组合框候选业务字段（OrgStaff.phone），白名单新增 phone；仍禁 funcPerms 等权限字段
  ok('候选仅含白名单字段（含 phone）', list.every((x) => ['name', 'userId', 'email', 'phone', 'orgType', 'orgId'].every((k) => k in x) && !('funcPerms' in x)));
  ok('候选 phone 均为字符串', list.every((x) => typeof x.phone === 'string'), list.slice(0, 2).map((x) => x.phone).join(','));
  const withEmail = list.find((x) => x.email && /@/.test(x.email));
  ok('存在带邮箱的候选（userId→User.email 关联生效）', !!withEmail, withEmail ? `${withEmail.name}:${withEmail.email}` : 'none');
  const orgTypes = Array.from(new Set(list.map((x) => x.orgType)));
  ok('总台候选覆盖多组织层', orgTypes.length >= 2, `orgTypes=${orgTypes.join(',')}`);
  // 🔴 v2.3：部门表单（新/编辑态一致）固定按 CONSOLE/console 收窄，不掺代理商/服务商入团人员
  const consoleCand = await api('/depts/staff-candidates?orgType=CONSOLE&orgId=console');
  const consoleList = Array.isArray(consoleCand.body) ? consoleCand.body : [];
  ok('部门表单 CONSOLE 候选非空', consoleList.length > 0, `n=${consoleList.length}`);
  ok('部门表单候选仅管理总台员工（无代理/服务商）',
    consoleList.length > 0 && consoleList.every((x) => x.orgType === 'CONSOLE' && x.orgId === 'console'),
    JSON.stringify(consoleList.slice(0, 2)));

  console.log('\n[2] 部门新建：8 字段落库 + 默认根（二级部门）');
  const payload = {
    orgType: 'PROVIDER', orgId: 'e2e_dept_mgmt', name: `客服部_${RUN}`, orderNum: 3,
    leader: withEmail ? withEmail.name : '张三', phone: '0991-1234567',
    email: withEmail ? withEmail.email : 'dept@example.com', remark: 'E2E 部门备注',
  };
  const c1 = await api('/depts', 'post', payload);
  ok('新建部门成功', [200, 201].includes(c1.status), `status=${c1.status}`);
  const deptId = c1.body.id;
  if (deptId) createdDeptIds.push(deptId);
  ok('parentId=null（直属虚拟根=二级）', c1.body.parentId == null, `parentId=${c1.body.parentId}`);
  ok('ancestors 为空（不含虚拟根）', c1.body.ancestors === '', `ancestors=${c1.body.ancestors}`);
  ok('负责人姓名文本落库', c1.body.leader === payload.leader, `leader=${c1.body.leader}`);
  ok('联系电话落库', c1.body.phone === payload.phone, `phone=${c1.body.phone}`);
  ok('部门邮箱落库', c1.body.email === payload.email, `email=${c1.body.email}`);
  ok('备注落库', c1.body.remark === payload.remark, `remark=${c1.body.remark}`);
  ok('userId 未落库', !('userId' in c1.body), 'no userId column');

  console.log('\n[3] 编辑：字段回显 + 防环');
  const u1 = await api(`/depts/${deptId}`, 'patch', { leader: '李四', email: 'new@example.com', phone: '13800000000' });
  ok('编辑新字段成功', u1.body.leader === '李四' && u1.body.email === 'new@example.com', `leader=${u1.body.leader} email=${u1.body.email}`);
  const child = await api('/depts', 'post', { orgType: 'PROVIDER', orgId: 'e2e_dept_mgmt', parentId: deptId, name: `售后组_${RUN}` });
  const childId = child.body.id;
  if (childId) createdDeptIds.push(childId);
  ok('新建子部门（三级）成功', [200, 201].includes(child.status), `ancestors=${child.body.ancestors}`);
  const cycle = await api(`/depts/${deptId}`, 'patch', { parentId: childId });
  ok('防环：父不能是自身子部门', cycle.status === 400, `status=${cycle.status} msg=${cycle.body.message}`);
  const selfCycle = await api(`/depts/${deptId}`, 'patch', { parentId: deptId });
  ok('防环：父不能是自己', selfCycle.status === 400, `status=${selfCycle.status}`);

  console.log('\n[3b] 同级拖拽排序 reorder（v1.3）：批量更新 orderNum + 防跨级/跨组织');
  // 造 2 个同级部门（parentId=null，直属根）
  const sibA = await api('/depts', 'post', { orgType: 'PROVIDER', orgId: 'e2e_dept_mgmt', name: `排序A_${RUN}`, orderNum: 10 });
  const sibB = await api('/depts', 'post', { orgType: 'PROVIDER', orgId: 'e2e_dept_mgmt', name: `排序B_${RUN}`, orderNum: 20 });
  if (sibA.body.id) createdDeptIds.push(sibA.body.id);
  if (sibB.body.id) createdDeptIds.push(sibB.body.id);
  const reordered = await api('/depts/reorder', 'post', {
    orgType: 'PROVIDER', orgId: 'e2e_dept_mgmt',
    items: [{ id: sibA.body.id, orderNum: 2 }, { id: sibB.body.id, orderNum: 1 }],
  });
  ok('reorder 200', reordered.status === 200 || reordered.status === 201, `status=${reordered.status}`);
  const afterList = await api('/depts?orgType=PROVIDER&orgId=e2e_dept_mgmt');
  const findOrder = (id) => (Array.isArray(afterList.body) ? afterList.body : []).find((x) => x.id === id)?.orderNum;
  ok('reorder 落库 orderNum', findOrder(sibA.body.id) === 2 && findOrder(sibB.body.id) === 1, `A=${findOrder(sibA.body.id)} B=${findOrder(sibB.body.id)}`);
  // 跨级混合：childId 是三级（parentId=deptId），与二级 sibA 混合应被拒
  const crossLevel = await api('/depts/reorder', 'post', {
    orgType: 'PROVIDER', orgId: 'e2e_dept_mgmt',
    items: [{ id: sibA.body.id, orderNum: 1 }, { id: childId, orderNum: 2 }],
  });
  ok('防跨级：不同 parentId 被拒 400', crossLevel.status === 400, `status=${crossLevel.status} msg=${crossLevel.body.message}`);
  // 跨组织：把其它组织的 deptId（同 orgId 但其实本组织）——用错误 orgId 触发 assertOrgManager 门禁
  const wrongOrg = await api('/depts/reorder', 'post', {
    orgType: 'PROVIDER', orgId: 'foreign_org_x', items: [{ id: sibA.body.id, orderNum: 1 }],
  });
  ok('跨组织 reorder 被拒（组织门禁）', wrongOrg.status === 400 || wrongOrg.status === 403, `status=${wrongOrg.status}`);
  // 重复 id 被拒
  const dup = await api('/depts/reorder', 'post', {
    orgType: 'PROVIDER', orgId: 'e2e_dept_mgmt',
    items: [{ id: sibA.body.id, orderNum: 1 }, { id: sibA.body.id, orderNum: 2 }],
  });
  ok('重复排序项被拒 400', dup.status === 400, `status=${dup.status}`);

  console.log('\n[4] 校验：邮箱格式 / 名称长度');
  const badEmail = await api(`/depts/${deptId}`, 'patch', { email: 'not-an-email' });
  ok('非法邮箱被拒', badEmail.status === 400, `status=${badEmail.status}`);
  const longName = await api('/depts', 'post', { orgType: 'PROVIDER', orgId: 'e2e_dept_mgmt', name: 'X'.repeat(51) });
  ok('超长部门名被拒', longName.status === 400, `status=${longName.status}`);

  console.log('\n[5] 组织隔离：下层视角仅本组织候选');
  const agentToken = await login('13900003004', 'Test123456');
  if (agentToken) {
    const AH = { Authorization: `Bearer ${agentToken}`, 'Content-Type': 'application/json' };
    const agentCand = await fetch(`${BASE}/api/org-governance/depts/staff-candidates?orgType=AGENT`, { headers: AH }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
    ok('AGENT 候选端点 200', agentCand.status === 200, `status=${agentCand.status}`);
    const ac = Array.isArray(agentCand.body) ? agentCand.body : [];
    ok('下层候选均为本组织 AGENT', ac.every((x) => x.orgType === 'AGENT'), `orgTypes=${Array.from(new Set(ac.map((x) => x.orgType))).join(',')}`);
    const crossOrg = await fetch(`${BASE}/api/org-governance/depts/staff-candidates?orgType=PROVIDER`, { headers: AH }).then(async (r) => r.status);
    ok('下层跨组织请求被拒 403', crossOrg === 403, `status=${crossOrg}`);
  } else { ok('AGENT 登录', false, 'login failed'); }

  console.log('\n[5b] v2.6 服务商组织上下文（上级部门树顶层=所属代理商）');
  const spToken = await login('13800000004', 'dev123456');
  if (spToken) {
    const ctx = await fetch(`${BASE}/api/org-governance/depts/org-context`, {
      headers: { Authorization: `Bearer ${spToken}` },
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
    ok('服务商 org-context 200', ctx.status === 200, `status=${ctx.status}`);
    ok('返回所属代理商 id', ctx.body.agentId === 'test_agent_x', JSON.stringify(ctx.body));
    ok('返回所属代理商名称', /代理商/.test(String(ctx.body.agentName ?? '')), JSON.stringify(ctx.body));
    const crossCtx = await fetch(`${BASE}/api/org-governance/depts/org-context?orgType=CONSOLE`, {
      headers: { Authorization: `Bearer ${spToken}` },
    }).then((r) => r.status);
    ok('下层跨层请求被测门拒绝', crossCtx === 403, `status=${crossCtx}`);
  } else { ok('服务商 Aygulum 登录', false, 'login failed'); }

  console.log('\n[6] 源码断言：虚拟根单一真源 + 三端复用');
  const fieldsPath = PATH.join(ROOT, 'apps/admin/src/config/deptFormFields.ts');
  if (FS.existsSync(fieldsPath)) {
    const fieldsSrc = FS.readFileSync(fieldsPath, 'utf8');
    ok('DEPT_ROOT 根常量存在', /DEPT_ROOT/.test(fieldsSrc) && /庆柬云/.test(fieldsSrc));
    ok('根节点不落库（虚拟）', /__platform_root__/.test(fieldsSrc));
    const govSrc = FS.readFileSync(PATH.join(ROOT, 'apps/admin/src/pages/orgGovernance.tsx'), 'utf8');
    ok('三端包装复用同一组件', /AgentOrgDeptsPage[\s\S]{0,200}OrgDeptsPage/.test(govSrc) && /ProviderOrgDeptsPage[\s\S]{0,200}OrgDeptsPage/.test(govSrc));
    ok('负责人控件 AutoComplete', /AutoComplete/.test(govSrc) && /STAFF_CANDIDATES_PATH/.test(govSrc));
    ok('邮箱联动 setFieldValue', /setFieldValue\(['"]email['"]/.test(govSrc));
    // v1.3 新增：候选范围提示真源 + 树遍历 + 拖拽排序
    ok('候选范围提示真源 staffScopeHint', /staffScopeHint/.test(fieldsSrc) && /staffScopeHint/.test(govSrc));
    ok('范围提示 i18n 双分支', /hintScopeAll/.test(fieldsSrc) && /hintScopeOrg/.test(fieldsSrc));
    ok('负责人候选 label 不再按组织层标注（仅总台员工）', !/ORG_LABEL\[c\.orgType\]/.test(govSrc));
    // v2.0：可折叠树抽象为独立模块（单一真源），列表与下拉共用
    const treeSrcFile = PATH.join(ROOT, 'apps/admin/src/components/dept/CollapsibleDeptTree.tsx');
    const treeSrc = FS.existsSync(treeSrcFile) ? FS.readFileSync(treeSrcFile, 'utf8') : '';
    ok('可折叠树独立模块存在', !!treeSrc && /buildCollapsibleDeptTree/.test(treeSrc));
    ok('树构建按 orderNum 排序', /orderNum[\s\S]{0,80}localeCompare|localeCompare[\s\S]{0,80}orderNum/.test(treeSrc));
    ok('chevron 展开/折叠 + 叶子无箭头', /DeptTreeChevron/.test(treeSrc) && /leaf/.test(treeSrc));
    // v2.1：列表首列改由共享工厂 deptNameColumn 产出（内部用 DeptNameCell），下拉仍复用同一棵树
    ok('列表与下拉复用同一树模块', /buildCollapsibleDeptTree/.test(govSrc) && /deptSwitcherIcon/.test(govSrc) && /deptNameColumn/.test(govSrc));
    ok('列表自管控折叠（flattenDeptTree + expandedKeys）', /flattenDeptTree/.test(govSrc) && /orgExpandedKeys/.test(govSrc) && /onToggleKey/.test(govSrc));
    ok('chevron 点击可折叠（aria-label 展开/折叠部门）', /折叠部门/.test(treeSrc) && /展开部门/.test(treeSrc));
    ok('列去掉层级/上级部门/邮箱/排序', !/title: '层级'/.test(govSrc) && !/title: '上级部门'[\s\S]{0,40}width/.test(govSrc) && !/title: '部门邮箱'/.test(govSrc) && !/title: '排序'/.test(govSrc));
    ok('列新增创建时间', /title: '创建时间'/.test(govSrc) && /formatDeptDate/.test(govSrc));
    ok('列表状态改 Switch', /dataIndex: 'status'[\s\S]{0,200}Switch/.test(govSrc));
    ok('表单去显示排序组件', !/name="orderNum"/.test(govSrc));
    ok('负责人/联系电话为组合框 AutoComplete', /name="leader"[\s\S]{0,400}AutoComplete/.test(govSrc) && /name="phone"[\s\S]{0,300}AutoComplete/.test(govSrc));
    ok('联系电话下拉取员工手机号 phoneOptions', /phoneOptions/.test(govSrc) && /c\.phone/.test(govSrc));
    ok('表单状态改左右滑块', /name="status"[\s\S]{0,220}Switch/.test(govSrc) && /checkedChildren="启用"/.test(govSrc) && /unCheckedChildren="停用"/.test(govSrc));
    ok('前端拖拽 DnD 已清理', !/draggable/.test(govSrc) && !/DEPT_REORDER_PATH/.test(govSrc));
    // v2.2：双选一视角 + 关键词搜索 + 批量端点 + 省名/城市名简化 + 展开/折叠策略
    // 🔴 三 Radio 按钮在岗位/角色页面仍有，必须只在 OrgDeptsPage 段落内断言「仅双选一」
    const deptSection = govSrc.slice(govSrc.indexOf('export function OrgDeptsPage'));
    ok('顶部双选一 Radio.Button（管理总台/全平台）',
      /<Radio\.Group/.test(deptSection) && /<Radio\.Button value="CONSOLE">管理总台<\/Radio\.Button>/.test(deptSection)
      && /<Radio\.Button value="PLATFORM">全平台<\/Radio\.Button>/.test(deptSection)
      && !/<Radio\.Button value="AGENT">/.test(deptSection) && !/<Radio\.Button value="PROVIDER">/.test(deptSection));
    ok('全平台视角搜索输入框与搜索按钮',
      /placeholder="代理商 \/ 服务商 \/ 手机号 \.\.\."/.test(govSrc) && /<Button onClick=\{doSearch\}>搜索<\/Button>/.test(govSrc) && /searchInput/.test(govSrc));
    ok('组织层/组织ID 控件已从部门表单与顶部移除', !/placeholder="组织 ID"/.test(govSrc) && !/name="orgId"/.test(deptSection) && !/name="orgType" label="组织层"/.test(deptSection));
    ok('默认视角为管理总台', /useState<DeptView>\(lockedType \?\? 'CONSOLE'\)/.test(govSrc));
    const platformSrcFile = PATH.join(ROOT, 'apps/admin/src/components/dept/PlatformDeptTree.tsx');
    const platformSrc = FS.existsSync(platformSrcFile) ? FS.readFileSync(platformSrcFile, 'utf8') : '';
    ok('全平台部门树抽象组件存在', !!platformSrc && /buildPlatformDeptTree/.test(platformSrc));
    ok('平台树一级根节点为庆柬云', /PLATFORM_ROOT_NAME = '庆柬云'/.test(platformSrc));
    // v2.5：固定层级（省全名 → 州/地区或地级市代理 → 城市·代理商 → 辖区·服务商），未绑定归「其他」
    ok('平台树二级=省全名（不去自治区后缀，按省聚合）', platformSrc.includes('groupNode(`province:${provinceBucket.code}`') && /byProvince/.test(platformSrc) && !/simplifyProvinceName/.test(platformSrc));
    ok('平台树三级=自治州/地区组，地级市直接为城市·代理商', /groupNode\(`prefecture:\$\{provinceBucket\.code\}/.test(platformSrc) && /if \(pref\.isCity\)/.test(platformSrc) && platformSrc.includes('prefectureNodes.push(...pref.agents)'));
    ok('平台树四级=城市名·代理商名', platformSrc.includes('`${city}·${who}`'));
    ok('平台树五级=辖区名·服务商名', platformSrc.includes('`${district}·${pName}`') && /deptChildren/.test(platformSrc));
    ok('未绑定记录归入「其他」分组', platformSrc.includes("OTHER_GROUP_NAME = '其他'") && platformSrc.includes('groupNode(OTHER_GROUP_ID, OTHER_GROUP_NAME') && /otherChildren/.test(platformSrc));
    ok('单次批量端点替代 N+1 请求', /PLATFORM_TREE_PATH = 'org-governance\/platform-tree'/.test(platformSrc) && /platformTreeInflight/.test(platformSrc) && !/admin\/agents/.test(platformSrc));
    ok('地级市识别（名称以「市」结尾）', /isCityPrefecture = \/市\$\/\.test\(prefecture\)/.test(platformSrc));
    ok('地区/自治州取辖下首个城市名（保留「市」后缀）', /resolveLocation/.test(platformSrc) && /childrenByParentCode/.test(platformSrc) && platformSrc.includes('/市$/.test') && /cities\[0\]\?\.name/.test(platformSrc));
    ok('辖区名去市后缀（喀什市 → 喀什）', /resolveDistrictName/.test(platformSrc) && /simplifyCityName/.test(platformSrc));
    ok('关键词检索过滤树并保留祖先链', /filterPlatformTree/.test(platformSrc) && /searchText/.test(platformSrc));
    const svcSrc = FS.readFileSync(PATH.join(ROOT, 'apps/server/src/authorization/org-governance.service.ts'), 'utf8');
    const ctlSrc = FS.readFileSync(PATH.join(ROOT, 'apps/server/src/authorization/org-governance.controller.ts'), 'utf8');
    ok('后端批量端点 ADMIN-only', /@Get\('platform-tree'\)/.test(ctlSrc) && /@Roles\('ADMIN'\)/.test(ctlSrc.slice(ctlSrc.indexOf("@Get('platform-tree')") - 120, ctlSrc.indexOf("@Get('platform-tree')") + 200)));
    ok('后端 4 条并行批量查询', /platformTreeData/.test(svcSrc) && /Promise\.all\(\[/.test(svcSrc) && /where: \{ role: 'AGENT' \}/.test(svcSrc));
    ok('展开策略单一真源 expandKeysForTree', /expandKeysForTree/.test(treeSrc) && /expandKeysForTree/.test(govSrc) && /expandKeysForTree/.test(platformSrc));
    ok('折叠态仅根展开（显示二级）', /return roots\.map\(\(r\) => r\.key\)/.test(treeSrc));
    ok('列头展开/折叠 Switch 共享工厂', /deptNameColumn/.test(treeSrc) && /deptNameColumn/.test(govSrc) && /deptNameColumn/.test(platformSrc) && /checkedChildren="展开"/.test(treeSrc));
    ok('手点箭头覆盖态可回策略态', /manualKeys/.test(govSrc) && /setManualKeys\(null\)/.test(govSrc) && /manualKeys/.test(platformSrc));
    // v2.3：视角联动展开态 + 搜索清空即时刷新 + 表单去组织字段 + 负责人/邮箱候选收窄
    ok('全平台默认折叠 / 管理总台默认展开', /setExpandAll\(v !== 'PLATFORM'\)/.test(deptSection));
    ok('管理总台板块名为总台部门树', /总台部门树/.test(deptSection) && /<Panel title=\{/.test(deptSection));
    ok('搜索框清空即时刷新（onClear + reloadToken）', /onClear=\{clearPlatformSearch\}/.test(deptSection) && /setReloadToken\(\(n\) => n \+ 1\)/.test(deptSection));
    ok('平台树 reloadToken 触发缓存失效重拉', /invalidatePlatformTree/.test(platformSrc) && /reloadToken/.test(platformSrc) && /fetchPlatformTree\(\)/.test(platformSrc));
    ok('表单提交归属由视角注入（不再读表单组织字段）', /orgType: lockedType \?\? orgType, orgId: lockedType \? scope\.orgId : orgId/.test(deptSection));
    ok('负责人候选固定当前视角（新/编辑态一致）', /effectiveType: string = lockedType \?\? orgType/.test(deptSection) && /effectiveId = lockedType \? scope\.orgId : orgId/.test(deptSection));
    ok('负责人文案改为只覆盖管理总台员工', /候选人只覆盖管理总台的员工/.test(fieldsSrc));
    ok('部门邮箱改组合框且候选取用户邮箱', /name="email"[\s\S]{0,220}AutoComplete/.test(deptSection) && /emailOptions/.test(deptSection) && /c\.email/.test(deptSection));
    // v2.6：服务商视角（上级树=代理商品 / 组合框回填 / 文案精简 / 叶子方块）
    ok('后端新增服务商组织上下文端点', /deptOrgContext/.test(svcSrc) && /@Get\('depts\/org-context'\)/.test(ctlSrc));
    ok('前端请求组织上下文并按当前组织昵称构建', /\/depts\/org-context/.test(deptSection) && /formOrgNodeKey = orgNodeId/.test(deptSection) && /data\?\.orgName/.test(deptSection));
    // v2.8（2026-11-26）：三视角表单上级树统一三层——庆柬云(固定根/disabled) → 组织昵称(虚拟节点) → 真实部门。
    ok('上级下拉统一三层：庆柬云固定根 disabled + 组织昵称节点', /disabled: true/.test(deptSection) && /virtualOrg: true/.test(deptSection) && /ORG_NODE_PREFIX/.test(deptSection));
    ok('表单默认值为组织昵称虚拟节点（防键值外泄）', /formOrgNodeKey = orgNodeId/.test(deptSection) && /topParentValue = \(\) => formOrgNodeKey/.test(deptSection) && /form\.setFieldValue\('parentId', formOrgNodeKey\)/.test(deptSection));
    ok('组织昵称节点作为真实部门的 rootId 构建', /rootId: formOrgNodeKey, rootName: formOrgName/.test(deptSection));
    // v2.9（2026-11-26）：列表树二级=本组织昵称（非所属代理商）；超管视察取 objectScope.id。
    ok('列表树二级用 formOrgName 而非 agentName', /rootId: formOrgNodeKey, rootName: formOrgName/.test(deptSection) && /virtualOrg: true/.test(deptSection) && !/rootName: orgContext\.agentName/.test(deptSection));
    ok('超管视察下层 orgId 取被视察对象 objectScope.id', /objectScope\?\.type === layerKey[\s\S]{0,80}objectScope\.id/.test(govSrc) && /view === layerKey/.test(govSrc));
    ok('代理商虚拟节点折算为 parentId=null', /PROVIDER_AGENT_NODE_PREFIX/.test(fieldsSrc) && /startsWith\(PROVIDER_AGENT_NODE_PREFIX\)/.test(fieldsSrc));
    ok('选中负责人回填电话与邮箱', /if \(c\.phone\) form\.setFieldValue\('phone', c\.phone\)/.test(deptSection) && /if \(c\.email\) form\.setFieldValue\('email', c\.email\)/.test(deptSection));
    ok('服务商负责人候选提示由员工管理提供', /候选人来自本服务商「员工管理」的员工/.test(deptSection));
    ok('已删除范围说明与列头说明', !/本组织内部部门树（与行政辖区隔离）/.test(deptSection) && !/列头开关：展开=显示所有层级/.test(deptSection));
    ok('部门计数位于板块标题右侧', /部门树[\s\S]{0,260}共 \{rows\.length\} 个部门（不含平台根）/.test(deptSection));
    ok('服务商叶子节点显示小方块', /leafSquare: isProviderView/.test(deptSection) && /leafSquare/.test(treeSrc) && /background: T\.ink3/.test(treeSrc));
  } else {
    console.log('  SKIP 前端文件未就绪（P1 完成后重跑生效）');
  }

} catch (e) {
  fail++;
  console.error('  EXCEPTION', e?.message || e);
} finally {
  // 幂等清理：删除本次创建的部门（先子后父）
  if (token) {
    H = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    for (const id of createdDeptIds.reverse()) {
      try { await api(`/depts/${id}`, 'delete'); } catch { /* ignore */ }
    }
    console.log('\n[cleanup] 已清理', createdDeptIds.length, '个测试部门');
  }
  console.log(`\n==== RESULT pass=${pass} fail=${fail} ====`);
  if (fail > 0) process.exitCode = 1;
}
