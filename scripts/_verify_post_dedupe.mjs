/**
 * 岗位字典去重治理验收（只读校验，不改数据；唯一写动作是 seed 幂等测试本身）
 */
const BASE = 'http://localhost:3000';
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  PASS', n, d); } else { fail++; console.log('  FAIL', n, d); } };

const l = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ type: 'phone', account: '13800000002', password: 'dev123456' }),
});
const t = (await l.json()).accessToken;
const H = { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' };

console.log('\n[1] seed 幂等 + 不复活停用条');
const s1 = await fetch(`${BASE}/api/org-governance/posts/seed`, { method: 'POST', headers: H }).then(r => r.json());
console.log('  seed 结果:', JSON.stringify(s1));
ok('seed 全跳过（无新增）', s1.inserted === 0, `inserted=${s1.inserted}, total=${s1.total}`);
ok('seed 新规则产出 27 条', s1.total === 27, `total=${s1.total}`);

console.log('\n[2] 岗位字典状态统计');
const posts = await fetch(`${BASE}/api/org-governance/posts`, { headers: H }).then(r => r.json());
const provider = posts.filter(p => p.orgType === 'PROVIDER');
const pActive = provider.filter(p => p.status === 'ACTIVE');
const pDisabled = provider.filter(p => p.status === 'DISABLED');
ok('PROVIDER ACTIVE = 17', pActive.length === 17, `active=${pActive.length}`);
ok('PROVIDER DISABLED = 36', pDisabled.length === 36, `disabled=${pDisabled.length}`);
// 无同名 ACTIVE 重复
const nameCount = {};
for (const p of pActive) nameCount[p.name] = (nameCount[p.name] || 0) + 1;
const dups = Object.entries(nameCount).filter(([, n]) => n > 1);
ok('ACTIVE 无同名重复', dups.length === 0, `重复: ${JSON.stringify(dups)}`);

console.log('\n[3] 通用管理岗仅通用条 ACTIVE');
for (const role of ['负责人', '客服专员', '店长/调度', '财务专员']) {
  const active = pActive.filter(p => p.name === role);
  ok(`${role} 仅 1 条且 svc=null`, active.length === 1 && active[0].serviceType == null,
    `count=${active.length}, svc=${active[0]?.serviceType}`);
}
console.log('\n[4] 专业岗仅带工种条 ACTIVE');
for (const role of ['摄影师', '花艺师', '司仪', '灯光师', '设计助理']) {
  const active = pActive.filter(p => p.name === role);
  ok(`${role} 仅 1 条且带工种`, active.length === 1 && !!active[0].serviceType,
    `count=${active.length}, svc=${active[0]?.serviceType}`);
}

console.log('\n[5] 跨层同名项保留（AGENT vs PROVIDER）');
const agentFinance = posts.find(p => p.code === 'AGENT::财务专员');
const provFinance = posts.find(p => p.code === 'PROVIDER::财务专员');
ok('AGENT::财务专员 ACTIVE', agentFinance?.status === 'ACTIVE');
ok('PROVIDER::财务专员 ACTIVE', provFinance?.status === 'ACTIVE');
ok('两层财务专员权限不同（保留例外）',
  JSON.stringify(agentFinance?.perms) !== JSON.stringify(provFinance?.perms));

console.log('\n[6] E2E 模板清理');
const tpls = await fetch(`${BASE}/api/org-governance/templates`, { headers: H }).then(r => r.json());
ok('E2E 模板仅剩 1 条且已停用', tpls.length === 1 && tpls[0].status === 'DISABLED',
  `count=${tpls.length}, status=${tpls[0]?.status}`);

console.log(`\n==== 结果: ${pass} PASS / ${fail} FAIL ====`);
process.exit(fail ? 1 : 0);
