/**
 * 角色管理 v2：岗位已移出角色链路。
 * 保留原文件名供历史流水线调用，断言改为「角色模板不再读写岗位字段」。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const GOV = read('apps/admin/src/pages/orgGovernance.tsx');
const BLOCK = GOV.slice(GOV.indexOf('export function RoleTemplatesPage'));
const SVC = read('apps/server/src/authorization/org-governance.service.ts');

let pass = 0, fail = 0;
const check = (cond, msg) => {
  if (cond) { pass += 1; console.log('  PASS', msg); }
  else { fail += 1; console.log('  FAIL', msg); }
};

check(!/name="staffRole"/.test(BLOCK), '角色表单无岗位字段');
check(!/title: '岗位', dataIndex: 'staffRole'/.test(BLOCK), '角色列表无岗位列');
check(!/loadPostNames|postNameOptions/.test(BLOCK), '岗位候选加载逻辑已移除');
check(!/staffRole: v\.staffRole/.test(SVC), '服务端不回写模板岗位');

console.log(`\n==== RESULT pass=${pass} fail=${fail} ====`);
process.exitCode = fail ? 1 : 0;
