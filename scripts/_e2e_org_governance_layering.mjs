/**
 * 组织与权限治理 · v1.2 三端分层安全边界 E2E
 *
 * 验证分层规则：
 *  - 岗位字典写 = ADMIN only（下层 403）；读任意登录；
 *  - 角色模板/组织部门（组织级）：拥有者仅可管理自身 orgId，跨 org 写/读 403；
 *  - 组织级操作日志：按本组织实体归属收窄，跨 org 读 403；
 *  - ADMIN 跨组织读写恒放行。
 *
 * 账号：
 *  ADMIN          13800000002 / dev123456      id=dev_admin_001
 *  SP owner       13800000001 / dev123456      id=dev_provider_001
 *  AGENT owner    13900003004 / Test123456     id=e2e_agent_changji
 */
const BASE = 'http://localhost:3000';
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  PASS', n, d); } else { fail++; console.log('  FAIL', n, d); } };

async function login(account, password) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account, password }),
  });
  const j = await r.json();
  const token = j.accessToken || j?.data?.accessToken;
  return { token, user: j.user, H: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } };
}
const gov = (H, p, m = 'get', b) =>
  fetch(`${BASE}/api/org-governance${p}`, { method: m.toUpperCase(), headers: H, body: b ? JSON.stringify(b) : undefined })
    .then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

const admin = await login('13800000002', 'dev123456');
const sp = await login('13800000001', 'dev123456');
const agent = await login('13900003004', 'Test123456');
ok('ADMIN/SP/AGENT 三方登录', !!admin.token && !!sp.token && !!agent.token,
  `admin=${!!admin.token} sp=${!!sp.token} agent=${!!agent.token}`);

const RUN = Date.now().toString().slice(-6);
const ADMIN_ORG = admin.user.id;             // dev_admin_001
const SP_ORG = sp.user.id;                   // dev_provider_001
const AGENT_ORG = agent.user.id;             // e2e_agent_changji

console.log('\n[1] 岗位字典新建（v1.4 分层下沉：下层仅可建本层）');
// 🔴 v1.4 变更：createPost 从 ADMIN-only 放开为「ADMIN 任意层 / 下层仅本层」。
//    旧断言「下层写岗位一律 403」已过时；改为验证越层 403 + 本层放行。
const agentPayload = { code: `LAYER::AGENT::${RUN}`, name: `层级测试岗位AGENT_${RUN}`, orgType: 'AGENT', perms: [], dataScope: 'self', sort: 0 };
const spCrossAgent = await gov(sp.H, '/posts', 'post', agentPayload); // 服务商越层建代理商岗
const agentOwn = await gov(agent.H, '/posts', 'post', agentPayload);  // 代理商建本层岗
const adminPost = await gov(admin.H, '/posts', 'post', { ...agentPayload, code: `LAYER::ADMIN::${RUN}` });
ok('服务商越层建代理商岗位被拒 403', spCrossAgent.status === 403, `status=${spCrossAgent.status}`);
ok('代理商建本层岗位放行', [200, 201].includes(agentOwn.status), `status=${agentOwn.status}`);
ok('ADMIN 写岗位成功', [200, 201].includes(adminPost.status), `status=${adminPost.status}`);
const postsRead = await gov(agent.H, '/posts?orgType=AGENT');
ok('下层可读岗位字典', postsRead.status === 200 && Array.isArray(postsRead.body), `status=${postsRead.status}`);
for (const p of [agentOwn, adminPost]) {
  if ([200, 201].includes(p.status)) await gov(admin.H, `/posts/${p.body.id}`, 'delete');
}

console.log('\n[2] 角色模板：拥有者仅管理自身 orgId');
const tplOwn = await gov(agent.H, '/templates', 'post', {
  orgType: 'AGENT', orgId: AGENT_ORG, name: `E2E代理商自有模板_${RUN}`,
  staffRole: '客服专员', funcPerms: ['order:view'], dataScope: 'self',
});
ok('代理商为本组织建模板成功', [200, 201].includes(tplOwn.status), `status=${tplOwn.status}`);
const tplId = tplOwn.body.id;
const tplCross = await gov(agent.H, '/templates', 'post', {
  orgType: 'PROVIDER', orgId: SP_ORG, name: `E2E代理商越权模板_${RUN}`,
  staffRole: '客服专员', funcPerms: ['order:view'], dataScope: 'self',
});
ok('代理商为其它组织建模板被拒 403', tplCross.status === 403, `status=${tplCross.status}`);
const spCross = await gov(sp.H, '/templates', 'post', {
  orgType: 'AGENT', orgId: AGENT_ORG, name: `E2E服务商越权模板_${RUN}`,
  staffRole: '客服专员', funcPerms: ['order:view'], dataScope: 'self',
});
ok('服务商为其它组织建模板被拒 403', spCross.status === 403, `status=${spCross.status}`);

