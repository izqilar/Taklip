/**
 * 成员菜单契约离线守门（无 DB / 无服务依赖）。
 *
 * 校验 MEMBER_MENU_PERMS（core 单一真源）与 WORKSPACE_PROFILES、资源表、岗位权限池
 * 以及别名/红线规则不漂移。复现：node scripts/_guard_member_menu_contract.mjs
 */
import { readFileSync } from 'node:fs';
import {
  MEMBER_MENU_PERMS,
  memberMenuPerm,
  staffPermPool,
  STAFF_FORBIDDEN_PERMS,
  canonicalPermKey,
  expandPermAliases,
} from '../packages/core/dist/index.js';

const ROOT = new URL('../', import.meta.url);
const profilesSrc = readFileSync(new URL('packages/member-workspace/src/profiles.ts', ROOT), 'utf8');
const resourcesSrc = readFileSync(new URL('apps/admin/src/config/resources.tsx', ROOT), 'utf8');

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass += 1; console.log('  ✅', name); }
  else { fail += 1; console.log('  ❌', name, detail ? `| ${detail}` : ''); }
};

const ORGS = ['CONSOLE', 'AGENT', 'PROVIDER'];
const PREFIX = { CONSOLE: 'admin/', AGENT: 'agent/', PROVIDER: ['sp/', 'provider/'] };
const ALLOW_UNASSIGNABLE = new Set(['team:manage']); // 结构上保留，但不在任何权限池，恒不可见
const RESOURCE_ALIASES = new Set([
  'provider/member', // 兼容资源名，无独立菜单节点
  'admin/member', 'agent/member', 'sp/member', // 成员工作台路由，不进运营端资源表
  'provider/team', // provider/team 为后端资源名，前端菜单用 sp/team
]);

console.log('\n── 成员菜单契约守门 ──');

// R1：三层菜单表存在且资源前缀不跨层
for (const org of ORGS) {
  const table = MEMBER_MENU_PERMS[org];
  ok(`R1 ${org} 菜单表存在`, !!table && Object.keys(table).length > 0);
  const wrong = Object.keys(table ?? {}).filter((r) => {
    const p = PREFIX[org];
    return Array.isArray(p) ? !p.some((x) => r.startsWith(x)) : !r.startsWith(p);
  });
  ok(`R1 ${org} 无跨层资源`, wrong.length === 0, wrong.join(','));
}

// R2：非 null 权限点必须规范化且落在该层权限池（team:manage 除外）
for (const org of ORGS) {
  const pool = staffPermPool(org);
  const forb = STAFF_FORBIDDEN_PERMS[org] ?? [];
  for (const [resource, perm] of Object.entries(MEMBER_MENU_PERMS[org] ?? {})) {
    if (perm === null) continue;
    ok(`R2 ${org}:${resource} 使用规范键`, canonicalPermKey(perm) === perm, perm ?? '');
    ok(`R2 ${org}:${resource} 不在红线`, !forb.includes(perm), perm ?? '');
    ok(
      `R2 ${org}:${resource} 在权限池或授权权哨兵`,
      ALLOW_UNASSIGNABLE.has(perm) || pool.includes(perm),
      `${perm} pool=${pool.length}`,
    );
  }
}

// R3：WORKSPACE_PROFILES 每个带 perm 的模块都从 core 真源取值，且路径一致
const moduleRe = /path:\s*'([^']+)',\s*\n\s*perm:\s*menuPerm\('([^']+)',\s*'([^']+)'\)/g;
const modules = [...profilesSrc.matchAll(moduleRe)].map((m) => ({ path: m[1], org: m[2], resource: m[3] }));
ok('R3 profiles 模块已全部改造', modules.length >= 20, `modules=${modules.length}`);
ok('R3 无遗留硬编码 perm', !/perm:\s*'[^']+'/.test(profilesSrc));
for (const { path, org, resource } of modules) {
  const expected = path; // menuPerm(org, path) 的 path 即资源键（前导 / 由 memberMenuPerm 归一化）
  ok(`R3 ${org}:${path} 资源一致`, expected === resource, `${expected} vs ${resource}`);
  ok(`R3 ${org}:${path} 命中 core 真源`, memberMenuPerm(org, resource) !== undefined, resource);
}

// R4：菜单资源必须在运营端资源表登记（或显式兼容别名）
const resourceNames = new Set(
  [...resourcesSrc.matchAll(/name:\s*'([^']+)'/g)].map((m) => m[1]),
);
for (const org of ORGS) {
  const missing = Object.keys(MEMBER_MENU_PERMS[org] ?? {}).filter(
    (r) => !resourceNames.has(r) && !RESOURCE_ALIASES.has(r),
  );
  ok(`R4 ${org} 菜单资源均已登记`, missing.length === 0, missing.join(','));
}

// R5：alias 双向补齐 + canonical 落库键
for (const [baseline, poolKey] of [
  ['user:read', 'user:view'],
  ['user:update', 'user:edit'],
  ['feedback:read', 'feedback:handle'],
  ['message:read', 'message:send'],
  ['order:read', 'order:view'],
]) {
  ok(`R5 ${baseline} ↔ ${poolKey}`, expandPermAliases([baseline]).includes(poolKey) && canonicalPermKey(baseline) === poolKey);
}

// R6：未登记资源 fail-closed
ok('R6 未登记资源返回 undefined', memberMenuPerm('CONSOLE', 'admin/settings') === undefined);
ok('R6 非法层返回 undefined', memberMenuPerm('MARS', 'admin/users') === undefined);
ok('R6 路径/资源名归一化一致', memberMenuPerm('CONSOLE', '/admin/users') === memberMenuPerm('CONSOLE', 'admin/users'));

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
process.exitCode = fail > 0 ? 1 : 0;
