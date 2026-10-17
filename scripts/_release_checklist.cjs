/**
 * _release_checklist.cjs — 营销分组上线 checklist（策划文档 §5 决策 5 固化件）
 *
 * 背景：§1.3 实测当时「跨作用域混装 0 条」，但决策 5 明确
 * 「不得据此放松校验 —— owner_type='SELF' + org_id=SP.id 这类不自洽名单
 * 代码路径随时可达」。故把存量一致性核查固化为本脚本，**每次发布前跑一次**：
 *
 *   node scripts/_release_checklist.cjs
 *
 * 检查项（全部只读 SELECT，不写库）：
 *   C1 跨作用域混装分组      —— 同一分组的 GUEST_LIST 成员跨 (owner_type,org_id,client_id) → 必须 0
 *   C2 成员指向失效名单      —— member_id 不存在或已软删 → 必须 0
 *   C3 名单/项目归属自洽     —— SELF 带 org_id / ORG 缺 org_id / CLIENT 缺 org_id 或 client_id → 必须 0
 *   C4 分组绑定完整性        —— projectId 指向的项目须存在、其模板须存在且仍归属该 provider → 必须 0 失效
 *   C5 软删 ORG 名单 tripwire—— 候选池查询都带 deletedAt:null，此类名单是「哪条代码路径漏了过滤」的探针 → 仅告警
 *   C6 空分组 / 无 GUEST_LIST 成员分组 → 仅告警（generate 会 400 EMPTY_GROUP，非数据损坏）
 *   附：§1.3 存量分布快照重跑（分组/成员/名单/项目/记录）
 *
 * 退出码：任一 FAIL 项 > 0 → 1（可接发布闸门）；仅告警 → 0。
 *
 * 查询纪律（策划文档 §7）：全部走 Prisma $queryRaw 模板串，不碰 shell 插值。
 */
const path = require('node:path');
const { createRequire } = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const require2 = createRequire(path.join(ROOT, 'apps/server/prisma/prisma-client/index.js'));
const { PrismaClient } = require2('.');

