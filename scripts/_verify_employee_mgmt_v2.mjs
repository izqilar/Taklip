/**
 * 员工管理 v2 修复验证（API 级，自动复位 MT-1007 数据）
 * 覆盖：
 *  1) MT-1007 停用→正常（授权字段回显未变）保存成功（原复现 400 → 期望 200）
 *  2) MT-1007 停用→待激活（授权字段回显未变）保存成功（期望 200）
 *  3) 安全边界：给 PENDING 成员**真改授权**（funcPerms 变化）仍被 R-A16 拒绝（期望 400）
 *  4) 承担角色数据源：orgType=CONSOLE 不带 orgId 能拿到平台级角色（与角色管理同源，非 0 项）
 * 用法：node scripts/_verify_employee_mgmt_v2.mjs
 */
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const API = 'http://localhost:3000';
const ROOT = process.cwd();
const require = createRequire(pathToFileURL(path.join(ROOT, 'scripts/_verify_employee_mgmt_v2.mjs')));
const { PrismaClient } = require(path.join(ROOT, 'apps/server/prisma/prisma-client'));
const prisma = new PrismaClient();

const STAFF_ID = 'cmwm6n0na008c147zamaclucl';
const ORIGINAL = { account_status: 'DISABLED', exited_at: '2026-11-21T13:54:48.109Z' };
let pass = 0, fail = 0;
const ok = (cond, label, extra = '') => {
  if (cond) { pass++; console.log(`  ✅ ${label}${extra ? ' — ' + extra : ''}`); }
  else { fail++; console.log(`  ❌ ${label}${extra ? ' — ' + extra : ''}`); }
};
const reset = async () => prisma.$executeRawUnsafe(
  `UPDATE "OrgStaff" SET account_status='DISABLED', exited_at='2026-11-21T13:54:48.109Z' WHERE id='${STAFF_ID}'`,
);
const statusOf = async () => {
  const r = await prisma.$queryRawUnsafe(`SELECT account_status FROM "OrgStaff" WHERE id='${STAFF_ID}'`);
  return r[0]?.account_status;
};

const login = await fetch(`${API}/api/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ type: 'phone', account: '13800000002', password: 'dev123456' }),
}).then((r) => r.json());
if (!login.accessToken) { console.error('LOGIN_FAIL', JSON.stringify(login).slice(0, 200)); process.exit(1); }
const H = { Authorization: `Bearer ${login.accessToken}`, 'Content-Type': 'application/json' };

const patch = async (payload) => {
  const res = await fetch(`${API}/api/admin/team/${STAFF_ID}`, {
    method: 'PATCH', headers: H, body: JSON.stringify(payload),
  });
  let body = {}; try { body = await res.json(); } catch {}
  return { http: res.status, body };
};

// 授权字段：与库中当前值一致（纯回显）
const echoed = {
  staffRole: '客服/工单',
  funcPerms: ['template:review', 'template:publish', 'announce:review'],
  dataScope: 'self',
};

try {
  console.log('[1] 停用→正常（授权字段回显），原 400 复现点');
  await reset();
  let r = await patch({ accountStatus: 'ACTIVE', ...echoed });
  ok(r.http === 200, 'DISABLED→ACTIVE 保存成功', `HTTP=${r.http} ${r.http !== 200 ? JSON.stringify(r.body).slice(0, 120) : ''}`);
  ok((await statusOf()) === 'ACTIVE', '库中状态已更新为 ACTIVE');

  console.log('[2] 停用→待激活（授权字段回显）');
  await reset();
  r = await patch({ accountStatus: 'PENDING', ...echoed });
  ok(r.http === 200, 'DISABLED→PENDING 保存成功', `HTTP=${r.http} ${r.http !== 200 ? JSON.stringify(r.body).slice(0, 120) : ''}`);
  ok((await statusOf()) === 'PENDING', '库中状态已更新为 PENDING');

  console.log('[3] 安全边界：给待激活成员真改授权应被 R-A16 拒绝');
  await reset();
  r = await patch({ accountStatus: 'PENDING', ...echoed, funcPerms: ['template:review', 'template:publish', 'announce:review', 'order:view'] });
  ok(r.http === 400 && /仅 ACTIVE 成员可授权/.test(r.body?.message ?? ''), '真改授权给 PENDING 成员被拒绝（R-A16 保持）', `HTTP=${r.http}`);

  console.log('[4] 承担角色数据源与角色管理同源');
  const tplRes = await fetch(`${API}/api/org-governance/templates?orgType=CONSOLE`, { headers: H });
  const tpls = await tplRes.json().catch(() => []);
  const arr = Array.isArray(tpls) ? tpls : (tpls.data ?? []);
  ok(arr.length > 0, 'orgType=CONSOLE（不带 orgId）能取到平台级角色', `count=${arr.length}`);
  ok(arr.some((x) => x.orgId === null), '含 orgId=null 的平台级角色（此前被 orgId=console 过滤为 0 项）');
} finally {
  await reset();
  const final = await statusOf();
  console.log(`\n复位 MT-1007 → ${final}（原始 DISABLED）`);
  await prisma.$disconnect();
}

console.log(`\nRESULT ${pass}/${pass + fail} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
