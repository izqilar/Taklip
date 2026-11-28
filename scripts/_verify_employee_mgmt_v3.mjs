/**
 * 员工管理 v3 接口层验证（真实 API，幂等清理）：
 *  1) 承担角色 templateIds 多选落库 / 回显（首项兼容 templateId）
 *  2) 编辑切换多角色后仍持久化（去重 + 非法跨组织拒绝）
 *  3) 基于所选角色派生的权限可 grant / revoke
 *  4) 角色模板创建不带 dataScope 时服务端兜底 self
 */
import { createRequire } from 'node:module';
const localRequire = createRequire(import.meta.url);
process.env.DATABASE_URL = process.env.DATABASE_URL ||
  'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const { PrismaClient } = localRequire('../apps/server/prisma/prisma-client/index.js');
const prisma = new PrismaClient();

const API = 'http://localhost:3000/api';
const PHONE = '13800009991';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (c, l, x = '') => { if (c) { pass++; console.log(`  ✅ ${l}${x ? ' — ' + x : ''}`); } else { fail++; console.log(`  ❌ ${l}${x ? ' — ' + x : ''}`); } };

const login = await fetch(`${API}/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ type: 'phone', account: '13800000002', password: 'dev123456' }),
}).then((r) => r.json());
if (!login.accessToken) { console.error('LOGIN_FAIL', JSON.stringify(login)); process.exit(1); }
const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${login.accessToken}` };
async function req(path, method = 'get', body) {
  const r = await fetch(`${API}${path}`, { method, headers: H, ...(body ? { body: JSON.stringify(body) } : {}) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, data: j?.data ?? j };
}

const unwrap = (x) => Array.isArray(x) ? x : (Array.isArray(x?.items) ? x.items : []);
async function cleanup() {
  const list = await req('/admin/team?pageSize=200');
  for (const r of unwrap(list.data)) {
    if (r.phone === PHONE) await req(`/admin/team/${r.id}`, 'DELETE');
  }
}
await cleanup();

let staffId = null, tplId = null;
const extraTplIds = [];
try {
  // 角色候选（与角色管理同源）；环境里启用态不足 2 个时自建临时模板，避免依赖手工数据
  const tplRes = await req('/org-governance/templates?orgType=CONSOLE');
  const tpls = unwrap(tplRes.data).filter((t) => t.status === 'ACTIVE' && (!t.orgType || t.orgType === 'CONSOLE'));
  while (tpls.length < 2) {
    const fixture = await req('/org-governance/templates', 'post', {
      name: `V3多选夹具${Date.now().toString().slice(-8)}_${tpls.length}`,
      orgType: 'CONSOLE', funcPerms: ['user:view'], dataScope: 'self', isDefault: false,
    });
    if (!fixture.data?.id) break;
    extraTplIds.push(fixture.data.id);
    tpls.push(fixture.data);
  }
  ok(tpls.length >= 2, '总台角色候选 ≥ 2（可多选）', `${tpls.length} 项`);
  const [t1, t2] = tpls;
  ok(!!t1 && !!t2, '取到两个可分配角色', `${t1?.name ?? '-'} / ${t2?.name ?? '-'}`);

  // 1) 新建带两个角色
  const created = await req('/admin/team', 'post', {
    name: 'v3多选角色测试', phone: PHONE, accountStatus: 'ACTIVE',
    staffRole: '客服/工单', duties: [], personality: '',
    templateIds: [t1.id, t2.id], templateId: t1.id,
  });
  staffId = created.data?.id;
  ok(created.status < 300 && !!staffId, '新建员工成功', `HTTP ${created.status}`);
  const ids = created.data?.templateIds ?? [];
  ok(ids.length === 2 && ids.includes(t1.id) && ids.includes(t2.id), 'templateIds 多选完整落库', ids.join(','));
  ok(created.data?.templateId === t1.id, 'templateId 兼容字段=首项');

  // 2) 编辑换成单角色（清空一项）
  const patched = await req(`/admin/team/${staffId}`, 'PATCH', { templateIds: [t2.id], templateId: t2.id });
  ok(patched.status < 300, '编辑员工成功', `HTTP ${patched.status}`);
  ok((patched.data?.templateIds ?? []).length === 1 && patched.data.templateIds[0] === t2.id, '编辑后 templateIds 回显正确');

  // 3) 跨组织角色拒绝（用服务商层模板 id 挂到总台员工）
  const providerTpls = unwrap((await req('/org-governance/templates?orgType=PROVIDER')).data);
  if (providerTpls.length) {
    const bad = await req(`/admin/team/${staffId}`, 'PATCH', { templateIds: [providerTpls[0].id] });
    ok(bad.status >= 400 && /不属于当前组织/.test(JSON.stringify(bad.data)), '跨组织角色被拒绝', `HTTP ${bad.status}`);
  }

  // 4) 派生权限 grant → GRANTED → revoke
  const perms = Array.from(new Set([...(t2.funcPerms ?? []), 'user:view']));
  const granted = await req(`/admin/team/${staffId}/grant`, 'post', {
    staffRole: '客服/工单', funcPerms: perms, dataScope: 'self',
  });
  ok(granted.status < 300 && granted.data?.grantState === 'GRANTED', '按角色派生的权限可授权', `HTTP ${granted.status}`);
  const revoked = await req(`/admin/team/${staffId}/grant/revoke`, 'post', { reason: 'v3 验证清理' });
  ok(revoked.status < 300 && revoked.data?.grantState === 'REVOKED', '撤销授权成功', `HTTP ${revoked.status}`);

  // 5) 角色模板不带 dataScope → 服务端兜底 self（随后清理该模板）
  const uniq = `V3兜底${Date.now().toString().slice(-6)}`;
  const tpl = await req('/org-governance/templates', 'post', {
    name: uniq, orgType: 'CONSOLE', orgId: 'console', staffRole: '客服/工单',
    funcPerms: ['user:view'], isDefault: false, status: 'ACTIVE',
  });
  tplId = tpl.data?.id;
  ok(tpl.status < 300 && !!tplId, '角色模板无 dataScope 创建成功', `HTTP ${tpl.status}`);
  ok(tpl.data?.dataScope === 'self', 'dataScope 服务端兜底 self', String(tpl.data?.dataScope));
} finally {
  // 🔴 先删引用模板的员工，再删临时模板（否则引用保护 409 残留夹具）
  await cleanup();
  for (const id of extraTplIds) await req(`/org-governance/templates/${id}`, 'DELETE').catch(() => {});
  if (tplId) await req(`/org-governance/templates/${tplId}`, 'DELETE').catch(() => {});
  // 🔴 API 删除员工是软失效（EXITED），仍会挡住模板引用保护 → 测试夹具走 DB 硬清理
  const ids = [...extraTplIds, tplId].filter(Boolean);
  await prisma.orgStaff.deleteMany({ where: { phone: PHONE, name: 'v3多选角色测试' } });
  if (ids.length) await prisma.staffRoleTemplate.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
  await sleep(200);
}
console.log(`\nRESULT ${pass}/${pass + fail} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
