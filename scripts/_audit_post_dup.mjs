/**
 * 岗位字典重复项只读审计（不修改任何数据）
 * 用途：拉取全部 org_post，按 name 分组，分析服务商层重点岗位重复情况。
 */
const BASE = 'http://localhost:3000';
const login = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ type: 'phone', account: '13800000002', password: 'dev123456' }),
});
const lb = await login.json();
const token = lb.accessToken || lb?.data?.accessToken;
if (!token) { console.error('登录失败', JSON.stringify(lb).slice(0, 300)); process.exit(1); }
const H = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

const all = await fetch(`${BASE}/api/org-governance/posts`, { headers: H }).then(r => r.json());
console.log('=== 岗位字典总数:', all.length, '===');

const byOrg = {};
for (const p of all) byOrg[p.orgType] = (byOrg[p.orgType] || 0) + 1;
console.log('按层分布:', JSON.stringify(byOrg));

// 按 name 聚合（跨层 & 层内）
const groupByName = {};
for (const p of all) {
  (groupByName[p.name] ||= []).push(p);
}
const dupNames = Object.entries(groupByName).filter(([, arr]) => arr.length > 1);
console.log(`\n=== 同名多次出现的岗位名（共 ${dupNames.length} 个）===\n`);
for (const [name, arr] of dupNames.sort((a, b) => b[1].length - a[1].length)) {
  const orgs = [...new Set(arr.map(x => x.orgType))].join('/');
  const svcs = [...new Set(arr.map(x => x.serviceType).filter(Boolean))];
  const permsSets = new Set(arr.map(x => (x.perms || []).slice().sort().join(',')));
  const scopes = [...new Set(arr.map(x => x.dataScope))];
  const builtins = [...new Set(arr.map(x => x.builtin))];
  const statuses = [...new Set(arr.map(x => x.status))];
  console.log(`【${name}】 ${arr.length} 条 | 层=${orgs} | 工种数=${svcs.length} | perms组合数=${permsSets.size} | scope=${scopes.join(',')} | builtin=${builtins.join(',')} | status=${statuses.join(',')}`);
  for (const x of arr) {
    console.log(`   - ${x.code}  svc=${x.serviceType ?? '-'}  sort=${x.sort}  scope=${x.dataScope}  builtin=${x.builtin}  perms=[${(x.perms || []).join(',')}]`);
  }
}

// 重点项：精确输出
const focus = ['负责人', '财务专员', '店长/调度', '客服专员'];
console.log('\n\n================ 重点项明细 ================');
for (const name of focus) {
  const arr = groupByName[name] || [];
  console.log(`\n### ${name} —— ${arr.length} 条`);
  for (const x of arr) {
    console.log(`   ${x.code} | org=${x.orgType} svc=${x.serviceType ?? '-'} | scope=${x.dataScope} | perms=[${(x.perms || []).join(',')}] | builtin=${x.builtin} status=${x.status} remark=${x.remark ?? '-'}`);
  }
}
