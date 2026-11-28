/**
 * RBAC 重构 · 员工「归属部门 / 承担角色」落库 + 数据边界验证。
 *
 * 验证（ADMIN · CONSOLE 层）：
 *  1. 创建员工带合法 deptId(CONSOLE 部门) + templateId(平台预置模板 orgId=null) → 201 且回显；
 *  2. update 更换 deptId/templateId → 200 且回显更新；
 *  3. 跨组织 deptId（PROVIDER 部门 id）→ 400（数据边界不被员工表单绕过）；
 *  4. 跨组织 templateId（别的 orgType 模板）→ 400；
 *  5. 邮箱/性别不落库（payload 不带，schema 无列）——前端占位，不在此脚本断言。
 *
 * 前置：server :3000 加载含 resolveStaffRefs 的新 dist；库中有 ADMIN 13800000002。
 * 数据策略：临时部门 + 员工在 finally 幂等清理。
 * 复现：node scripts/_verify_rbac_staff_refs.mjs
 */
import { PrismaClient } from '../apps/server/prisma/prisma-client/index.js';

process.env.DATABASE_URL ||= 'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const prisma = new PrismaClient();
const API = 'http://127.0.0.1:3000/api';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log('  ✅', name); }
  else { fail++; console.log('  ❌', name, detail ? `| ${detail}` : ''); }
};
const req = (url, token, method = 'GET', body) =>
  fetch(API + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function login(account) {
  for (const password of ['dev123456', 'Test123456']) {
    for (let i = 0; i < 2; i += 1) {
      const r = await req('/auth/login', null, 'POST', { type: 'phone', account, password });
      if (r.s === 429) { await sleep(6000); continue; }
      if (r.s === 200 && r.j?.accessToken) return r.j.accessToken;
      break;
    }
  }
  return null;
}

const created = { deptIds: [], staffIds: [], userIds: [] };
const phone = () => `${Date.now().toString().slice(-10)}${Math.floor(Math.random() * 10)}`;

(async () => {
  const token = await login('13800000002');
  ok('ADMIN 登录成功', !!token);
  if (!token) return;

  // 临时 CONSOLE 部门（两个，用于 update 切换）
  const d1 = await prisma.orgDept.create({ data: { orgType: 'CONSOLE', orgId: 'console', name: 'RBAC测试部A', ancestors: '', orderNum: 0 } });
  const d2 = await prisma.orgDept.create({ data: { orgType: 'CONSOLE', orgId: 'console', name: 'RBAC测试部B', ancestors: '', orderNum: 0 } });
  created.deptIds.push(d1.id, d2.id);
  // 平台预置 CONSOLE 模板（orgId=null）
  const tpl = await prisma.staffRoleTemplate.findFirst({ where: { orgType: 'CONSOLE', orgId: null } });
  ok('存在平台预置 CONSOLE 模板', !!tpl, tpl?.id);
  // 跨组织部门（PROVIDER，若无需造）
  let crossDept = await prisma.orgDept.findFirst({ where: { orgType: 'PROVIDER' } });
  if (!crossDept) {
    crossDept = await prisma.orgDept.create({ data: { orgType: 'PROVIDER', orgId: 'cross_org_test', name: 'RBAC跨组织部', ancestors: '' } });
    created.deptIds.push(crossDept.id);
  }
  // 跨组织模板（PROVIDER）
  let crossTpl = await prisma.staffRoleTemplate.findFirst({ where: { orgType: 'PROVIDER' } });
  if (!crossTpl) {
    crossTpl = await prisma.staffRoleTemplate.create({ data: { orgType: 'PROVIDER', orgId: 'cross_org_test', name: 'RBAC跨组织角色', staffRole: '负责人', funcPerms: [], dataScope: 'provider' } });
  }

  const base = (extra = {}) => ({
    name: 'RBAC测试员工', phone: phone(), accountStatus: 'ACTIVE',
    staffRole: '审核员', funcPerms: ['user:view'], dataScope: 'all', ...extra,
  });

  console.log('\n── 1. create 合法引用落库 ──');
  const c1 = await req('/admin/team', token, 'POST', base({ deptId: d1.id, ...(tpl ? { templateId: tpl.id } : {}) }));
  ok('create 201', c1.s === 201, `s=${c1.s} ${JSON.stringify(c1.j).slice(0, 200)}`);
  const sid = c1.j?.data?.id ?? c1.j?.id;
  if (sid) created.staffIds.push(sid);
  ok('deptId 回显', c1.j?.data?.deptId === d1.id || c1.j?.deptId === d1.id, JSON.stringify(c1.j).slice(0, 200));
  if (tpl) ok('templateId 回显（平台预置 null 兼容）', c1.j?.data?.templateId === tpl.id || c1.j?.templateId === tpl.id);

  console.log('\n── 2. update 更换引用 ──');
  if (sid) {
    const u1 = await req(`/admin/team/${sid}`, token, 'PATCH', { deptId: d2.id });
    ok('update 200', u1.s === 200 || u1.s === 201, `s=${u1.s}`);
    ok('deptId 更新回显', u1.j?.data?.deptId === d2.id || u1.j?.deptId === d2.id, JSON.stringify(u1.j).slice(0, 200));
  }

  console.log('\n── 3. 跨组织引用被拒（数据边界）──');
  const c2 = await req('/admin/team', token, 'POST', base({ deptId: crossDept.id }));
  ok('跨组织 deptId → 400', c2.s === 400, `s=${c2.s} ${JSON.stringify(c2.j).slice(0, 150)}`);
  if (crossTpl) {
    const c3 = await req('/admin/team', token, 'POST', base({ templateId: crossTpl.id }));
    ok('跨组织 templateId → 400', c3.s === 400, `s=${c3.s} ${JSON.stringify(c3.j).slice(0, 150)}`);
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
})().catch((e) => {
  console.error('FATAL', e);
  fail++;
}).finally(async () => {
  // 幂等清理
  try {
    if (created.staffIds.length) await prisma.orgStaff.deleteMany({ where: { id: { in: created.staffIds } } });
    if (created.userIds.length) await prisma.user.deleteMany({ where: { id: { in: created.userIds } } });
    if (created.deptIds.length) await prisma.orgDept.deleteMany({ where: { id: { in: created.deptIds } } });
  } catch (e) { console.warn('cleanup warn', e?.message); }
  await prisma.$disconnect();
  if (fail > 0) process.exitCode = 1;
});
