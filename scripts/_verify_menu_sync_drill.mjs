/**
 * 菜单变更同步演练（方案 §8.6）：验证「新增一个菜单后生成器守门立即报警，
 * 补上映射后恢复通过」，且不改动任何真实源码/文档（全程使用临时副本）。
 *
 * 用法：node scripts/_verify_menu_sync_drill.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REAL_SCRIPT = path.join(ROOT, 'scripts/_ia_menu_perm_map.py');
const REAL_RES = path.join(ROOT, 'apps/admin/src/config/resources.tsx');
const DRILL_SCRIPT = path.join(ROOT, 'scripts/_drill_menu_perm_map.py');
const DRILL_RES = path.join(ROOT, 'apps/admin/src/config/_drill_resources.tsx');

let pass = 0;
let fail = 0;
const check = (cond, msg) => { if (cond) pass += 1; else { fail += 1; console.log('  ❌', msg); } };

try {
  fs.copyFileSync(REAL_SCRIPT, DRILL_SCRIPT);
  fs.copyFileSync(REAL_RES, DRILL_RES);

  let script = fs.readFileSync(DRILL_SCRIPT, 'utf8');
  script = script
    .replace("'apps/admin/src/config/resources.tsx'", "'apps/admin/src/config/_drill_resources.tsx'")
    .replace("'docs/菜单-权限映射清单.md'", "'docs/_drill_menu_map.md'")
    .replace("'apps/admin/src/config/menuPermDeclarations.ts'", "'apps/admin/src/config/_drill_declarations.ts'");
  fs.writeFileSync(DRILL_SCRIPT, script);

  let res = fs.readFileSync(DRILL_RES, 'utf8');
  res = res.replace(
    'export const resources: ResourceProps[] = [',
    "export const resources: ResourceProps[] = [\n  { name: 'admin/__sync_drill__', list: '/admin/__sync_drill__', meta: META('同步演练菜单', 'console', { group: 'system' }) },",
  );
  fs.writeFileSync(DRILL_RES, res);

  const before = spawnSync('python', [DRILL_SCRIPT, '--check'], { encoding: 'utf8' });
  check(before.status !== 0, '新增菜单后守门应失败（非零退出）');
  check((before.stdout + before.stderr).includes('未映射的菜单项'), '守门报告未映射菜单名');
  check((before.stdout + before.stderr).includes('admin/__sync_drill__'), '守门精确定位到演练菜单');

  // 补上映射（仅改临时副本），重跑守门应恢复通过
  let patched = fs.readFileSync(DRILL_SCRIPT, 'utf8');
  patched = patched.replace(
    'MENU_MAP = {',
    "MENU_MAP = {\n    'admin/__sync_drill__': ('system', '演练只读'),",
  );
  fs.writeFileSync(DRILL_SCRIPT, patched);
  const after = spawnSync('python', [DRILL_SCRIPT, '--check'], { encoding: 'utf8' });
  check(after.status === 0, '补齐映射后守门恢复通过');
  check((after.stdout + after.stderr).includes('覆盖校验'), '守门输出覆盖校验结果');

  console.log(`菜单变更同步演练：${pass} 通过 / ${fail} 失败`);
  process.exitCode = fail ? 1 : 0;
} finally {
  for (const f of [DRILL_SCRIPT, DRILL_RES]) {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
}