console.log('\n[3] 角色模板读收窄');
const readOwn = await gov(agent.H, `/templates?orgType=AGENT&orgId=${AGENT_ORG}`);
ok('代理商读本组织模板 200', readOwn.status === 200, `status=${readOwn.status} n=${readOwn.body?.length}`);
const readCross = await gov(agent.H, `/templates?orgType=PROVIDER&orgId=${SP_ORG}`);
ok('代理商读其它组织模板被拒 403', readCross.status === 403, `status=${readCross.status}`);
const readAdmin = await gov(admin.H, `/templates?orgType=AGENT&orgId=${AGENT_ORG}`);
ok('ADMIN 跨组织读 200', readAdmin.status === 200, `status=${readAdmin.status}`);

console.log('\n[4] 模板改删：按库中 orgId 复核（不信任前端）');
if (tplId) {
  const crossUpdate = await gov(sp.H, `/templates/${tplId}`, 'patch', { name: '越权改名' });
  ok('服务商改代理商模板被拒 403', crossUpdate.status === 403, `status=${crossUpdate.status}`);
  const ownUpdate = await gov(agent.H, `/templates/${tplId}`, 'patch', { name: `E2E代理商模板改名_${RUN}` });
  ok('代理商改本组织模板成功', [200, 201].includes(ownUpdate.status), `status=${ownUpdate.status}`);
}

console.log('\n[5] 组织部门：拥有者仅管理自身 orgId');
const deptOwn = await gov(sp.H, '/depts', 'post', { orgType: 'PROVIDER', orgId: SP_ORG, name: `E2E服务商部门_${RUN}` });
ok('服务商为本组织建部门成功', [200, 201].includes(deptOwn.status), `status=${deptOwn.status}`);
const deptId = deptOwn.body.id;
const deptCross = await gov(agent.H, '/depts', 'post', { orgType: 'PROVIDER', orgId: SP_ORG, name: `E2E代理商越权部门_${RUN}` });
ok('代理商为其它组织建部门被拒 403', deptCross.status === 403, `status=${deptCross.status}`);
const deptReadCross = await gov(agent.H, `/depts?orgType=PROVIDER&orgId=${SP_ORG}`);
ok('代理商读其它组织部门被拒 403', deptReadCross.status === 403, `status=${deptReadCross.status}`);
if (deptId) {
  const deptDel = await gov(sp.H, `/depts/${deptId}`, 'delete');
  ok('服务商删本组织部门成功', deptDel.status === 200, `status=${deptDel.status}`);
}

console.log('\n[6] 组织级操作日志只读收窄');
const logOwn = await gov(sp.H, `/audit-logs?orgType=PROVIDER&orgId=${SP_ORG}`);
ok('服务商读本组织操作日志 200', logOwn.status === 200 && Array.isArray(logOwn.body), `status=${logOwn.status} n=${logOwn.body?.length}`);
const logCross = await gov(sp.H, `/audit-logs?orgType=AGENT&orgId=${AGENT_ORG}`);
ok('服务商读其它组织操作日志被拒 403', logCross.status === 403, `status=${logCross.status}`);

console.log('\n[7] 批量授予组织归属门禁');
const bgCross = await gov(agent.H, '/templates/batch-grant', 'post', {
  orgType: 'PROVIDER', orgId: SP_ORG, staffIds: ['some_staff'], templateId: 'some_tpl',
});
ok('代理商跨组织批量授予被拒 403', bgCross.status === 403, `status=${bgCross.status}`);

console.log('\n[8] 清理');
if (tplId) {
  const del = await gov(admin.H, `/templates/${tplId}`, 'delete');
  ok('清理代理商测试模板', [200, 409].includes(del.status), `status=${del.status}`);
}

console.log(`\n==== RESULT pass=${pass} fail=${fail} ====`);
process.exit(fail ? 1 : 0);
