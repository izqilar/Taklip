/**
 * 守门：岗位管理 v1.6（排序/编码组件清理 + 组织三单选 + seed 按钮删除 + 来源按创建者身份）
 *  G1 排序列清理：列表无「排序」列、无 sortDraft/doReorder、后端无 reorderPosts 端点/服务；
 *  G2 编码隐式生成：表单无 code/sort 组件与回填逻辑；后端 createPost 按 `${层代号}::${名称}` 生成 code；
 *  G3 组织三单选：顶部 Radio.Group（管理总台/代理商/服务商），默认 CONSOLE，无「全部组织层」下拉；
 *  G4 seed 按钮删除：前端无 doSeed / 「从代码真源」按钮（后端 seed 端点保留供初始化/脚本）；
 *  G5 来源逻辑：builtin 按 actor 身份判定（ADMIN→内置，其他→自定义），与 orgType 无关。
 */
import fs from 'node:fs';

const read = (p) => fs.readFileSync(p, 'utf8');
const gov = read('apps/admin/src/pages/orgGovernance.tsx');
const svc = read('apps/server/src/authorization/org-governance.service.ts');
const ctrl = read('apps/server/src/authorization/org-governance.controller.ts');
let pass = 0, fail = 0;
const ok = (c, l) => { if (c) { pass++; console.log(`  ✅ ${l}`); } else { fail++; console.log(`  ❌ ${l}`); } };

const postBlock = gov.slice(gov.indexOf('export function OrgPostsPage'), gov.indexOf('/* ══════════════════════ 阶段三'));
const createBlock = svc.slice(svc.indexOf('async createPost'), svc.indexOf('/** 更新岗位'));

console.log('[G1] 排序字段及展示/重排代码彻底清理');
ok(!/title: '排序'/.test(postBlock), '列表无「排序」列');
ok(!/title: '序号'/.test(postBlock) === false, '列表保留「序号」列');
ok(!/sortDraft/.test(postBlock), '前端无 sortDraft state');
ok(!/doReorder/.test(postBlock), '前端无 doReorder 函数');
ok(!/posts\/reorder/.test(gov), '前端不再调用 posts/reorder');
ok(!/async reorderPosts/.test(svc), '后端 service 无 reorderPosts');
ok(!/posts\/reorder/.test(ctrl), '后端 controller 无 posts/reorder 端点');
ok(!/dto\.sort|data\.sort|sort: \{ increment/.test(svc.slice(svc.indexOf('async createPost'), svc.indexOf('/** 删除岗位'))), 'createPost/updatePost 无 sort 读写');
ok(/title: '岗位编码', dataIndex: 'code'/.test(postBlock), '列表「岗位编码」字段消费 code 列');

console.log('[G2] 编码组件移除 + 后端隐式生成');
ok(!/name="code"/.test(postBlock), '新建/编辑表单无 code 组件');
ok(!/name="sort"/.test(postBlock), '新建/编辑表单无 sort 组件');
ok(!/onNameChange|onCodeSelect/.test(postBlock), '无编码回填/联动函数');
ok(!/codeOptions/.test(postBlock), '无编码候选 state');
ok(!/layerTagOf\(/.test(postBlock), '前端无层代号映射函数');
ok(/const tag = dto\.orgType === 'PROVIDER' \? 'SP' : dto\.orgType;/.test(createBlock), '后端 code 层代号 PROVIDER→SP');
ok(/const code = `\$\{tag\}::\$\{name\}`/.test(createBlock), '后端按 ${tag}::${name} 隐式生成 code');
ok(!/dto\.code/.test(createBlock), 'createPost 不信任前端 code 入参');
ok(/await gov\('\/posts', 'post', \{ \.\.\.postPayload, orgType: layer \}\)/.test(postBlock), '前端提交不携带 code');

console.log('[G3] 组织层三单选（默认管理总台）');
ok(/<Radio\.Group value=\{orgType\}/.test(postBlock), '顶部为 Radio.Group');
ok(/<Radio\.Button value="CONSOLE">管理总台<\/Radio\.Button>/.test(postBlock), '含「管理总台」单选');
ok(/<Radio\.Button value="AGENT">代理商<\/Radio\.Button>/.test(postBlock), '含「代理商」单选');
ok(/<Radio\.Button value="PROVIDER">服务商<\/Radio\.Button>/.test(postBlock), '含「服务商」单选');
ok(/scope\.orgType === 'ALL' \? 'CONSOLE' : scope\.orgType/.test(postBlock), '默认选中管理总台 CONSOLE');
ok(!/value="ALL">全部组织层/.test(postBlock), '已移除「全部组织层」下拉项');
ok(/import \{[^}]*\bRadio\b[^}]*\} from 'antd'/.test(gov), '已导入 antd Radio');

console.log('[G4] seed 按钮及相关代码删除');
ok(!/doSeed/.test(gov), '前端无 doSeed 函数');
ok(!/从代码真源/.test(gov), '前端无「从代码真源 seed」按钮');
ok(!/posts\/seed/.test(gov), '前端不再调用 posts/seed');
ok(/@Post\('posts\/seed'\)/.test(ctrl), '后端 seed 端点保留（初始化/脚本用）');

console.log('[G5] 来源(builtin)按创建者身份判定');
ok(/const isSuperAdmin = actor\?\.originalRole === 'ADMIN' \|\| actor\?\.role === 'ADMIN';/.test(createBlock), '按 originalRole/role=ADMIN 判定超级管理员');
ok(/builtin: isSuperAdmin/.test(createBlock), 'builtin 落 isSuperAdmin（与 orgType 无关）');
ok(!/builtin: false/.test(createBlock), '不再恒置 builtin=false');
ok(!/dto\.orgType === 'CONSOLE'[^;]*builtin/.test(createBlock), 'builtin 不依赖 orgType');
ok(/dataIndex: 'builtin'/.test(postBlock), '列表「来源」列消费 builtin');

console.log(`\nRESULT ${pass}/${pass + fail} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
