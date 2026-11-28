/**
 * 阶段一·台账化 E2E：验证 /team 端点的成员台账筛选能力
 *  - 全量列表（subject=dev_provider_001，6 条）
 *  - q 关键字 / accountStatus / staffRole / grantState 各筛选生效
 *  - grantState 内存过滤后分页 total 正确
 *  - 按 id 去重（dup=0）
 *  - 启停用 PATCH 生效并可通过状态筛选回查
 */
const BASE = 'http://localhost:3000';
const SUBJECT = 'dev_provider_001';
let pass = 0, fail = 0;
const ok = (name, cond, detail='') => { if (cond) { pass++; console.log('  PASS', name, detail); } else { fail++; console.log('  FAIL', name, detail); } };

const login = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ type: 'phone', account: '13800000002', password: 'dev123456' }),
});
const lb = await login.json();
const token = lb.accessToken || lb?.data?.accessToken;
const H = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
ok('ADMIN login', !!token);

async function list(qs='') {
  const url = `${BASE}/api/provider/team?page=1&pageSize=50&subject=${SUBJECT}${qs}`;
  const r = await fetch(url, { headers: H });
  const b = await r.json();
  const d = b?.data ?? b;
  const items = Array.isArray(d?.items) ? d.items : [];
  const ids = items.map(x=>x.id);
  return { status: r.status, total: d?.total ?? items.length, items, dup: ids.length - new Set(ids).size };
}

console.log('\n[1] 全量列表 + 去重');
const all = await list();
ok('全量返回 6 条', all.total === 6 && all.items.length === 6, `total=${all.total}`);
ok('无重复 id', all.dup === 0, `dup=${all.dup}`);
ok('视图含 grantState 字段', all.items.every(x=>'grantState' in x));

console.log('\n[2] accountStatus 筛选');
const actives = await list('&accountStatus=ACTIVE');
const expectedActive = all.items.filter(x=>x.accountStatus==='ACTIVE').length;
ok('ACTIVE 筛选数正确', actives.items.length === expectedActive && actives.total === expectedActive, `got=${actives.total} exp=${expectedActive}`);
ok('返回行均为 ACTIVE', actives.items.every(x=>x.accountStatus==='ACTIVE'));

console.log('\n[3] staffRole 筛选');
const designers = await list('&staffRole=' + encodeURIComponent('设计助理'));
ok('设计助理筛选命中', designers.items.length >= 1 && designers.items.every(x=>x.staffRole==='设计助理'), `got=${designers.items.length}`);

console.log('\n[4] q 关键字筛选（姓名/手机/工号）');
const byName = await list('&q=' + encodeURIComponent('阿依古丽'));
ok('姓名关键字命中', byName.items.length >= 1 && byName.items.some(x=>x.name.includes('阿依古丽')), `got=${byName.items.length}`);

console.log('\n[5] grantState 筛选（逻辑态，内存过滤 + 分页）');
const granted = await list('&grantState=GRANTED');
const unset = await list('&grantState=UNSET');
const expGranted = all.items.filter(x=>x.grantState==='GRANTED').length;
ok('GRANTED 筛选数正确', granted.items.length === expGranted && granted.total === expGranted, `got=${granted.total} exp=${expGranted}`);
ok('GRANTED 行均为 GRANTED', granted.items.every(x=>x.grantState==='GRANTED'));
ok('UNSET+GRANTED 覆盖全部', unset.items.length + granted.items.length === all.items.length, `${unset.total}+${granted.total} vs ${all.total}`);

console.log('\n[6] 组合筛选 status=ACTIVE + grantState=GRANTED');
const combo = await list('&accountStatus=ACTIVE&grantState=GRANTED');
ok('组合筛选均为 ACTIVE&GRANTED', combo.items.every(x=>x.accountStatus==='ACTIVE'&&x.grantState==='GRANTED'), `got=${combo.total}`);

console.log('\n[7] 启停用 PATCH + 状态回查');
const target = all.items.find(x=>x.accountStatus==='ACTIVE');
if (target) {
  const r = await fetch(`${BASE}/api/provider/team/${target.id}?subject=${SUBJECT}`, {
    method: 'PATCH', headers: H, body: JSON.stringify({ accountStatus: 'DISABLED' }),
  });
  const rb = await r.json();
  ok('PATCH 停用成功', r.status === 200 || r.status === 201, `status=${r.status}`);
  const disabled = await list('&accountStatus=DISABLED');
  ok('停用后可在 DISABLED 筛选中查到', disabled.items.some(x=>x.id===target.id));
  // 还原
  await fetch(`${BASE}/api/provider/team/${target.id}?subject=${SUBJECT}`, {
    method: 'PATCH', headers: H, body: JSON.stringify({ accountStatus: 'ACTIVE' }),
  });
  const restored = await list('&accountStatus=ACTIVE');
  ok('还原后重新出现在 ACTIVE', restored.items.some(x=>x.id===target.id));
} else {
  ok('找到可停用目标', false, 'no ACTIVE member');
}

console.log(`\n==== RESULT pass=${pass} fail=${fail} ====`);
process.exit(fail ? 1 : 0);
