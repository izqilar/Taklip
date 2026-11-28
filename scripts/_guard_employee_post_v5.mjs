/**
 * 守门：岗位管理 v1.5（工种/权限数据清理 + 编码分层回填 + 总台默认值 + 序号/排序列 + 状态 Switch）
 *  G1 工种/权限清理：列表无「工种」「默认权限」列、无工种筛选；后端 create/update 不校验/保存 perms
 *  G2 编码分层回填：候选仅当前层（layerTagOf + activeLayer）；名称输入回填 `${tag}::${名称}`；code 真实落库
 *  G3 总台默认值：新建组织层默认 CONSOLE；排序默认 rows.length+1；后端 createPost sort 后移
 *  G4 序号/排序列：序号 + 排序输入框 + 回车 doReorder；后端 reorderPosts 事务重排
 *  G5 状态 Switch：状态列 Switch，onChange doToggleStatus
 */
import fs from 'node:fs';

const read = (p) => fs.readFileSync(p, 'utf8');
const gov = read('apps/admin/src/pages/orgGovernance.tsx');
const svc = read('apps/server/src/authorization/org-governance.service.ts');
const ctrl = read('apps/server/src/authorization/org-governance.controller.ts');
let pass = 0, fail = 0;
const ok = (c, l) => { if (c) { pass++; console.log(`  ✅ ${l}`); } else { fail++; console.log(`  ❌ ${l}`); } };

// 岗位页面组件片段（到阶段三之前）
const postBlock = gov.slice(gov.indexOf('export function OrgPostsPage'), gov.indexOf('/* ══════════════════════ 阶段三'));

console.log('[G1] 工种/权限数据彻底清理');
ok(!/title: '工种'/.test(postBlock), '岗位列表已删除「工种」列');
ok(!/title: '默认权限'/.test(postBlock), '岗位列表已删除「默认权限」列');
ok(!/工种筛选/.test(postBlock), '筛选栏已删除工种筛选框');
ok(!/dataIndex: 'serviceType'/.test(postBlock), '岗位列表无 serviceType 列');
ok(!/dataIndex: 'perms'/.test(postBlock), '岗位列表无 perms 列');
const logicBlock = postBlock.replace(/\/\/.*$/gm, '').replace(/const \{ refCode: _refCode, perms: _perms, serviceType: _svc, code: _code, sort: _sort, \.\.\.postPayload \} = v;/, '');
const createBlock = svc.slice(svc.indexOf('async createPost'), svc.indexOf('/** 更新岗位'));
ok(!/serviceType/.test(logicBlock), '岗位页面逻辑无 serviceType 变量（仅 submit 防御性剥离，注释除外）');
ok(!/checkFuncPerms/.test(createBlock), 'createPost 不再校验 perms');
ok(!/checkFuncPerms/.test(svc.slice(svc.indexOf('async updatePost'), svc.indexOf('/** 删除岗位'))), 'updatePost 不再校验 perms');
ok(/perms: \[\]/.test(createBlock), '新建岗位 perms 落空数组');
ok(!/serviceType\?: string/.test(createBlock), 'createPost DTO 无 serviceType');
ok(!/@Query\('serviceType'\)/.test(ctrl), 'controller listPosts 不再暴露 serviceType 查询参数');

console.log('[G2] v1.6 编码后端隐式生成（编码候选/联动组件已移除）');
ok(/dto\.orgType === 'PROVIDER' \? 'SP' : dto\.orgType/.test(createBlock), '后端 code 层代号 PROVIDER→SP');
ok(/const code = `\$\{tag\}::\$\{name\}`/.test(createBlock), '后端按 层代号::名称 隐式生成 code');
ok(!/dto\.code/.test(createBlock), 'createPost 不信任前端 code 入参');
ok(!/name="code"/.test(postBlock) && !/<Form\.Item[^>]*岗位编码/.test(postBlock), '表单无岗位编码组件');
ok(!/layerTagOf|activeLayer|onNameChange|onCodeSelect|codeOptions/.test(postBlock), '前端无编码候选/联动残留函数');
ok(!/CUSTOM_\$\{Date/.test(postBlock), '不再用 CUSTOM 时间戳生成编码');
ok(/<Radio\.Group value=\{orgType\}/.test(postBlock), '顶部组织层改为 Radio.Group 三单选');

console.log('[G3] 总台默认值 + 排序/reorder 已移除');
ok(/orgType: createLayer \?\? 'CONSOLE'/.test(postBlock), '新建组织层默认 CONSOLE（管理总台）');
ok(!/sort: rows\.length \+ 1/.test(postBlock), '前端不再设置 sort 默认值');
ok(!/sort: \{ increment: 1 \}/.test(createBlock), 'createPost 不再做 sort 后移');
ok(!/async reorderPosts/.test(svc) && !/@Post\('posts\/reorder'\)/.test(ctrl), '后端 reorderPosts 端点已移除');

console.log('[G4] 序号列保留 + 排序列/reorder 已清理');
ok(/title: '序号'/.test(postBlock) && /render: \(_: any, __: any, i: number\) => i \+ 1/.test(postBlock), '列表保留「序号」列');
ok(!/title: '排序'/.test(postBlock), '列表已删除「排序」列');
ok(!/doReorder|sortDraft|onPressEnter/.test(postBlock), '前端无排序列输入框/回车调整逻辑');
ok(!/async reorderPosts/.test(svc) && !/仅管理总台可调整岗位排序/.test(svc), '后端无 reorder 排序逻辑与门禁');

console.log('[G5] 状态 Switch');
ok(/title: '状态', dataIndex: 'status'/.test(postBlock) && /<Switch[\s\S]{0,120}checked=\{v === 'ACTIVE'\}/.test(postBlock), '状态列改为 Switch');
ok(/checkedChildren="启用" unCheckedChildren="停用"/.test(postBlock), 'Switch 开启=启用/关闭=停用');
ok(/onChange=\{\(checked\) => doToggleStatus\(r, checked\)\}/.test(postBlock), 'Switch 切换调用 doToggleStatus');
ok(/const doToggleStatus = async/.test(postBlock) && /status: checked \? 'ACTIVE' : 'DISABLED'/.test(postBlock), 'doToggleStatus 映射状态值');

console.log(`\nRESULT ${pass}/${pass + fail} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
