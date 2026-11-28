/**
 * 服务商岗位字典去重治理（停用冗余条，不物理删除）
 *
 * 目标形态（保留工种维度）：
 *  - 通用管理岗（负责人/客服专员/店长调度/财务专员）：仅留通用条 serviceType=null，停用其 6 工种带工种条（24 条）
 *  - 12 个工种专属专业岗：仅留带工种条，停用其通用条 serviceType=null（12 条）
 *  - 合计停用 36 条；PROVIDER 53 → 17 ACTIVE
 *
 * 幂等：重复执行只会跳过已 DISABLED 的条。默认 dry-run，加 --apply 才实际停用。
 * 全程走 org-governance REST API（审计自动落库），不改数据库、不碰 core 常量。
 */
import { TEAM_SVC_META, PROVIDER_COMMON_ROLES } from '../packages/core/dist/index.js';

const APPLY = process.argv.includes('--apply');
const BASE = 'http://localhost:3000';

const login = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ type: 'phone', account: '13800000002', password: 'dev123456' }),
});
const token = (await login.json()).accessToken;
if (!token) { console.error('登录失败'); process.exit(1); }
const H = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

// 派生分类集合（与 seedPosts 同口径）
const genericManagers = new Set(['负责人', '客服专员', ...PROVIDER_COMMON_ROLES]);
const svcSpecific = new Set();
for (const meta of Object.values(TEAM_SVC_META)) {
  for (const role of meta.roles) if (!genericManagers.has(role)) svcSpecific.add(role);
}
console.log('通用管理岗:', [...genericManagers].join('、'));
console.log('工种专属专业岗(' + svcSpecific.size + '):', [...svcSpecific].join('、'));

const posts = await fetch(`${BASE}/api/org-governance/posts`, { headers: H }).then(r => r.json());
const provider = posts.filter(p => p.orgType === 'PROVIDER');
console.log(`\nPROVIDER 岗位总数: ${provider.length}`);

// 目标停用清单
const toDisable = [];
for (const p of provider) {
  const parts = p.code.split('::'); // PROVIDER::{svc}::{role} 或 PROVIDER::{role}
  const isSvcScoped = parts.length === 3;
  const role = parts[parts.length - 1];
  let reason = null;
  if (genericManagers.has(role) && isSvcScoped) reason = '通用管理岗的带工种冗余条';
  else if (svcSpecific.has(role) && !isSvcScoped) reason = '专业岗的通用冗余条';
  if (reason && p.status === 'ACTIVE') toDisable.push({ id: p.id, code: p.code, name: p.name, reason });
}

console.log(`\n=== 待停用 ${toDisable.length} 条 ===`);
for (const x of toDisable) console.log(`  DISABLE  ${x.code}  (${x.reason})`);

// 核对停用工种/通用分布
const gmSvc = toDisable.filter(x => x.reason.includes('通用管理岗')).length;
const spGen = toDisable.filter(x => x.reason.includes('专业岗')).length;
console.log(`\n核对: 通用管理岗带工种条=${gmSvc}(期望24)  专业岗通用条=${spGen}(期望12)  合计=${toDisable.length}(期望36)`);

// 期望保留的 17 条
const keep = provider.filter(p => !toDisable.some(x => x.id === p.id));
console.log(`\n=== 保留 ${keep.length} 条(期望17) ===`);
for (const p of keep) console.log(`  KEEP  ${p.code}  svc=${p.serviceType ?? '-'}`);

if (!APPLY) {
  console.log('\n[DRY-RUN] 未做任何修改。加 --apply 执行停用。');
  process.exit(0);
}

console.log('\n[APPLY] 开始停用...');
let ok = 0, fail = 0;
for (const x of toDisable) {
  const r = await fetch(`${BASE}/api/org-governance/posts/${x.id}`, {
    method: 'PATCH', headers: H, body: JSON.stringify({ status: 'DISABLED' }),
  });
  if (r.ok) ok++; else { fail++; console.log('  FAIL', x.code, r.status, (await r.text()).slice(0, 120)); }
}
console.log(`\n完成: 停用成功 ${ok}, 失败 ${fail}`);
