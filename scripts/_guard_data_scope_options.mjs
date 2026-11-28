/**
 * 守门：角色模板「数据范围」下拉按组织层分层过滤（最小改动方案）。
 *
 * 背景：角色模板表单曾用全量 SCOPE_TEXT 渲染下拉，导致代理商/服务商看到 all（全平台）等越界项；
 *       后端 validDataScope(org) 按 SCOPE_BY_ORG 白名单强校验，形成「看得见存不了」的不一致。
 * 本守门固化：
 *  - 源码层面：下拉不再用全量 SCOPE_TEXT，改按 SCOPE_OPTS_BY_ORG[effectiveOrg] 过滤；
 *  - 存量回显：越界值不丢弃（追加「存量」项）；新建切层重置 self；
 *  - 真源一致：三视角下拉 value 与后端 white-list SCOPE_BY_ORG 完全同源；
 *  - 无回归：员工授权抽屉 roles.tsx 仍走分层真源。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

const SRC = fs.readFileSync(path.join(ROOT, 'apps/admin/src/pages/orgGovernance.tsx'), 'utf8');
const ROLES = fs.readFileSync(path.join(ROOT, 'apps/admin/src/pages/roles.tsx'), 'utf8');
const core = require(path.join(ROOT, 'packages/core/dist/index.js'));

let pass = 0;
let fail = 0;
const check = (cond, msg) => {
  if (cond) { pass += 1; }
  else { fail += 1; console.log('  ❌', msg); }
};

console.log('--- 源码：角色模板表单数据范围下拉 ---');
check(SRC.includes('SCOPE_OPTS_BY_ORG'), '引入 SCOPE_OPTS_BY_ORG 分层真源');
check(!/Object\.entries\(SCOPE_TEXT\)\.map/.test(SRC), '不再用全量 SCOPE_TEXT 渲染任何数据范围下拉（岗位字典 + 角色模板）');
check((SRC.match(/<Select options=\{scopeOptions\}/g) ?? []).length >= 1, '岗位字典下拉接入 scopeOptions（v3 角色模板已移除权限域）');
check(/SCOPE_OPTS_BY_ORG\[effectiveOrg\]/.test(SRC), '按表单当前组织层 effectiveOrg 过滤选项');
check(/<Select options=\{scopeOptions\}/.test(SRC), '下拉接入分层后的 scopeOptions');
check(/formScope && !allowed\.has\(formScope\)/.test(SRC), '存量越界值回显兜底（不丢弃）');
check(/onChange=\{\(\) => form\.setFieldValue\('dataScope', 'self'\)\}/.test(SRC), '新建切组织层重置 dataScope=self');
check(/Form\.useWatch\('dataScope', form\)/.test(SRC), '监听 dataScope 以支持动态回显');
check(/Form\.useWatch\('orgType', form\)/.test(SRC), '监听 orgType 以联动组织层');

console.log('--- 真源一致：下拉 value === 后端白名单 ---');
for (const org of ['PROVIDER', 'AGENT', 'CONSOLE']) {
  const opts = core.SCOPE_OPTS_BY_ORG[org].map((o) => o.value);
  const allow = core.SCOPE_BY_ORG[org];
  check(JSON.stringify(opts) === JSON.stringify(allow), `${org}: 下拉选项与 validDataScope 白名单同源 (${opts.join(',')})`);
}

console.log('--- 分层语义：看不到越界项 ---');
check(!core.SCOPE_BY_ORG.PROVIDER.includes('all') && !core.SCOPE_BY_ORG.PROVIDER.includes('agent'), '服务商: 无 all/agent');
check(!core.SCOPE_BY_ORG.AGENT.includes('all') && !core.SCOPE_BY_ORG.AGENT.includes('provider'), '代理商: 无 all/provider');
check(core.SCOPE_BY_ORG.CONSOLE.includes('all') && core.SCOPE_BY_ORG.CONSOLE.length === 2, '总台: 仅 self/all');

console.log('--- 无回归：员工授权抽屉 ---');
check(!/SCOPE_OPTS_BY_ORG\[org\]/.test(ROLES) && /deriveFromTemplates/.test(ROLES), 'v3: roles.tsx 权限源=承担角色（无分层数据范围下拉）');

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exitCode = 1;
