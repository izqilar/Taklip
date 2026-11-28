/**
 * 员工管理管线修复 E2E（真实 API + DB 校验）
 * 覆盖：①软删除后列表真正消失但 DB 留痕（D-06）②显式 accountStatus=EXITED 仍可查（台账兼容）
 *       ③合法状态（DISABLED/ACTIVE）可保存 ④非法状态仍被 DTO 拒绝（前端须映射为自然语言）
 * 规范：try/finally 幂等清理；禁 process.exit()；单次登录 + 429 退避。
 */
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { PrismaClient } = require(path.join(process.cwd(), 'apps/server/prisma/prisma-client/index.js'));
const prisma = new PrismaClient();

const BASE = 'http://localhost:3000';
const ROOT_RES = 'admin/team';
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  PASS', n, d); } else { fail++; console.log('  FAIL', n, d); } };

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
    await new Promise((res) => setTimeout(res, 800));
  }
  return '';
}

const RUN = Date.now().toString().slice(-6);
const createdIds = [];
let H = {};
const api = (p, m = 'get', b) => fetch(`${BASE}/api/${ROOT_RES}${p}`, {
  method: m.toUpperCase(), headers: H, body: b ? JSON.stringify(b) : undefined,
}).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
const makeMember = () => ({
  name: `员工修复验收_${RUN}`, phone: `139${String(Date.now()).slice(-8)}`,
  accountStatus: 'ACTIVE', staffRole: '审核员', funcPerms: ['user:view'], dataScope: 'all',
});

try {
  const token = await login('13800000002', 'dev123456');
  ok('ADMIN 登录成功', !!token);
  H = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  if (!token) throw new Error('登录失败，跳过后续 API 断言');

  console.log('\n[1] 默认列表：软失效 EXITED 不可见');
  const def = await api('?pageSize=100');
  ok('默认列表 200', def.status === 200, `status=${def.status}`);
  const defItems = def.body?.items ?? def.body?.data?.items ?? [];
  ok('默认列表无 EXITED 记录', Array.isArray(defItems) && defItems.every((x) => x.accountStatus !== 'EXITED'), `count=${defItems.length}`);

  console.log('\n[2] 删除：列表真正消失 + DB 软删除留痕（D-06 不物理删除）');
  const c1 = await api('', 'post', makeMember());
  const id1 = c1.body?.id;
  ok('临时成员创建成功', [200, 201].includes(c1.status) && !!id1, `status=${c1.status} body=${JSON.stringify(c1.body).slice(0, 160)}`);
  if (id1) createdIds.push(id1);
  const beforeDel = await api('?pageSize=100');
  ok('删除前列表含该成员', ((beforeDel.body?.items ?? []).some((x) => x.id === id1)));
  const del = await api(`/${id1}`, 'delete');
  ok('删除接口 200', del.status === 200, `status=${del.status}`);
  const afterDel = await api('?pageSize=100');
  ok('删除后列表不再含该成员', !(afterDel.body?.items ?? []).some((x) => x.id === id1));
  const dbRow1 = id1 ? await prisma.orgStaff.findUnique({ where: { id: id1 } }) : null;
  ok('DB 记录仍存在（未物理删除）', !!dbRow1);
  ok('DB 状态为 EXITED', dbRow1?.accountStatus === 'EXITED', `status=${dbRow1?.accountStatus}`);
  ok('DB exitedAt 留痕', !!dbRow1?.exitedAt, `exitedAt=${dbRow1?.exitedAt}`);

  console.log('\n[3] 显式 accountStatus=EXITED 仍可查（成员台账兼容）');
  const exited = await api('?accountStatus=EXITED&pageSize=100');
  ok('显式 EXITED 查询 200', exited.status === 200, `status=${exited.status}`);
  ok('显式查询可命中已移除成员', (exited.body?.items ?? []).some((x) => x.id === id1), `count=${(exited.body?.items ?? []).length}`);
  const all = await api('?accountStatus=ALL&pageSize=100');
  ok('accountStatus=ALL 不过滤（含 EXITED）', (all.body?.items ?? []).some((x) => x.id === id1));

  console.log('\n[4] 合法状态保存（正常/待激活/停用三态）');
  const c2 = await api('', 'post', makeMember());
  const id2 = c2.body?.id;
  ok('第二个临时成员创建成功', [200, 201].includes(c2.status) && !!id2, `status=${c2.status}`);
  if (id2) createdIds.push(id2);
  if (id2) {
    const pDis = await api(`/${id2}`, 'patch', { accountStatus: 'DISABLED' });
    ok('提交 DISABLED 保存成功', pDis.status === 200, `status=${pDis.status}`);
    const dbDis = await prisma.orgStaff.findUnique({ where: { id: id2 } });
    ok('DB 账号状态=DISABLED', dbDis?.accountStatus === 'DISABLED', `status=${dbDis?.accountStatus}`);
    const pPend = await api(`/${id2}`, 'patch', { accountStatus: 'PENDING' });
    ok('提交 PENDING 保存成功', pPend.status === 200, `status=${pPend.status}`);
    const pAct = await api(`/${id2}`, 'patch', { accountStatus: 'ACTIVE' });
    ok('提交 ACTIVE 保存成功', pAct.status === 200, `status=${pAct.status}`);
    const pBad = await api(`/${id2}`, 'patch', { accountStatus: 'EXITED' });
    ok('EXITED 经 DTO 被拒（前端须映射为自然语言）', pBad.status === 400, `status=${pBad.status}`);
    const badMsg = JSON.stringify(pBad.body ?? '');
    ok('后端原文含字段名/枚举键（由前端 friendlyError 拦截）', /accountStatus|ACTIVE, PENDING, DISABLED|EXITED/.test(badMsg), badMsg.slice(0, 90));
  }
} catch (e) {
  ok(`执行异常: ${e?.message ?? e}`, false);
} finally {
  // 幂等清理：把仍有效的临时成员软失效（不物理删除，符合 D-06）
  try {
    for (const id of createdIds) {
      const row = await prisma.orgStaff.findUnique({ where: { id }, select: { accountStatus: true } });
      if (row && row.accountStatus !== 'EXITED') {
        await prisma.orgStaff.update({ where: { id }, data: { accountStatus: 'EXITED', exitedAt: new Date() } });
      }
    }
  } catch { /* 清理失败不掩盖主断言结果 */ }
  await prisma.$disconnect();
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
