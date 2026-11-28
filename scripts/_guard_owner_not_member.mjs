/**
 * 守门：平台拥有者角色（ADMIN/AGENT/SERVICE_PROVIDER）不得被前端降格为「团队成员」。
 * 背景：E2E fixture 曾给超管(dev_admin_001)误写 OrgStaff，导致 activeContext 有值，
 *       layerContext 的 isMember 只看 activeContext→把超管判成成员，系统级菜单被过滤。
 * 修复真源：apps/admin/src/providers/layerContext.tsx 的 isOwnerRole()/asMember()。
 */
import fs from 'node:fs';

const P = 'apps/admin/src/providers/layerContext.tsx';
const src = fs.readFileSync(P, 'utf8');
let pass = 0, fail = 0;
const ok = (cond, label) => {
  if (cond) { pass++; console.log(`  ✅ ${label}`); }
  else { fail++; console.log(`  ❌ ${label}`); }
};

console.log('[1] 拥有者角色判定真源存在');
ok(/function isOwnerRole\(/.test(src), 'isOwnerRole() 已定义');
ok(/role === 'ADMIN' \|\| role === 'AGENT' \|\| role === 'SERVICE_PROVIDER'/.test(src), '三角色齐全 ADMIN/AGENT/SERVICE_PROVIDER');

console.log('[2] asMember 排除拥有者');
ok(/function asMember\(/.test(src), 'asMember() 已定义');
ok(/return !isOwnerRole\(role\) && !!activeContext && activeContext\.accountStatus === 'ACTIVE'/.test(src), 'asMember 先排除 owner 再判 activeContext');

console.log('[3] 两处 isMember 判定均改用 asMember（无遗留裸判）');
ok(/const isMember = asMember\(role, activeContext\);/.test(src), 'LayerProvider 主判定用 asMember');
ok(/const member = asMember\(role, activeContext\);/.test(src), 'restoreView 判定用 asMember');
// asMember 函数体本身含该表达式（正确实现），需排除带 `!isOwnerRole(role) &&` 前缀的那一行
const naked = src
  .split('\n')
  .filter((l) => /!!activeContext && activeContext\.accountStatus === 'ACTIVE'/.test(l))
  .filter((l) => !/!isOwnerRole\(role\) &&/.test(l)).length;
ok(naked === 0, `无裸 activeContext 判定残留（残留=${naked}）`);

console.log(`\nRESULT ${pass}/${pass + fail} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
