/**
 * 接口验证：角色管理 v2（POST/PATCH /api/org-governance/templates）
 * 校验：无岗位字段可建、custom 数据范围、三层 all、默认全局互斥、状态开关、遗留角色恢复。
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const BASE = 'http://localhost:3000';
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log('  PASS', name, extra); }
  else { fail += 1; console.log('  FAIL', name, extra); }
};

const login = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ type: 'phone', account: '13800000002', password: 'dev123456' }),
});
const lb = await login.json();
const token = lb.accessToken || lb?.data?.accessToken;
const H = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
ok('ADMIN 登录', !!token);
const api = (p, m = 'get', b) => fetch(`${BASE}/api/org-governance${p}`, {
  method: m.toUpperCase(), headers: H, body: b ? JSON.stringify(b) : undefined,
}).then(async (r) => ({ status: r.status, body: await r.json() }));

const RUN = Date.now().toString().slice(-6);
const nameA = `RM_V2_A_${RUN}`;
const nameB = `RM_V2_B_${RUN}`;
const nameC = `RM_V2_C_${RUN}`;
const before = (await api('/templates')).body;
const prevDefault = Array.isArray(before) ? before.find((t) => t.isDefault) : null;
const created = [];
try {
  console.log('\n[1] 岗位字段移出角色链路');
  const a = await api('/templates', 'post', {
    orgType: 'PROVIDER', name: nameA, funcPerms: ['order:view', 'message:send'], dataScope: 'custom',
    isDefault: true, remark: 'RM V2',
  });
  ok('无 staffRole 新建成功', [200, 201].includes(a.status), `status=${a.status}`);
  if (a.body?.id) created.push(a.body.id);
  ok('staffRole 兼容列为空', a.body?.staffRole === '', `staffRole=${JSON.stringify(a.body?.staffRole)}`);
  ok('custom 数据范围落库', a.body?.dataScope === 'custom', `dataScope=${a.body?.dataScope}`);

  const noPerm = await api('/templates', 'post', {
    orgType: 'PROVIDER', name: `RM_V2_EMPTY_${RUN}`, funcPerms: [], dataScope: 'self',
  });
  ok('空权限集合被拒', noPerm.status === 400, `status=${noPerm.status}`);

  console.log('\n[2] 默认角色全局互斥');
  const b = await api('/templates', 'post', {
    orgType: 'CONSOLE', name: nameB, funcPerms: ['order:view'], dataScope: 'all', isDefault: true,
  });
  if (b.body?.id) created.push(b.body.id);
  const list = (await api('/templates')).body;
  const defaults = list.filter((t) => t.isDefault);
  ok('跨组织层仅一个默认角色', defaults.length === 1 && defaults[0].id === b.body?.id,
    `defaults=${defaults.map((t) => `${t.name}/${t.orgType}`).join(',')}`);

  console.log('\n[3] 权限范围与状态保存');
  // v2.2：UI 仅两档——自定义（树勾选）/ 全部（CONSOLE）
  const patchScope = await api(`/templates/${a.body.id}`, 'patch', {
    dataScope: 'custom', funcPerms: ['order:view'],
  });
  ok('自定义数据范围更新成功', patchScope.body?.dataScope === 'custom', `dataScope=${patchScope.body?.dataScope}`);
  const patchAll = await api(`/templates/${b.body.id}`, 'patch', { dataScope: 'all', funcPerms: ['order:view'] });
  ok('CONSOLE 全部数据权限可保存', patchAll.body?.dataScope === 'all', `dataScope=${patchAll.body?.dataScope}`);
  const patchOff = await api(`/templates/${a.body.id}`, 'patch', { status: 'DISABLED' });
  ok('状态可停用', patchOff.body?.status === 'DISABLED', `status=${patchOff.body?.status}`);
  const patchOn = await api(`/templates/${a.body.id}`, 'patch', { status: 'ACTIVE' });
  ok('状态可启用', patchOn.body?.status === 'ACTIVE', `status=${patchOn.body?.status}`);
  // v2.1：表单状态滑块对新建生效 + 服务端状态过滤
  const disabledCreate = await api('/templates', 'post', {
    orgType: 'CONSOLE', name: nameC, funcPerms: ['order:view'], dataScope: 'self', status: 'DISABLED',
  });
  if (disabledCreate.body?.id) created.push(disabledCreate.body.id);
  ok('新建可直接停用', disabledCreate.body?.status === 'DISABLED', `status=${disabledCreate.body?.status}`);
  const badStatus = await api('/templates', 'post', {
    orgType: 'CONSOLE', name: `RM_V2_BAD_${RUN}`, funcPerms: ['order:view'], dataScope: 'self', status: 'UNKNOWN',
  });
  ok('非法状态被拒', badStatus.status === 400, `status=${badStatus.status}`);
  const filtered = await api('/templates?orgType=CONSOLE&status=DISABLED');
  ok('按状态检索只返回停用角色', Array.isArray(filtered.body)
    && filtered.body.some((t) => t.id === disabledCreate.body?.id)
    && !filtered.body.some((t) => t.id === b.body?.id));
  const unDefault = await api(`/templates/${b.body.id}`, 'patch', { isDefault: false });
  ok('默认可关闭', unDefault.body?.isDefault === false, `isDefault=${unDefault.body?.isDefault}`);
  const anyDefault = (await api('/templates')).body.filter((t) => t.isDefault);
  ok('关闭后无默认角色', anyDefault.length === 0, `count=${anyDefault.length}`);

  console.log('\n[4] 三层全部数据权限 v2.5');
  const allProvider = await api(`/templates/${a.body.id}`, 'patch', { dataScope: 'all' });
  ok('服务商全部数据权限可保存', allProvider.body?.dataScope === 'all', `status=${allProvider.status} dataScope=${allProvider.body?.dataScope}`);
  const allAgent = await api('/templates', 'post', {
    orgType: 'AGENT', name: `RM_V2_AGENT_${RUN}`, funcPerms: ['order:view'], dataScope: 'all',
  });
  if (allAgent.body?.id) created.push(allAgent.body.id);
  ok('代理商全部数据权限可保存', allAgent.body?.dataScope === 'all', `status=${allAgent.status} dataScope=${allAgent.body?.dataScope}`);
  const badScope = await api(`/templates/${a.body.id}`, 'patch', { dataScope: 'UNKNOWN' });
  ok('非法数据范围仍被拒绝', badScope.status === 400, `status=${badScope.status}`);
  const { templateScopeToMemberScope: toMember } = require('../packages/core/dist/index.js');
  ok('all 授予成员时按层收窄', toMember('CONSOLE', 'all') === 'all'
    && toMember('AGENT', 'all') === 'agent' && toMember('PROVIDER', 'all') === 'provider'
    && toMember('AGENT', 'custom') === 'self');

  console.log('\n[5] 编辑态组织层变更 v2.3');
  const moveLayer = await api(`/templates/${a.body.id}`, 'patch', {
    orgType: 'AGENT', orgId: null, funcPerms: ['order:view'],
  });
  ok('组织层可变更为代理商', moveLayer.body?.orgType === 'AGENT' && moveLayer.body?.orgId === null,
    `orgType=${moveLayer.body?.orgType} orgId=${moveLayer.body?.orgId}`);
  const badLayer = await api(`/templates/${a.body.id}`, 'patch', { orgType: 'UNKNOWN' });
  ok('非法组织层被拒', badLayer.status === 400, `status=${badLayer.status}`);
  const restoreLayer = await api(`/templates/${a.body.id}`, 'patch', { orgType: 'CONSOLE' });
  ok('组织层可改回总台', restoreLayer.body?.orgType === 'CONSOLE', `orgType=${restoreLayer.body?.orgType}`);
} finally {
  for (const id of created) {
    try { await api(`/templates/${id}`, 'delete'); } catch { /* 清理失败不掩盖断言 */ }
  }
  if (prevDefault) {
    try { await api(`/templates/${prevDefault.id}`, 'patch', { isDefault: true }); } catch { /* 同上 */ }
  }
  console.log('\n[5] 清理：测试模板删除 + 原默认角色恢复');
  const after = (await api('/templates')).body;
  ok('测试模板已清除', !after.some((t) => [nameA, nameB, nameC].includes(t.name)));
  ok('原默认角色已恢复', !prevDefault || after.some((t) => t.id === prevDefault.id && t.isDefault));
}

console.log(`\n==== RESULT pass=${pass} fail=${fail} ====`);
process.exitCode = fail ? 1 : 0;
