/**
 * 员工管理管线修复守门（静态源码断言）
 * 固化 4 项：①软删除默认不可见（D-06 保留审计链）②账号状态/错误自然语言化
 *           ③授权滑块联动权限树 ④权限作用域宽度与滑块对齐
 */
import fs from 'node:fs';

const ROOT = process.cwd();
let pass = 0, fail = 0;
const ok = (n, c, d = '') => { if (c) { pass++; console.log('  PASS', n, d); } else { fail++; console.log('  FAIL', n, d); } };
const read = (p) => fs.readFileSync(`${ROOT}/${p}`, 'utf8');

const svc = read('apps/server/src/console/staff.service.ts');
const roles = read('apps/admin/src/pages/roles.tsx');

console.log('\n[1] 后端：软删除默认不可见 + D-06 审计链保留');
ok('list 未传 accountStatus 时默认排除 EXITED', /if\s*\(!opts\?\.accountStatus\)\s*where\.accountStatus\s*=\s*\{\s*not:\s*'EXITED'\s*\}/.test(svc));
ok('显式 accountStatus 覆盖默认值（台账兼容）', /if\s*\(opts\?\.accountStatus\s*&&\s*opts\.accountStatus\s*!==\s*'ALL'\)\s*where\.accountStatus\s*=\s*opts\.accountStatus/.test(svc));
ok('remove 仍为软删除 EXITED（不物理删除）', /accountStatus:\s*'EXITED',\s*exitedAt:\s*new Date\(\)/.test(svc));
ok('remove 写 STAFF_REMOVE 审计', /action:\s*'STAFF_REMOVE'/.test(svc));

console.log('\n[2] 前端：错误自然语言化 + 账号状态映射');
ok('friendlyError 翻译函数存在', /function friendlyError\s*\(/.test(roles));
ok('账号状态枚举报错映射为自然语言', /pages\.msg\.accountStatusInvalid/.test(roles));
ok('授权状态门禁报错映射为自然语言', /pages\.msg\.grantStatusInvalid/.test(roles));
ok('不暴露字段名（catch 走 friendlyError）', /message\.error\(friendlyError\(e, 'pages\.msg\.saveFailed'/.test(roles));
ok('删除错误同样友好化', /message\.error\(friendlyError\(e, 'pages\.msg\.removeFailed'/.test(roles));
ok('编辑态 EXITED 降级为 DISABLED 展示', /record\.accountStatus === 'EXITED' \? 'DISABLED'/.test(roles));

console.log('\n[3] 前端：删除同步 + v3 承担角色多选（权限树已移除）');
ok('删除后 await reload 再提示成功', /method: 'delete' \}\);[\s\S]{0,260}await reload\(\);[\s\S]{0,80}message\.success/.test(roles));
ok('v3 权限树/平铺视图已移除', !/MenuPermTree|PermCheckGroupWrap|flatMode/.test(roles));
ok('承担角色多选保留', /name="templateIds"[\s\S]{0,140}mode="multiple"/.test(roles));

console.log('\n[4] 前端：v3 授权滑块独立右对齐（权限作用域已移除）');
ok('权限作用域下拉已移除', !/name="dataScope"/.test(roles) && !/pages\.team\.permissionScope/.test(roles));
ok('授权滑块独立一行且右对齐', /justifyContent: 'flex-end'[\s\S]{0,180}member\.grant\.switchOff/.test(roles));
ok('授权滑块使用共用行样式', (roles.match(/style=\{SWITCH_ROW_STYLE\}|style=\{\{ \.\.\.SWITCH_ROW_STYLE/g) || []).length >= 1);
ok('尾文案共用 SWITCH_TAIL_STYLE（minWidth:48 单一真源）', /SWITCH_TAIL_STYLE = \{ minWidth: 48 \}/.test(roles) && (roles.match(/\.\.\.SWITCH_TAIL_STYLE/g) || []).length >= 1);

console.log('\n[5] i18n：6 语友好文案齐全');
for (const lang of ['zh-CN', 'en', 'kk-CN', 'ky-CN', 'ug', 'uz-CN']) {
  const d = JSON.parse(read(`apps/admin/src/i18n/locales/${lang}/common.json`));
  const m = d?.pages?.msg ?? {};
  ok(`${lang} 两条文案`, !!m.accountStatusInvalid && !!m.grantStatusInvalid);
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