const prisma = new PrismaClient();
const results = [];
function report(id, name, pass, detail) {
  results.push({ id, name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${id} ${name} | ${detail}`);
}
function warn(name, detail) {
  console.log(`WARN | ${name} | ${detail}`);
}
function info(name, detail) {
  console.log(`INFO | ${name} | ${detail}`);
}

/** 归属自洽条件：SELF 不该带 org_id；ORG 必须有 org_id；CLIENT 必须 org_id+client_id 齐备 */
const SCOPE_CONSISTENT_WHERE = `
  (owner_type = 'SELF' AND org_id IS NOT NULL)
  OR (owner_type = 'ORG' AND org_id IS NULL)
  OR (owner_type = 'CLIENT' AND (org_id IS NULL OR client_id IS NULL))
`;

async function main() {
  // ── C1 跨作用域混装分组（决策 3 硬约束：混装必 422，存量必须为 0）──
  const mixed = await prisma.$queryRawUnsafe(`
    SELECT g.id AS group_id, g.name,
           COUNT(DISTINCT (l.owner_type, l.org_id, l.client_id)) AS scope_count
    FROM "MarketingGroupMember" m
    JOIN "MarketingGroup" g ON g.id = m.group_id
    JOIN "GuestList" l ON l.id = m.member_id
    WHERE m.member_type = 'GUEST_LIST'
    GROUP BY g.id, g.name
    HAVING COUNT(DISTINCT (l.owner_type, l.org_id, l.client_id)) > 1
    ORDER BY g.name
  `);
  report(
    'C1',
    '跨作用域混装分组',
    mixed.length === 0,
    mixed.length === 0
      ? '0 个分组存在跨 (owner_type,org_id,client_id) 混装'
      : `${mixed.length} 个分组混装：${mixed.map((r) => `${r.name}(${r.scope_count} 作用域)`).join('；')}`,
  );

  // ── C2 成员指向失效名单（不存在 / 已软删）──
  const deadMembers = await prisma.$queryRawUnsafe(`
    SELECT m.id AS member_row_id, m.group_id, g.name AS group_name, m.member_id
    FROM "MarketingGroupMember" m
    JOIN "MarketingGroup" g ON g.id = m.group_id
    LEFT JOIN "GuestList" l ON l.id = m.member_id
    WHERE m.member_type = 'GUEST_LIST'
      AND (l.id IS NULL OR l.deleted_at IS NOT NULL)
    ORDER BY g.name, m.member_id
  `);
  report(
    'C2',
    '成员指向失效名单',
    deadMembers.length === 0,
    deadMembers.length === 0
      ? '0 条 GUEST_LIST 成员指向不存在或已软删的名单'
      : `${deadMembers.length} 条失效成员：${deadMembers
          .slice(0, 5)
          .map((r) => `${r.group_name}→${r.member_id}${r.member_id ? '' : ''}`)
          .join('；')}${deadMembers.length > 5 ? ' …' : ''}`,
  );

  // ── C3 名单 / 批量项目归属自洽（§1.3 推论：SELF+org_id 非空这类路径随时可达）──
  const inconsistent = await prisma.$queryRawUnsafe(`
    SELECT 'GuestList' AS tbl, id, owner_type, org_id, client_id, deleted_at
    FROM "GuestList" WHERE ${SCOPE_CONSISTENT_WHERE}
    UNION ALL
    SELECT 'BatchRenderProject', id, owner_type, org_id, client_id, NULL
    FROM "BatchRenderProject" WHERE ${SCOPE_CONSISTENT_WHERE}
    ORDER BY tbl, id
  `);
  report(
    'C3',
    '名单/项目归属自洽',
    inconsistent.length === 0,
    inconsistent.length === 0
      ? '0 条自相矛盾的归属（SELF 带 org_id / ORG 缺 org_id / CLIENT 缺 org_id 或 client_id）'
      : `${inconsistent.length} 条不自洽：${inconsistent
          .slice(0, 5)
          .map((r) => `${r.tbl}:${r.id}(${r.owner_type},org=${r.org_id ?? 'null'},cli=${r.client_id ?? 'null'})`)
          .join('；')}${inconsistent.length > 5 ? ' …' : ''}`,
  );

  // ── C4 分组绑定完整性（决策 7：projectId 1:1 绑定，模板失效/易主必须发现）──
  const bound = await prisma.$queryRawUnsafe(`
    SELECT g.id AS group_id, g.name AS group_name, g.provider_id, g.project_id,
           p.template_id, p.owner_type, p.org_id AS project_org_id,
           t."userId" AS template_owner_id
    FROM "MarketingGroup" g
    LEFT JOIN "BatchRenderProject" p ON p.id = g.project_id
    LEFT JOIN "Project" t ON t.id = p.template_id    WHERE g.project_id IS NOT NULL
    ORDER BY g.name
  `);
  const brokenBindings = bound.filter(
    (r) =>
      !r.template_id || // 项目不存在
      r.template_owner_id !== r.provider_id || // 模板被删 / 转他人（归属预检①）
      (r.project_org_id !== r.provider_id && r.owner_type === 'ORG'), // 绑定项目已换东家
  );
  report(
    'C4',
    '分组绑定完整性',
    brokenBindings.length === 0,
    bound.length === 0
      ? '当前无已绑定分组（project_id 均为 NULL），跳过'
      : brokenBindings.length === 0
        ? `${bound.length} 个已绑定分组全部完好（项目在、模板在且仍归属该 provider）`
        : `${brokenBindings.length} 个绑定失效：${brokenBindings
            .map((r) => `${r.group_name}→project=${r.project_id}`)
            .join('；')}`,
  );

  // ── C5 软删 ORG 名单 tripwire（候选池都带 deletedAt:null，出现即说明有代码路径漏了过滤）──
  const softDeletedOrg = await prisma.$queryRawUnsafe(`
    SELECT COUNT(*)::int AS n FROM "GuestList"
    WHERE deleted_at IS NOT NULL AND owner_type = 'ORG' AND org_id IS NOT NULL
  `);
  const n5 = softDeletedOrg[0]?.n ?? 0;
  if (n5 > 0) {
    warn('C5 软删 ORG 名单', `${n5} 条 —— 候选池查询若漏 deletedAt:null 会被捞出，请确认所有候选查询都带过滤`);
  } else {
    info('C5 软删 ORG 名单', '0 条，tripwire 未触发');
  }

  // ── C6 空分组 / 无可生成成员分组（generate 会 400 EMPTY_GROUP，非损坏，仅告警）──
  const emptyGroups = await prisma.$queryRawUnsafe(`
    SELECT g.id, g.name,
           COUNT(m.id) FILTER (WHERE m.member_type = 'GUEST_LIST') AS gl_count,
           COUNT(m.id) AS total
    FROM "MarketingGroup" g
    LEFT JOIN "MarketingGroupMember" m ON m.group_id = g.id
    GROUP BY g.id, g.name
    HAVING COUNT(m.id) FILTER (WHERE m.member_type = 'GUEST_LIST') = 0
    ORDER BY g.name
  `);
  if (emptyGroups.length > 0) {
    warn(
      'C6 空/无可生成成员分组',
      `${emptyGroups.length} 个：${emptyGroups.map((r) => `${r.name}(共${r.total}成员)`).join('；')}`,
    );
  } else {
    info('C6 空/无可生成成员分组', '0 个');
  }

  // ── 附：§1.3 存量分布快照重跑 ──
  const [groups, membersByType, listsByType, projectsByType, records, phoneRows] = await Promise.all([
    prisma.$queryRawUnsafe(`SELECT COUNT(*)::int AS n, COUNT(project_id)::int AS bound FROM "MarketingGroup"`),
    prisma.$queryRawUnsafe(`SELECT member_type, COUNT(*)::int AS n FROM "MarketingGroupMember" GROUP BY member_type ORDER BY member_type`),
    prisma.$queryRawUnsafe(`
      SELECT owner_type, COUNT(*)::int AS n,
             COUNT(client_id)::int AS with_client,
             COUNT(*) FILTER (WHERE deleted_at IS NOT NULL)::int AS soft_deleted,
             COUNT(DISTINCT org_id)::int AS distinct_org
      FROM "GuestList" GROUP BY owner_type ORDER BY owner_type
    `),
    prisma.$queryRawUnsafe(`
      SELECT owner_type, COUNT(*)::int AS n,
             COUNT(*) FILTER (WHERE state <> 'DRAFT')::int AS locked_or_paid
      FROM "BatchRenderProject" GROUP BY owner_type ORDER BY owner_type
    `),
    prisma.$queryRawUnsafe(`SELECT COUNT(*)::int AS n FROM "GuestRecord" WHERE deleted_at IS NULL`),
    prisma.$queryRawUnsafe(`SELECT COUNT(*) FILTER (WHERE data->>'phone' IS NOT NULL AND data->>'phone' <> '')::int AS n FROM "GuestRecord" WHERE deleted_at IS NULL`),
  ]);
  console.log('\n── §1.3 存量分布快照 ──');
  console.log(
    `分组 ${groups[0].n} 个（已绑定 project_id ${groups[0].bound} 个）｜成员 ${membersByType
      .map((r) => `${r.member_type}:${r.n}`)
      .join(' ')}`,
  );
  console.log(
    `名单 ${listsByType.map((r) => `${r.owner_type}:${r.n}(带client ${r.with_client}/软删 ${r.soft_deleted}/org数 ${r.distinct_org})`).join(' ')}`,
  );
  console.log(
    `批量项目 ${projectsByType.map((r) => `${r.owner_type}:${r.n}(非DRAFT ${r.locked_or_paid})`).join(' ')}｜存活记录 ${records[0].n}（phone 非空 ${phoneRows[0].n}）`,
  );

  const failed = results.filter((r) => !r.pass);
  console.log(`\n═══ 结论：${results.length - failed.length}/${results.length} 项 PASS ═══`);
  if (failed.length > 0) {
    console.log('存在 FAIL 项 —— 发布前必须处理（详见上方 FAIL 行）');
    process.exitCode = 1;
  }
}

main()
  .catch((e) => {
    console.error('checklist 执行失败：', e);
    process.exitCode = 2;
  })
  .finally(() => prisma.$disconnect());
