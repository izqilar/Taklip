/**
 * 守门：员工管理 v2 四项修复
 *  R1 MT-1007：update() 授权字段纯回显未变时跳过裁决；真变化时用目标状态裁决
 *  R2 表单标题「员工权限设置」（含 6 语）
 *  R3 承担角色数据源不带 orgId（与角色管理同源）
 *  R4 列表列「员工状态」新 key pages.team.colStaffStatus（含 6 语）
 */
import fs from 'node:fs';

const read = (p) => fs.readFileSync(p, 'utf8');
const roles = read('apps/admin/src/pages/roles.tsx');
const staffSvc = read('apps/server/src/console/staff.service.ts');
let pass = 0, fail = 0;
const ok = (cond, label) => {
  if (cond) { pass++; console.log(`  ✅ ${label}`); }
  else { fail++; console.log(`  ❌ ${label}`); }
};

console.log('[R1] MT-1007 授权字段回显/目标状态');
ok(/grantUnchanged/.test(staffSvc) && /sameList/.test(staffSvc), 'update() 有 grantUnchanged 实质变化判定');
ok(/if \(grantFieldsTouched && !grantUnchanged\)/.test(staffSvc), '仅授权字段变化时触发 policy 裁决');
ok(/accountStatus: \(data\.accountStatus as string \| undefined\) \?\? cur\.accountStatus/.test(staffSvc), 'mergedCurrent 用目标状态覆盖快照');
ok(/grantUnchanged（纯回显）时不写授权字段/.test(staffSvc), '纯回显时保留库中原授权值');

console.log('[R2] 表单标题文案');
ok(/viewPermTitle', '查看员工权限设置'/.test(roles), '查看态标题=查看员工权限设置');
ok(/editPermTitle', '编辑员工'/.test(roles), '编辑态标题=编辑员工');
ok(!/成员权限设置/.test(roles), 'roles.tsx 无残留「成员权限设置」');

console.log('[R3] 承担角色数据源同源');
ok(/const tplQs = new URLSearchParams\(\{ orgType: org \}\)/.test(roles), '承担角色按 orgType 单独构造查询（不带 orgId）');
ok(/org-governance\/templates\?\$\{tplQs\.toString\(\)\}/.test(roles), '承担角色用 tplQs 加载（不带 orgId）');

console.log('[R4] 列表列员工状态');
ok(/colStaffStatus', '员工状态'/.test(roles), '列表状态列用 colStaffStatus=员工状态');
ok(!/pages\.col\.status', '账号状态'/.test(roles), '不再用全局 pages.col.status');

console.log('[I18N] 6 语齐全');
const langs = ['zh-CN', 'en', 'kk-CN', 'ky-CN', 'ug', 'uz-CN'];
for (const l of langs) {
  const j = JSON.parse(read(`apps/admin/src/i18n/locales/${l}/common.json`));
  const t = j?.pages?.team ?? {};
  ok(t.viewPermTitle && t.editPermTitle && t.colStaffStatus, `${l}: view/edit/colStaffStatus 三键存在`);
}

console.log(`\nRESULT ${pass}/${pass + fail} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
