/**
 * 阶段二·字典化 E2E：岗位字典 seed 幂等 + CRUD + 红线校验
 */
const BASE = 'http://localhost:3000';
let pass=0, fail=0;
const ok=(n,c,d='')=>{if(c){pass++;console.log('  PASS',n,d)}else{fail++;console.log('  FAIL',n,d)}};
const login = await fetch(`${BASE}/api/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'phone',account:'13800000002',password:'dev123456'})});
const lb=await login.json(); const token=lb.accessToken||lb?.data?.accessToken;
const H={Authorization:`Bearer ${token}`,'Content-Type':'application/json'};
ok('ADMIN login',!!token);
const api=(p,opt={})=>fetch(`${BASE}/api/org-governance${p}`,{headers:H,...opt}).then(async r=>({status:r.status,body:await r.json()}));

console.log('\n[1] seed 幂等');
const s1=await api('/posts/seed',{method:'POST'});
const s2=await api('/posts/seed',{method:'POST'});
ok('seed 首次全 skip（已 seed）',s1.body.skipped===s1.body.total,`total=${s1.body.total} inserted=${s1.body.inserted}`);
ok('seed 二次幂等',s2.body.inserted===0,`inserted=${s2.body.inserted}`);

console.log('\n[2] 岗位列表');
const all=await api('/posts');
ok('列表非空',Array.isArray(all.body)&&all.body.length>50,`count=${all.body.length}`);
const agent=await api('/posts?orgType=AGENT');
ok('按层筛选',agent.body.every(x=>x.orgType==='AGENT'),`count=${agent.body.length}`);

console.log('\n[3] 新建自定义岗位 + 红线校验');
const created=await api('/posts',{method:'POST',body:JSON.stringify({code:'AGENT::E2E测试岗',name:'E2E测试岗',orgType:'AGENT',perms:['feedback:handle','message:send'],dataScope:'self'})});
ok('新建成功',created.status===201||created.status===200,`status=${created.status}`);
const badPerm=await api('/posts',{method:'POST',body:JSON.stringify({code:'AGENT::E2E越权岗',name:'E2E越权岗',orgType:'AGENT',perms:['team:manage'],dataScope:'self'})});
ok('红线权限被拒（team:manage）',badPerm.status===400,`status=${badPerm.status}`);

console.log('\n[4] 更新 + 内置岗位不可删 + 删除自定义');
if(created.body.id){
  const upd=await api(`/posts/${created.body.id}`,{method:'PATCH',body:JSON.stringify({name:'E2E测试岗改名',sort:99,status:'DISABLED'})});
  ok('更新成功',upd.body.name==='E2E测试岗改名'&&upd.body.status==='DISABLED');
  const builtin=all.body.find(x=>x.builtin);
  if(builtin){
    const delB=await api(`/posts/${builtin.id}`,{method:'DELETE'});
    ok('内置岗位不可删',delB.status===400,`status=${delB.status}`);
  }
  const del=await api(`/posts/${created.body.id}`,{method:'DELETE'});
  ok('自定义岗位删除成功',del.status===200,`status=${del.status}`);
}

console.log(`\n==== RESULT pass=${pass} fail=${fail} ====`);
process.exit(fail?1:0);
