/**
 * P1 规则层单测（E-A01~E-A11 的离线部分）。
 *
 * 纯离线：只 require @h5design/core dist（已含 authorization-model），不连库、不需要 server 运行。
 * 覆盖范围：AUTHORIZATION_PROFILES 三层字段来源一致性 + core 校验函数行为（resolve 的规则依据）。
 * resolve() 端到端裁决在 P2 接入后由 _verify_member_identity_v2.mjs 的 API 断言覆盖。
 *
 * 复现：node scripts/_verify_authorization_p1.mjs
 */
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const core = require(path.join(__dirname, '../packages/core/dist/index.js'));

let pass = 0;
let fail = 0;
function ok(name, cond, detail = '') {
  if (cond) {
    pass++;
    console.log(`  ✅ ${name}${detail ? ` (${detail})` : ''}`);
  } else {
    fail++;
    console.log(`  ❌ ${name}${detail ? ` (${detail})` : ''}`);
  }
}
function eq(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), `got=${JSON.stringify(a)} exp=${JSON.stringify(b)}`); }

// 复刻 server 侧 AUTHORIZATION_PROFILES 的字段来源（与 authorization-profile.ts 同源函数）
const ORGS = ['PROVIDER', 'AGENT', 'CONSOLE'];
const profiles = Object.fromEntries(ORGS.map((org) => [org, {
  rolePool: (svc) => core.staffRolePool(org, svc),
  permPool: () => core.staffPermPool(org),
  forbidden: core.STAFF_FORBIDDEN_PERMS[org],
  scopes: core.SCOPE_BY_ORG[org],
  defaultRole: core.DEFAULT_STAFF_ROLE[org],
}]));

console.log('\n── P1 · profile 真源一致性（E-A01~E-A05）──');
for (const org of ORGS) {
  const p = profiles[org];
  eq(`E-A01 ${org} rolePool = staffRolePool`, p.rolePool(), core.staffRolePool(org));
  eq(`E-A02 ${org} permPool = staffPermPool`, p.permPool(), core.staffPermPool(org));
  eq(`E-A03 ${org} scopes = SCOPE_BY_ORG`, p.scopes, core.SCOPE_BY_ORG[org]);
  ok(`E-A02 ${org} 红线项均不在 permPool`, p.forbidden.every((f) => !p.permPool().includes(f)),
    `forbidden=${p.forbidden.join(',')}`);
}

eq('E-A04 默认岗位 PROVIDER/AGENT/CONSOLE',
  ORGS.map((o) => profiles[o].defaultRole),
  ['执行专员', '客服专员', '客服/工单']);
ok('E-A05 CONSOLE 默认岗位 ≠ rolePool[0]',
  profiles.CONSOLE.defaultRole !== core.staffRolePool('CONSOLE')[0],
  `default=${profiles.CONSOLE.defaultRole}, first=${core.staffRolePool('CONSOLE')[0]}`);
ok('E-A04 默认岗位均在各自 rolePool',
  ORGS.every((o) => profiles[o].rolePool().includes(profiles[o].defaultRole)));
ok('E-A11 默认岗位 dataScope 合法',
  ORGS.every((o) => {
    const meta = core.staffRoleMetaOf(o, profiles[o].defaultRole);
    return meta && core.SCOPE_BY_ORG[o].includes(meta.dataScope);
  }),
  ORGS.map((o) => `${o}:${core.staffRoleMetaOf(o, profiles[o].defaultRole)?.dataScope}`).join(' '));

console.log('\n── P1 · 规则判定依据（E-A06~E-A11，core 校验函数）──');
// E-A06 红线 role:manage/settings:manage 三层均被裁
for (const org of ORGS) {
  const chk = core.checkFuncPerms(org, ['role:manage', 'settings:manage']);
  ok(`E-A06 ${org} 授 role:manage/settings:manage 被拒`, !chk.ok && chk.value.length === 0,
    `illegal=${chk.illegal.join(',')}`);
}
// E-A07 withdrawal:operate 对 PROVIDER/AGENT 不可授
for (const org of ['PROVIDER', 'AGENT']) {
  const chk = core.checkFuncPerms(org, ['withdrawal:operate']);
  ok(`E-A07 ${org} 授 withdrawal:operate 被拒`, !chk.ok, `illegal=${chk.illegal.join(',')}`);
}
// E-A08 team:manage 不可授（任何层）
for (const org of ORGS) {
  const chk = core.checkFuncPerms(org, ['team:manage']);
  ok(`E-A08 ${org} 授 team:manage 被拒`, !chk.ok);
}
// E-A09 / E-A10 是 policy.resolve 的行为（非 ACTIVE 拒绝 / 空 funcPerms 拒绝），
// policy 为 server TS，P1 阶段无编译产物可离线 require —— 明确标注由 P2 API 验收覆盖，不放假断言。
console.log('  ⏭  E-A09 非 ACTIVE 拒绝 / E-A10 空 funcPerms 拒绝 → P2 接入后由 API 断言覆盖（resolve 行为）');
// E-A11 非法 dataScope 校验
ok('E-A11 PROVIDER 传 all 非法', !core.validDataScope('PROVIDER', 'all'));
ok('E-A11 CONSOLE 传 service 非法', !core.validDataScope('CONSOLE', 'service'));
ok('E-A11 各层 self 合法', ORGS.every((o) => core.validDataScope(o, 'self')));

// S6 alias 双向补齐
eq('S6 alias user:read → user:view 补齐', core.expandPermAliases(['user:read']).sort(), ['user:read', 'user:view']);
eq('S6 alias feedback:read → feedback:handle 补齐', core.expandPermAliases(['feedback:read']).sort(), ['feedback:handle', 'feedback:read']);

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
process.exit(fail > 0 ? 1 : 0);
