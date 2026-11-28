/** 账户详情派生字段验证：完整区域路径 + 按 region 匹配所属主管部门 */
const BASE = 'http://localhost:3000';
const tokenCache = new Map();
async function login(account, password) {
  if (tokenCache.has(account)) return tokenCache.get(account);
  for (let attempt = 0; attempt < 8; attempt++) {
    const r = await fetch(BASE + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'phone', account, password }),
    });
    const j = await r.json().catch(() => ({}));
    if (j.accessToken) { tokenCache.set(account, j.accessToken); return j.accessToken; }
    if (r.status === 429) { await new Promise(res => setTimeout(res, 15000)); continue; }
    throw new Error(`login failed ${account}: ${JSON.stringify(j).slice(0,200)}`);
  }
  throw new Error('login rate-limit retries exhausted: ' + account);
}
const hdr = (t) => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${t}` });
let pass=0, fail=0;
const check = (name, ok, detail='') => { if(ok){pass++;console.log('PASS',name);} else {fail++;console.log('FAIL',name,detail);} };

// 1) 运营端超管视角：/admin/users/:id 查看辖区用户 T1（cmw4...15y）
const adminToken = await login('13800000002', 'dev123456');
const r1 = await fetch(BASE + '/api/admin/users/cmw4afegw000lrp9vc2wac15y', { headers: hdr(adminToken) });
const u1 = await r1.json().catch(()=>({}));
console.log('=== T1 admin 详情 ===', JSON.stringify({regionNamePath:u1.regionNamePath, superiorOrg:u1.superiorOrg, region:u1.region},null,2));
check('T1 完整区域路径', u1.regionNamePath === '新疆维吾尔自治区 / 乌鲁木齐市 / 水磨沟区', u1.regionNamePath);
check('T1 主管部门=服务商阿乐腾请柬设计坊', u1.superiorOrg?.name === '阿乐腾请柬设计坊' && u1.superiorOrg?.role === 'SERVICE_PROVIDER', JSON.stringify(u1.superiorOrg));

// 2) 服务商 dev_user_004（13800000004）→ 城市代理商 乌鲁木齐宏盟婚庆服务有限公司
const r2 = await fetch(BASE + '/api/admin/users/dev_user_004', { headers: hdr(adminToken) });
const u2 = await r2.json().catch(()=>({}));
console.log('=== 服务商 admin 详情 ===', JSON.stringify({regionNamePath:u2.regionNamePath, superiorOrg:u2.superiorOrg},null,2));
check('服务商完整区域路径', u2.regionNamePath === '新疆维吾尔自治区 / 乌鲁木齐市 / 水磨沟区', u2.regionNamePath);
check('服务商主管部门=代理商乌鲁木齐宏盟婚庆服务有限公司', u2.superiorOrg?.name === '乌鲁木齐宏盟婚庆服务有限公司' && u2.superiorOrg?.role === 'AGENT', JSON.stringify(u2.superiorOrg));

// 3) web 用户视角 /user/dashboard（USER 13900001001）
const userToken = await login('13900001001', 'Test123456');
const r3 = await fetch(BASE + '/api/user/dashboard', { headers: hdr(userToken) });
const d3 = await r3.json().catch(()=>({}));
console.log('=== web dashboard 派生字段 ===', JSON.stringify({regionNamePath:d3.regionNamePath, superiorOrg:d3.superiorOrg, role:d3.profile?.role},null,2));
check('dashboard 含 regionNamePath 字段', 'regionNamePath' in d3, Object.keys(d3).slice(0,10).join(','));
check('dashboard 含 superiorOrg 字段', 'superiorOrg' in d3, Object.keys(d3).slice(0,10).join(','));

console.log(`\n=== ${pass} PASS / ${fail} FAIL ===`);
process.exitCode = fail ? 1 : 0;
