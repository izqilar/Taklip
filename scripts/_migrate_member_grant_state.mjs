/**
 * 入团用户身份改造 v2.1.0 · M-19 / D-08 存量成员归一（授权态为逻辑推导，不新增物理列）。
 *
 * 做的事（幂等，默认 dry-run）：
 *  1) 岗位归一：ACTIVE 成员的 `staffRole` 不在该层标准池 / 标准字典内时，按最近标准岗位映射
 *     （PROVIDER 按 serviceType 岗位池 → 兜底「执行专员」；AGENT → 「客服专员」；CONSOLE → 「客服/工单」），
 *     原值追加到 `personality` 保留可追溯（D-08「原值留 personality」）。
 *  2) 数据范围归一：`dataScope` 不在层白名单 → 回落 `self`。
 *  3) 授权态盘点：`funcPerms` 为空的 ACTIVE 成员 = UNSET（迁移后落等待授权页，
 *     上线前须通知对应组织高管补授权，文档 §8.3）。
 *  4) 输出待授权名单（按组织分组），供运营侧补授权。
 *
 * 用法：
 *   node scripts/_migrate_member_grant_state.mjs            # 只盘点（dry-run）
 *   node scripts/_migrate_member_grant_state.mjs --apply    # 落地岗位 / 范围归一
 *
 * ⚠️ 不写 grantState 物理列（D-03）；不删除任何成员记录（EXITED / DISABLED 一律不动）。
 */
import { PrismaClient } from '../apps/server/prisma/prisma-client/index.js';
import {
  staffRolePool,
  staffRoleMetaOf,
  validDataScope,
} from '../packages/core/dist/index.js';

process.env.DATABASE_URL ||= 'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const prisma = new PrismaClient();
const APPLY = process.argv.includes('--apply');

const FALLBACK_ROLE = { PROVIDER: '执行专员', AGENT: '客服专员', CONSOLE: '客服/工单' };

function isInPool(orgType, staffRole, serviceType) {
  const role = (staffRole ?? '').toString().trim();
  if (!role) return false;
  if (staffRolePool(orgType, serviceType ?? null).includes(role)) return true;
  return !!staffRoleMetaOf(orgType, role);
}

/** 最近标准岗位：先同名，再同池首项，最后层兜底 */
function nearestRole(orgType, staffRole, serviceType) {
  const pool = staffRolePool(orgType, serviceType ?? null);
  const role = (staffRole ?? '').toString().trim();
  if (pool.includes(role)) return role;
  // 包含关系（如「设计助理（外包）」→「设计助理」）
  const byPrefix = pool.find((r) => role.startsWith(r) || r.startsWith(role));
  if (byPrefix) return byPrefix;
  if (orgType === 'PROVIDER') {
    const hit = pool.find((r) => staffRoleMetaOf('PROVIDER', r));
    if (hit) return hit;
    return FALLBACK_ROLE.PROVIDER;
  }
  return FALLBACK_ROLE[orgType] ?? pool[0] ?? role;
}

const rows = await prisma.orgStaff.findMany({
  where: { accountStatus: 'ACTIVE' },
  select: {
    id: true,
    orgType: true,
    orgId: true,
    userId: true,
    name: true,
    staffRole: true,
    serviceType: true,
    funcPerms: true,
    dataScope: true,
    personality: true,
    accountStatus: true,
    memberNo: true,
  },
  orderBy: [{ orgType: 'asc' }, { orgId: 'asc' }],
});

let roleFixes = 0;
let scopeFixes = 0;
const unset = [];

for (const r of rows) {
  const orgType = r.orgType;
  if (!['PROVIDER', 'AGENT', 'CONSOLE'].includes(orgType)) continue;

  const data = {};
  if (!isInPool(orgType, r.staffRole, r.serviceType)) {
    const target = nearestRole(orgType, r.staffRole, r.serviceType);
    data.staffRole = target;
    data.personality = [r.personality, `[原岗位] ${r.staffRole || '(空)'}`]
      .filter(Boolean)
      .join(' | ');
    roleFixes += 1;
    console.log(
      `  ~ ${r.memberNo} ${orgType}/${r.orgId.slice(0, 8)} 「${r.staffRole}」→「${target}」`,
    );
  }
  if (!validDataScope(orgType, r.dataScope)) {
    data.dataScope = 'self';
    scopeFixes += 1;
    console.log(`  ~ ${r.memberNo} dataScope「${r.dataScope}」→「self」`);
  }
  if (Object.keys(data).length && APPLY) {
    await prisma.orgStaff.update({ where: { id: r.id }, data });
  }
  if (!(r.funcPerms ?? []).length) {
    unset.push(r);
  }
}

console.log('');
console.log(`模式：${APPLY ? 'APPLY（已落库）' : 'DRY-RUN（只盘点）'}`);
console.log(`ACTIVE 成员总数：${rows.length}`);
console.log(`岗位待归一：${roleFixes}　数据范围待归一：${scopeFixes}`);
console.log(`授权态 UNSET（funcPerms 为空，落等待授权页）：${unset.length}`);

if (unset.length) {
  const byOrg = new Map();
  for (const u of unset) {
    const key = `${u.orgType} / ${u.orgId}`;
    if (!byOrg.has(key)) byOrg.set(key, []);
    byOrg.get(key).push(`${u.name}(${u.memberNo}/${u.userId ?? '未绑定'})`);
  }
  console.log('\n待补授权名单（上线前须通知对应组织高管）：');
  for (const [org, list] of byOrg) {
    console.log(`- ${org}：${list.join('、')}`);
  }
}

await prisma.$disconnect();
