/**
 * 守门：员工管理 v3（文案/字段/表单收敛 + 承担角色多选）
 *  R1 文案：新建员工 / 编辑员工 / 员工编号 / 聘用岗位 / 删除确认含姓名
 *  R2 表单：去掉功能权限树、平铺/菜单视图、权限作用域；承担角色 mode="multiple"
 *  R3 角色管理表单去掉「权限域」；后端 templateIds 落库 + 模板 dataScope 兜底
 *  R4 i18n 6 语齐全
 */
import fs from 'node:fs';

const read = (p) => fs.readFileSync(p, 'utf8');
const roles = read('apps/admin/src/pages/roles.tsx');
const gov = read('apps/admin/src/pages/orgGovernance.tsx');
const svc = read('apps/server/src/console/staff.service.ts');
const dto = read('apps/server/src/console/dto/staff.dto.ts');
const schema = read('apps/server/prisma/schema.prisma');
const migration = read('apps/server/prisma/migrations/20261122000000_staff_multi_templates/migration.sql');
const tplSvc = read('apps/server/src/authorization/org-governance.service.ts');
let pass = 0, fail = 0;
const ok = (cond, label) => {
  if (cond) { pass++; console.log(`  ✅ ${label}`); }
  else { fail++; console.log(`  ❌ ${label}`); }
};

console.log('[R1] 文案与列表字段');
ok(/pages\.team\.create', '＋ 新建员工'/.test(roles), '新建按钮=＋ 新建员工');
ok(/pages\.team\.createMember', '新建员工'/.test(roles), '新建抽屉标题=新建员工');
ok(/pages\.team\.editPermTitle', '编辑员工'/.test(roles), '编辑抽屉标题=编辑员工');
ok(!/编辑员工权限设置/.test(roles), '无残留「编辑员工权限设置」');
ok(/pages\.team\.colMemberNo', '员工编号'/.test(roles), '列表列=员工编号');
ok(/pages\.team\.role', '聘用岗位'/.test(roles), '列表列=聘用岗位');
ok(/confirmRemove', \{ name: r\.name, defaultValue: '确认移除该员工\{\{name\}\}吗？' \}/.test(roles), '删除确认含员工姓名插值');
ok(/dataIndex: 'funcPerms'[\s\S]{0,200}v\.map\(\(p: string\) => permLabel\(p\)\)/.test(roles), '数据权限列显示角色管理的权限范围文案');

console.log('[R2] 表单收敛 + 承担角色多选');
ok(!/flatMode/.test(roles), '无平铺/菜单视图滑块状态');
ok(!/MenuPermTree|PermCheckGroupWrap/.test(roles), '员工表单不含功能权限树组件');
ok(!/name="dataScope"/.test(roles), '员工表单无权限作用域下拉');
ok(!/name="funcPerms"/.test(roles), '员工表单无功能权限字段');
ok(/name="templateIds"[\s\S]{0,120}mode="multiple"/.test(roles), '承担角色=多选下拉');
ok(/deriveFromTemplates/.test(roles) && /SCOPE_RANK/.test(roles), '权限由所选角色派生（并集 + 最宽范围）');
ok(!/pages\.team\.permissionScope/.test(roles), '不再引用权限作用域文案');

console.log('[R3] 角色管理去权限域 + 后端多选落库');
ok(!/label="权限域"/.test(gov), '角色表单无「权限域」字段');
ok(!/name="dataScope"[\s\S]{0,80}权限域/.test(gov), '角色表单无 dataScope 权限域控件');
ok(/templateIds\s+String\[\].*@map\("template_ids"\)/.test(schema), 'Prisma OrgStaff.templateIds');
ok(/ADD COLUMN IF NOT EXISTS "template_ids" TEXT\[\]/.test(migration), '迁移加 template_ids 列（PascalCase 表名）');
ok(/ALTER TABLE "OrgStaff"/.test(migration), '迁移表名 PascalCase OrgStaff');
ok(/templateIds\?: string\[\]/.test(dto), '创建/更新 DTO 接受 templateIds');
ok(/resolveStaffRefs\([\s\S]{0,120}dto\.templateIds\)/.test(svc), '创建路径校验多选角色归属');
ok(/data\.templateIds = refs\.templateIds/.test(svc), '更新路径落库 templateIds');
ok(/dto\.dataScope \?\? 'self'/.test(tplSvc), '模板缺省 dataScope 兜底 self');

console.log('[R4] i18n 6 语');
const langs = ['zh-CN', 'en', 'kk-CN', 'ky-CN', 'ug', 'uz-CN'];
for (const l of langs) {
  const j = JSON.parse(read(`apps/admin/src/i18n/locales/${l}/common.json`));
  const t = j?.pages?.team ?? {};
  ok(t.create && t.createMember && t.editPermTitle && t.colMemberNo && t.role && t.confirmRemove && t.needRole,
     `${l}: 7 个文案键齐全`);
  ok(/\{\{name\}\}/.test(t.confirmRemove), `${l}: 删除确认含姓名插值`);
}

console.log(`\nRESULT ${pass}/${pass + fail} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
