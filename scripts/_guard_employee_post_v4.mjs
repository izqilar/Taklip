/**
 * 守门：员工管理归属部门去重 + 岗位管理 v1.4（分层新建 / 表单顺序联动 / 移除默认权限）
 *  G1 归属部门：staffViewOrgId 与后端同源收窄 + 部门 id 去重
 *  G2 分层新建：OrgPostsPage createLayer；Agent/ProviderPostsPage 传入；后端 assertPostLayerManager + controller 去 ADMIN 守卫
 *  G3 表单顺序：岗位名称在 refCode 之前；编码候选三层 CONSOLE/AGENT/SP；联动取 hit.name
 *  G4 移除默认功能权限：岗位表单无 name="perms" / 「默认功能权限」；角色管理 perms 保留
 */
import fs from 'node:fs';

const read = (p) => fs.readFileSync(p, 'utf8');
const roles = read('apps/admin/src/pages/roles.tsx');
const gov = read('apps/admin/src/pages/orgGovernance.tsx');
const ctrl = read('apps/server/src/authorization/org-governance.controller.ts');
const tplSvc = read('apps/server/src/authorization/org-governance.service.ts');
let pass = 0, fail = 0;
const ok = (c, l) => { if (c) { pass++; console.log(`  ✅ ${l}`); } else { fail++; console.log(`  ❌ ${l}`); } };

console.log('[G1] 归属部门与员工组织同源 + 去重');
ok(/function staffViewOrgId\(org: OrgType\): string/.test(roles), '新增 staffViewOrgId 组织推导');
ok(/org === 'CONSOLE'\) return 'console'/.test(roles), '总台 orgId 固定 console（与 admin/team 后端同源）');
ok(/ctxMatch \?\? u\.id \?\? ''/.test(roles), '下层成员取 activeContext.orgId / 拥有者取自身 id');
ok(/const orgId = staffViewOrgId\(org\)/.test(roles), '部门候选加载使用 staffViewOrgId');
ok(/if \(orgId\) qs\.set\('orgId', orgId\)/.test(roles), '部门查询带 orgId 参数（不再只传 orgType）');
ok(/const seen = new Set<string>\(\)/.test(roles) && /seen\.has\(id\)/.test(roles), '部门选项按 id 去重');

console.log('[G2] 分层新建岗位（三端入口 + 后端越层门禁）');
ok(/createLayer\?: 'AGENT' \| 'PROVIDER'/.test(gov), 'OrgPostsPage 接受 createLayer 参数');
ok(/const canCreate = !readOnly \|\| !!createLayer/.test(gov), 'canCreate  Allow 分层新建');
ok(/export function AgentPostsPage[\s\S]{0,200}createLayer="AGENT"/.test(gov), '代理商岗位页接入 createLayer=AGENT');
ok(/export function ProviderPostsPage[\s\S]{0,200}createLayer="PROVIDER"/.test(gov), '服务商岗位页接入 createLayer=PROVIDER');
ok(/extra=\{canCreate \?/.test(gov), '新建岗位按钮由 canCreate 控制');
ok(/assertPostLayerManager\(actor, dto\.orgType\)/.test(tplSvc), 'createPost 调用分层门禁');
ok(/private assertPostLayerManager\(actor: JwtUser, orgType: string\): void/.test(tplSvc), 'service 定义 assertPostLayerManager');
ok(/originalRole === 'ADMIN' \|\| actor\?\.role === 'ADMIN'/.test(tplSvc), 'ADMIN 恒放行任意层');
ok(/const isOwner = \(actor\?\.role === ownerRole \|\| actor\?\.originalRole === ownerRole\)/.test(tplSvc), '拥有者按层角色精确匹配（防越层）');
ok(/s\.orgType === orgType && deriveGrantState\(s\) === 'GRANTED' && \(s\.funcPerms \?\? \[\]\)\.includes\('team:manage'\)/.test(tplSvc), '成员需 层匹配∩GRANTED∩team:manage');
ok(/ownerRole === 'ADMIN'/.test(tplSvc) && /无权创建该组织层的岗位/.test(tplSvc), '非本层拥有者角色越层被拒（CONSOLE 仅 ADMIN）');
const createBlock = ctrl.match(/@Post\('posts'\)\s*([\s\S]*?)createPost/)?.[1] ?? '';
ok(!/@Roles\('ADMIN'\)/.test(createBlock), 'createPost controller 无 @Roles(ADMIN)（否则下层被提前 403）');
ok(/@Post\('posts\/seed'\)[\s\S]{0,80}@Roles\('ADMIN'\)/.test(ctrl), 'seed 仍 ADMIN-only');

console.log('[G3] v1.6 编码隐式生成 + 顶部三单选（编码候选/联动/排序已移除）');
const postBlock = gov.slice(gov.indexOf('export function OrgPostsPage'), gov.indexOf('export function RoleTemplatesPage'));
ok(/name="name" label="岗位名称"/.test(postBlock), '岗位表单保留「岗位名称」字段');
ok(!/name="code"/.test(postBlock) && !/<Form\.Item[^>]*岗位编码/.test(postBlock), 'v1.6 岗位编码组件已移除（后端隐式生成）');
ok(!/name="sort"/.test(postBlock) && !/title: '排序'/.test(postBlock), 'v1.6 排序组件与列已移除');
ok(/<Radio\.Group value=\{orgType\}/.test(postBlock), 'v1.6 顶部组织层改为 Radio.Group');
ok(/<Radio\.Button value="CONSOLE">管理总台<\/Radio\.Button>/.test(postBlock) &&
   /<Radio\.Button value="AGENT">代理商<\/Radio\.Button>/.test(postBlock) &&
   /<Radio\.Button value="PROVIDER">服务商<\/Radio\.Button>/.test(postBlock), '三单选=管理总台/代理商/服务商');
ok(/dto\.orgType === 'PROVIDER' \? 'SP' : dto\.orgType/.test(tplSvc), 'v1.6 后端 code 层代号 PROVIDER→SP');
ok(/const code = `\$\{tag\}::\$\{name\}`/.test(tplSvc), 'v1.6 后端按 层代号::名称 隐式生成 code');
ok(!/doSeed/.test(gov) && !/从代码真源/.test(gov), 'v1.6 已从代码真源 seed 按钮已移除');

console.log('[G4] 岗位表单移除默认功能权限（角色管理不受影响）');
const drawerBlock = gov.slice(gov.indexOf('<Drawer title={editing ? \'编辑岗位\''), gov.indexOf('</Drawer>'));
ok(!/name="perms"/.test(drawerBlock), '岗位表单无 name="perms" 字段');
ok(!/label="默认功能权限/.test(drawerBlock), '岗位表单无「默认功能权限」表单项（注释说明不算）');
ok(/code: _code, sort: _sort/.test(gov) && /perms: _perms, serviceType: _svc/.test(gov), 'submit 剥离 perms/serviceType/code/sort 字段');
ok(/perms: \[\]/.test(read('apps/server/src/authorization/org-governance.service.ts')), 'v1.5 后端新建岗位 perms 落空数组');
ok(/name="perms"[\s\S]{0,80}默认功能权限/.test(gov) === false && /funcPerms/.test(gov), '角色管理仍保留权限配置（funcPerms 真源未动）');

console.log(`\nRESULT ${pass}/${pass + fail} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
