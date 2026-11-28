/**
 * 权限配置树形化守门（方案 P0/P1/P3）：
 *  - 编译 MenuPermTree 的纯逻辑层到临时目录并直接执行断言（联动 / 红线 / 去重 / 存量兼容）；
 *  - 校验生成声明映射与 core staffPermPool/STAFF_FORBIDDEN_PERMS 的键空间一致性。
 *
 * 用法：node scripts/_guard_menu_perm_tree.mjs
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'apps/admin/temp/_menu_perm_tree_check');
const require = createRequire(import.meta.url);

let pass = 0;
let fail = 0;
const check = (cond, msg) => { if (cond) pass += 1; else { fail += 1; console.log('  ❌', msg); } };
const flatten = (nodes) => nodes.flatMap((n) => [n, ...(n.children ? flatten(n.children) : [])]);

// 🔴 逐文件清理：避免 rmSync(recursive) 触发沙箱批量删除守门（>50 文件）。
const GENERATED_FILES = [
  'package.json',
  'components/perm/menuPermTreeLogic.js',
  'config/menuPermDeclarations.js',
  'config/staffRoles.js',
  'config/permGroups.js',
];
const cleanup = () => {
  for (const f of GENERATED_FILES) {
    const p = path.join(OUT, f);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
  for (const d of ['components/perm', 'config', 'components', '']) {
    const p = path.join(OUT, d);
    if (fs.existsSync(p)) fs.rmdirSync(p);
  }
};
cleanup();
fs.mkdirSync(OUT, { recursive: true });
// admin/package.json 含 "type": "module"；临时目录声明 CJS 才能 require tsc 产物
fs.writeFileSync(path.join(OUT, 'package.json'), '{"type":"commonjs"}\n');
try {
  execFileSync(process.execPath, [
    path.join(ROOT, 'node_modules/typescript/bin/tsc'),
    path.join(ROOT, 'apps/admin/src/components/perm/menuPermTreeLogic.ts'),
    path.join(ROOT, 'apps/admin/src/config/menuPermDeclarations.ts'),
    path.join(ROOT, 'apps/admin/src/config/staffRoles.ts'),
    path.join(ROOT, 'apps/admin/src/config/permGroups.ts'),
    '--outDir', OUT,
    '--rootDir', path.join(ROOT, 'apps/admin/src'),
    '--module', 'commonjs', '--target', 'es2020',
    '--esModuleInterop', '--skipLibCheck', '--moduleResolution', 'node',
  ], { stdio: 'inherit' });

  const logic = require(path.join(OUT, 'components/perm/menuPermTreeLogic.js'));
  const decl = require(path.join(OUT, 'config/menuPermDeclarations.js'));
  const permGroups = require(path.join(OUT, 'config/permGroups.js'));
  const core = require(path.join(ROOT, 'packages/core/dist/index.js'));
  const universe = new Set(permGroups.PERM_DOMAINS.flatMap((d) => d.points.map((p) => p.key)));

  console.log('--- 声明映射 / core 键空间一致性 ---');
  for (const org of ['CONSOLE', 'AGENT', 'PROVIDER']) {
    const pool = new Set(core.staffPermPool(org));
    const forbidden = new Set(core.STAFF_FORBIDDEN_PERMS[org]);
    const d = decl.menuPermDeclarationOf(org);
    const inTree = d.groups.flatMap((g) => g.menus.flatMap((m) => m.perms)).concat(d.virtualGroup);
    const uniq = new Set(inTree);

    check(!!d && d.orgType === org, `${org} 声明存在`);
    check(inTree.every((k) => universe.has(k)), `${org} 权限键 ⊆ PERM_DOMAINS 原子全集`);
    check(inTree.every((k) => pool.has(k) || forbidden.has(k)), `${org} 树中权限键未越出 raw 池`);
    check([...pool].every((k) => uniq.has(k)), `${org} core 池 100% 可选（含虚拟分组兜底）`);
    check([...forbidden].every((k) => !pool.has(k)), `${org} 红线项已从可分配池裁掉`);
    check(new Set(inTree).size > 0, `${org} 声明非空`);
  }
  check(decl.MENU_PERM_DECLARATIONS.length === 3, '仅三视角声明（D5：不含 web）');
  check(decl.MENU_PERM_TREE_META.menuCount > 0, '生成统计非空');

  console.log('--- 树构建 / 红线 / 存量兼容 ---');
  for (const org of ['CONSOLE', 'AGENT', 'PROVIDER']) {
    const model = logic.buildPermTree(org, ['legacy:fake:perm']);
    const permLeaves = flatten(model.nodes).filter((n) => n.kind === 'perm');
    const leafPerms = permLeaves.map((n) => n.permKey);
    const forbiddenLeaves = permLeaves.filter((n) => n.forbidden).map((n) => n.permKey);
    // legacy 叶子只是存量回显，不属于可分配池，不纳入「非红线叶子全部可选」断言
    const nonForbidden = permLeaves
      .filter((n) => !n.forbidden && !model.legacy.includes(n.permKey))
      .map((n) => n.permKey);

    check(model.nodes.length > 0, `${org} 构建出分组节点`);
    // 🔴 antd Tree 启用虚拟滚动（height）时 key 必须全局唯一：重复会让滚动整屏复用错乱、
    //    且勾选只移除一个同名键导致"点不掉"。声明允许多对多，构建层必须按视角收敛到唯一挂载。
    const allNodeKeys = flatten(model.nodes).map((n) => n.key);
    check(new Set(allNodeKeys).size === allNodeKeys.length, `${org} 树节点 key 全局唯一（虚拟滚动不复用错位）`);
    const permLeafKeys = permLeaves.map((n) => n.key);
    check(new Set(permLeafKeys).size === permLeafKeys.length, `${org} 权限叶子 key 唯一（勾选可正常取消）`);
    check(model.selectable.every((k) => permLeafKeys.filter((pk) => pk === k).length === 1), `${org} 每个可选权限恰好一个叶子`);
    check(model.legacy.includes('legacy:fake:perm'), `${org} 存量未知键进入 legacy`);
    check(model.nodes.some((n) => n.kind === 'legacy'), `${org} 存量分组存在`);
    check(nonForbidden.every((k) => model.selectable.includes(k)), `${org} 非红线叶子全部可选`);
    check(new Set(model.selectable).size === model.selectable.length, `${org} 可选键按 key 去重`);
    check(forbiddenLeaves.every((k) => core.STAFF_FORBIDDEN_PERMS[org].includes(k)), `${org} 标灰节点均为红线项`);
    check(model.selectable.every((k) => core.staffPermPool(org).includes(k)), `${org} 无新权限键空间`);
    check(leafPerms.length > 0, `${org} 存在叶子节点`);
  }

  console.log('--- 跨菜单多对多去重（滚动错位根因回归） ---');
  for (const org of ['CONSOLE', 'AGENT', 'PROVIDER']) {
    const m = logic.buildPermTree(org, []);
    const dupTargets = ['feedback:handle', 'order:view', 'role:manage', 'data:export'];
    for (const key of dupTargets) {
      const n = flatten(m.nodes).filter((x) => x.kind === 'perm' && x.permKey === key).length;
      if (n) check(n === 1, `${org} 多对多权限 ${key} 仅挂载一次（原滚动错位根因）`);
    }
  }

  console.log('--- 父子联动 / 全选 / 清空 / 搜索 ---');
  const org = 'CONSOLE';
  const model = logic.buildPermTree(org, []);
  const first = model.selectable.slice(0, 3);
  const dup = logic.normalizeChecked(['g:org', 'm:admin/users', ...first, ...first, 'never:seen'], org, []);
  check(dup.length === first.length, 'onCheck 丢弃分组/菜单伪 key、去重、拒绝未知键');
  check(dup.every((k) => typeof k === 'string'), '产出仍是 string[]（funcPerms 结构不变）');
  const withLegacy = logic.normalizeChecked(['legacy:fake:perm', 'order:view'], org, ['legacy:fake:perm']);
  check(withLegacy.includes('legacy:fake:perm') && withLegacy.includes('order:view'), '存量未知键保留以便清理');
  const allOn = logic.toggleAll(org, [], true);
  check(model.selectable.every((k) => allOn.includes(k)), '全选覆盖所有可选叶子');
  check(core.STAFF_FORBIDDEN_PERMS[org].every((k) => !allOn.includes(k)), '全选不误选红线项');
  const allOff = logic.toggleAll(org, ['legacy:fake:perm', ...model.selectable], false);
  check(allOff.length === 1 && allOff[0] === 'legacy:fake:perm', '全不选保留存量项与红线项');
  check(logic.filterPermTree(model.nodes, 'zzz-not-exist').length === 0, '搜索无匹配返回空');
  check(logic.filterPermTree(model.nodes, 'user').length > 0, '搜索命中保留父节点');
  check(logic.filterPermTree(model.nodes, '').length === model.nodes.length, '空查询返回原树');

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exitCode = fail ? 1 : 0;
} finally {
  cleanup();
}
