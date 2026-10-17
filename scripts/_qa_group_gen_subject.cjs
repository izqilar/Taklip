/**
 * QA 补充验证：ADMIN 监督窗口路径 —— subject 合并进 body（前端 generateFromGroup 的第 3 参）。
 * 期望：ADMIN + body.subject=<SP id> 调 generate 与 SP 直登同口径（200/402 均可，不是 403/404）；
 *       ADMIN 不带 subject → 403 FORBIDDEN_SCOPE（证明 subject 确实在起作用）。
 * 另测：ADMIN 视角 GET /projects?subject=<SP id> 返回该 SP 的作品（前端 openGenerate 的 q('/projects')）。
 */
const BASE = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const SP = { type: 'phone', account: '13800000001', password: 'dev123456' };
const ADMIN = { type: 'phone', account: '13800000002', password: 'dev123456' };
const TPL = 'cmt5gmo4g0001z44og7o06twn'; // 新娘风采（SP 名下，pages=2）
const GROUP = 'cmvbsiooo0007jj0wytggil8i'; // 本次 E2E 新建分组（SP 名下，含 GUEST_LIST 成员，已绑 TPL+projectId）

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log(`  [PASS] ${name}`); }
  else { fail++; console.log(`  [FAIL] ${name}${extra !== undefined ? ' -> ' + extra : ''}`); }
};

async function req(method, path, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try { data = await res.json(); } catch { /* no body */ }
  return { status: res.status, data };
}
async function login(acc) {
  const r = await req('POST', '/auth/login', { body: acc });
  if (r.status !== 200 || !r.data?.accessToken) throw new Error(`login failed: ${JSON.stringify(r.data)}`);
  return r.data.accessToken;
}

async function main() {
  console.log('=== QA 补充：ADMIN subject 路径 ===');
  const sp = await login(SP);
  const admin = await login(ADMIN);

  // SP 自己的 id（subject 目标）
  const me = await req('GET', '/auth/me', { token: sp }).catch(() => null);
  // /auth/me 可能不存在；退路：从 SP 的分组列表确认分组可见，再直接试 generate
  let spId = me?.data?.id ?? me?.data?.user?.id ?? null;
  if (!spId) {
    // 用 SP token 建个探针：GET /marketing-groups 返回即证明分组属 SP；spId 从登录响应拿
    const loginSp = await req('POST', '/auth/login', { body: SP });
    spId = loginSp.data?.user?.id ?? loginSp.data?.userId ?? null;
  }
  console.log('SP id =', spId);
  if (!spId) { console.log('  [SKIP] 拿不到 SP id，跳过 subject 路径'); return; }

  // 1. ADMIN + body.subject 调 generate（与前端 generateFromGroup(id, body, subject) 同形状）
  const r1 = await req('POST', `/marketing-groups/${GROUP}/generate`, {
    token: admin, body: { templateId: TPL, ownerType: 'ORG', subject: spId },
  });
  console.log('  ADMIN+subject generate:', r1.status, JSON.stringify(r1.data).slice(0, 300));
  ok('ADMIN+subject 不是 403/404（subject 在 body 生效）',
    r1.status !== 403 && r1.status !== 404, `${r1.status} ${JSON.stringify(r1.data)}`);
  ok('ADMIN+subject 返回 200/402/409 之一', [200, 402, 409].includes(r1.status), r1.status);

  // 2. ADMIN 不带 subject → 403（证明 subject 确是必需开关）
  const r2 = await req('POST', `/marketing-groups/${GROUP}/generate`, {
    token: admin, body: { templateId: TPL, ownerType: 'ORG' },
  });
  console.log('  ADMIN 无 subject generate:', r2.status, JSON.stringify(r2.data).slice(0, 200));
  ok('ADMIN 无 subject → 403 FORBIDDEN_SCOPE',
    r2.status === 403 && r2.data?.code === 'FORBIDDEN_SCOPE', `${r2.status} ${JSON.stringify(r2.data)}`);

  // 3. ADMIN GET /projects?subject=<SP id>（前端 openGenerate 的 q('/projects')）
  const r3 = await req('GET', `/projects?subject=${encodeURIComponent(spId)}`, { token: admin });
  const hasTpl = Array.isArray(r3.data) && r3.data.some((p) => p.id === TPL);
  console.log(`  ADMIN+subject /projects: ${r3.status}，${Array.isArray(r3.data) ? r3.data.length : '?'} 个作品，含 TPL=${hasTpl}`);
  ok('ADMIN+subject GET /projects 200 且含该 SP 的模板', r3.status === 200 && hasTpl, r3.status);

  // 4. ADMIN 不带 subject 的 /projects 是自己的（不含 SP 的模板）——证明 subject 只对 ADMIN 改写身份
  const r4 = await req('GET', '/projects', { token: admin });
  const hasTpl4 = Array.isArray(r4.data) && r4.data.some((p) => p.id === TPL);
  console.log(`  ADMIN 无 subject /projects: ${r4.status}，含 SP 模板=${hasTpl4}`);
  ok('ADMIN 无 subject 看不到 SP 的模板（身份未串）', r4.status === 200 && !hasTpl4, hasTpl4);

  console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => { console.error('脚本异常', e); process.exit(1); });
