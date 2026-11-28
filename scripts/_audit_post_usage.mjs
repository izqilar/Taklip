/**
 * 岗位字典使用侧只读审计：OrgStaff 实际 staffRole/serviceType 分布 + 角色模板引用
 */
const BASE = 'http://localhost:3000';
const login = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ type: 'phone', account: '13800000002', password: 'dev123456' }),
});
const token = (await login.json()).accessToken;
const H = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

// 成员台账（分页拉全量）
const staffAll = await fetch(`${BASE}/api/console/admin/staff?size=500`, { headers: H }).then(r => r.json()).catch(() => null);
const rows = Array.isArray(staffAll) ? staffAll : (staffAll?.data ?? staffAll?.items ?? []);
console.log('=== OrgStaff 总数:', rows.length, '===');
if (rows.length) {
  const dist = {};
  for (const s of rows) {
    const k = `${s.orgType}|svc=${s.serviceType ?? '-'}|role=${s.staffRole}`;
    dist[k] = (dist[k] || 0) + 1;
  }
  console.log('成员岗位分布:');
  for (const [k, n] of Object.entries(dist).sort((a, b) => b[1] - a[1])) console.log(`   ${n}×  ${k}`);
  // 是否存在 staffRole 存的是带前缀 code 的情况
  const prefixed = rows.filter(s => (s.staffRole || '').includes('::'));
  console.log(`\nstaffRole 含 '::' 前缀的成员数: ${prefixed.length}（应为 0，证明使用侧按纯名称）`);
}

// 角色模板引用
const tpls = await fetch(`${BASE}/api/org-governance/templates`, { headers: H }).then(r => r.json()).catch(() => []);
const tplArr = Array.isArray(tpls) ? tpls : (tpls?.data ?? []);
console.log(`\n=== 角色模板总数: ${tplArr.length} ===`);
for (const t of tplArr.slice(0, 30)) {
  console.log(`   ${t.orgType}|svc=${t.serviceType ?? '-'}|${t.name} → staffRole=${t.staffRole}`);
}
