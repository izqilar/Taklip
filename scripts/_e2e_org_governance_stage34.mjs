/**
 * 阶段三+四 E2E：角色模板 / 批量授予 / 部门树
 */
const BASE='http://localhost:3000';
let pass=0,fail=0;
const ok=(n,c,d='')=>{if(c){pass++;console.log('  PASS',n,d)}else{fail++;console.log('  FAIL',n,d)}};
const login=await fetch(`${BASE}/api/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'phone',account:'13800000002',password:'dev123456'})});
const lb=await login.json();const token=lb.accessToken||lb?.data?.accessToken;const H={Authorization:`Bearer ${token}`,'Content-Type':'application/json'};
ok('ADMIN login',!!token);
const api=(p,m='get',b)=>fetch(`${BASE}/api/org-governance${p}`,{method:m.toUpperCase(),headers:H,body:b?JSON.stringify(b):undefined}).then(async r=>({status:r.status,body:await r.json()}));

const RUN = Date.now().toString().slice(-6); // 每次运行唯一后缀，避免重跑撞同名校验
console.log('\n[1] 角色模板 CRUD + 红线');
// 🔴 角色管理 v2：岗位不属于角色链路；默认角色通过单独 PATCH 验证，避免脚本残留全局默认
const tpl=await api('/templates','post',{orgType:'PROVIDER',name:`E2E测试模板_${RUN}`,funcPerms:['order:view','message:send'],dataScope:'service',isDefault:false,remark:'E2E'});
ok('新建模板成功',tpl.status===201||tpl.status===200,`status=${tpl.status} id=${tpl.body.id}`);
const tplId=tpl.body.id;
const badTpl=await api('/templates','post',{orgType:'AGENT',name:'E2E越权模板',funcPerms:['team:manage'],dataScope:'self'});
ok('红线权限被拒',badTpl.status===400,`status=${badTpl.status}`);
const dupTpl=await api('/templates','post',{orgType:'PROVIDER',name:`E2E测试模板_${RUN}`,funcPerms:['order:view'],dataScope:'self'});
ok('同名模板拒绝（组织内唯一）',dupTpl.status===409,`status=${dupTpl.status}`);
const upd=await api(`/templates/${tplId}`,'patch',{name:`E2E测试模板改名_${RUN}`,dataScope:'provider'});
ok('模板更新成功',upd.body.name===`E2E测试模板改名_${RUN}`&&upd.body.dataScope==='provider');

console.log('\n[2] 默认模板查询（v2：开启后全局唯一，查询完立即关闭）');
await api(`/templates/${tplId}`,'patch',{isDefault:true});
const list=await api('/templates?orgType=PROVIDER');
ok('默认模板在列表中',list.body.some(t=>t.id===tplId&&t.isDefault===true));
ok('默认角色全局唯一',list.body.filter(t=>t.isDefault).length===1);
await api(`/templates/${tplId}`,'patch',{isDefault:false});

console.log('\n[3] 批量授予（走授权闸门）');
// dev_provider_001 有 6 名成员，取 2 名 ACTIVE
const mb=await fetch(`${BASE}/api/provider/team?page=1&pageSize=50&subject=dev_provider_001`,{headers:H}).then(r=>r.json());
const items=mb?.items??mb?.data?.items??[];
const targets=items.filter(x=>x.accountStatus==='ACTIVE').slice(0,2).map(x=>x.id);
ok('拿到批量授予目标',targets.length>=1,`targets=${targets.length}`);
if(targets.length){
  const bg=await api('/templates/batch-grant','post',{orgType:'PROVIDER',orgId:'dev_provider_001',staffIds:targets,templateId:tplId});
  ok('批量授予成功',bg.body.succeeded>=1,`succeeded=${bg.body.succeeded} failed=${bg.body.failed}`);
  // 回查：目标成员 funcPerms 已按模板写入
  const after=await fetch(`${BASE}/api/provider/team?page=1&pageSize=50&subject=dev_provider_001`,{headers:H}).then(r=>r.json());
  const afterItems=after?.items??after?.data?.items??[];
  const t1=afterItems.find(x=>x.id===targets[0]);
  ok('授予后权限落库',!!t1&&t1.funcPerms.includes('order:view')&&t1.funcPerms.includes('message:send'),`perms=${t1?.funcPerms}`);
}

console.log('\n[4] 组织部门树 CRUD + 引用保护');
const d1=await api('/depts','post',{orgType:'PROVIDER',orgId:'e2e_dept_org',name:'客服部',orderNum:1});
ok('新建一级部门',d1.status===201||d1.status===200,`id=${d1.body.id}`);
const deptId=d1.body.id;
const d2=await api('/depts','post',{orgType:'PROVIDER',orgId:'e2e_dept_org',parentId:deptId,name:'售后组',orderNum:1});
ok('新建子部门',d2.status===201||d2.status===200,`ancestors=${d2.body.ancestors}`);
ok('子部门 ancestors 正确',d2.body.ancestors===deptId,`ancestors=${d2.body.ancestors}`);
const delParent=await api(`/depts/${deptId}`,'delete');
ok('有子部门的父部门不可删',delParent.status===409,`status=${delParent.status}`);
const delChild=await api(`/depts/${d2.body.id}`,'delete');
ok('删除子部门成功',delChild.status===200);
const delParent2=await api(`/depts/${deptId}`,'delete');
ok('子部门删除后父部门可删',delParent2.status===200);

console.log('\n[5] 清理模板');
const delTpl=await api(`/templates/${tplId}`,'delete');
// 批量授予时写了 templateId，删除会被引用保护拒绝（符合预期）
console.log('  模板删除结果 status=',delTpl.status,'(若 409 说明引用保护生效)');
ok('模板引用保护或删除成功',[200,409].includes(delTpl.status));

console.log(`\n==== RESULT pass=${pass} fail=${fail} ====`);
process.exit(fail?1:0);
