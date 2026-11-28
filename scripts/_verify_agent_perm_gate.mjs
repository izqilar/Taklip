/**
 * agent:* 权限原子 · 服务端闸门验证（方案 §12）。
 *
 * 验证三类主体访问 /api/admin/agents*：
 *  1. ADMIN（含 baseline agent:manage）→ 恒 200（含空列表，非 403）；
 *  2. AGENT 角色 → 403（不在 CONSOLE legacy 白名单）；
 *  3. CONSOLE 员工（USER 身份）：
 *     a. 持 agent:review + all → 200（细分授权生效）
 *     b. 持 provider:review + all（无 agent 键）→ 403（关键：证明不碰服务商权限）
 *     c. 持 agent:review + self（scope 不符）→ 403
 *
 * 数据策略：临时 USER + CONSOLE OrgStaff 全在 finally 幂等清理。
 * 前置：server :3000 加载含 @OrgAccess('CONSOLE') 的新 dist。
 *
 * 复现：node scripts/_verify_agent_perm_gate.mjs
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
const pwCache = new Map();
async function login(account) {
  const candidates = pwCache.has(account) ? [pwCache.get(account)] : ['dev123456', 'Test123456'];
  for (const password of candidates) {
    for (let i = 0; i < 2; i += 1) {
      const r = await req('/auth/login', null, 'POST', { type: 'phone', account, password });
      if (r.s === 429) { await sleep(6000); continue; }
      if (r.s === 200 && r.j?.accessToken) { pwCache.set(account, password); await sleep(200); return r.j.accessToken; }
      break;
    }
  }
  return null;
}

const createdUserIds = [];
const createdStaffIds = [];
// 复用 ADMIN(dev123456) 的 bcrypt 哈希，避免脚本依赖 bcrypt 包；临时用户统一用 dev123456 登录。
let DEV_HASH = null;
async function devHash() {
  if (!DEV_HASH) DEV_HASH = (await prisma.user.findFirst({ where: { phone: '13800000002' } }))?.password ?? null;
  return DEV_HASH;
}
async function makeConsoleStaff({ perms, scope = 'all' }) {
  const phone = `98${Date.now().toString().slice(-8)}${Math.floor(Math.random() * 10)}`;
  const user = await prisma.user.create({ data: { phone, role: 'USER', status: 'ACTIVE', password: await devHash() } });
  createdUserIds.push(user.id);
  const staff = await prisma.orgStaff.create({ data: {
    orgType: 'CONSOLE', orgId: 'console', userId: user.id,
    memberNo: `AG-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    name: 'agent闸门验收', phone, accountStatus: 'ACTIVE',
    staffRole: '代理商管理员', funcPerms: perms, dataScope: scope, duties: [],
  } });
  createdStaffIds.push(staff.id);
  const token = await login(phone);
  return { user, staff, token };
}

try {
  console.log('\n── agent:* 服务端闸门验证（方案 §12）──');

  const adminToken = await login('13800000002');
  const agentToken = await login('13900003004');
  ok('前置登录 ADMIN / AGENT', !!adminToken && !!agentToken, `admin=${!!adminToken} agent=${!!agentToken}`);
  if (!adminToken || !agentToken) throw new Error('登录失败，终止');

  console.log('\n── 1. ADMIN 恒放行 ──');
  const adminR = await req('/admin/agents', adminToken);
  ok('ADMIN 访问 /admin/agents 非 403', adminR.s !== 403, `status=${adminR.s}`);
  ok('ADMIN 访问 /admin/agents 为 200', adminR.s === 200, `status=${adminR.s}`);

  console.log('\n── 2. AGENT 角色被拦截 ──');
  const agentR = await req('/admin/agents', agentToken);
  ok('AGENT 角色访问 /admin/agents 被 403', agentR.s === 403, `status=${agentR.s}`);

  console.log('\n── 3. CONSOLE 员工细分授权 ──');
  const granted = await makeConsoleStaff({ perms: ['agent:review'] });
  ok('临时 CONSOLE 员工登录', !!granted.token);
  if (granted.token) {
    const r = await req('/admin/agents', granted.token);
    ok('持 agent:review + all → 200', r.s === 200, `status=${r.s}`);
  }

  const noAgentKey = await makeConsoleStaff({ perms: ['provider:review'] });
  ok('临时 CONSOLE 员工(仅 provider:review) 登录', !!noAgentKey.token);
  if (noAgentKey.token) {
    const r = await req('/admin/agents', noAgentKey.token);
    ok('仅 provider:review（无 agent 键）→ 403', r.s === 403, `status=${r.s}`);
  }

  const wrongScope = await makeConsoleStaff({ perms: ['agent:review'], scope: 'self' });
  ok('临时 CONSOLE 员工(agent:review + self) 登录', !!wrongScope.token);
  if (wrongScope.token) {
    const r = await req('/admin/agents', wrongScope.token);
    ok('agent:review 但 scope=self → 403', r.s === 403, `status=${r.s}`);
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
} finally {
  for (const sid of createdStaffIds) await prisma.orgStaff.deleteMany({ where: { id: sid } }).catch(() => {});
  for (const uid of createdUserIds) await prisma.user.deleteMany({ where: { id: uid } }).catch(() => {});
  console.log(`\n清理：删除 ${createdStaffIds.length} 个临时成员、${createdUserIds.length} 个临时用户`);
  await prisma.$disconnect();
  process.exitCode = fail ? 1 : 0;
}
