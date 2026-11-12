#!/usr/bin/env node
/**
 * 镜像单标题多语言回填（Phase 6 存量安全网）
 * ─────────────────────────────────────────────────────────────
 * 背景：`FlowTicket.titleKey` / `titleParams` 是本次新增列。上线前建的镜像单（提现 / 角色升级 /
 * 团队加入 / 招商）只有中文 `title`，前端会回退显示中文——六语种环境下看起来像缺陷。
 *
 * 策略（与四个镜像服务内的 `titleBackfillPatch` 同一裁决，幂等）：
 *   · 只处理 `title_key IS NULL` 的镜像单，**绝不覆盖**已有键（不同代码版本互不打架）；
 *   · 参数一律取领域对象当前值（业务数据原值），中文 `title` 保持不动（搜索 / 通知仍读它）；
 *   · 不碰任何资金字段、不写 transition、不改 status——本脚本只补两列展示元数据。
 *
 * 覆盖范围（仅 mirrorOnly 四种 kind；TEMPLATE_APPROVAL / CONTRACT_SIGNING / AGREEMENT_SUPPLEMENT /
 * QUALIFICATION_UPLOAD 的标题是用户自填业务名，**不该**被翻译，故此脚本显式跳过）。
 *
 * 用法：
 *   node scripts/_flow_title_backfill.mjs --dry   # 只报告，不写库
 *   node scripts/_flow_title_backfill.mjs         # 实际回填
 *
 * ⚠️ 写库前确认已停 server（避免 query_engine 争用）。
 */
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('../apps/server/prisma/prisma-client');

const DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
process.env.DATABASE_URL = DATABASE_URL;

const DRY = process.argv.includes('--dry');
const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });

const yuan = (cents) => (Number(cents) / 100).toFixed(2);

/** 各 kind 的「领域对象 → (titleKey, titleParams)」解析器；返回 null 表示领域对象缺失 */
const RESOLVERS = {
  WITHDRAWAL_REVIEW: async (t) => {
    const w = await prisma.withdrawal.findUnique({
      where: { id: t.bizId },
      select: { amount: true, ownerType: true },
    });
    if (!w) return null;
    return {
      titleKey:
        w.ownerType === 'AGENT'
          ? 'flow.mirror.title.withdrawalAgent'
          : 'flow.mirror.title.withdrawalProvider',
      titleParams: { amount: yuan(w.amount) },
    };
  },
  ROLE_UPGRADE: async (t) => {
    const a = await prisma.qualificationApplication.findUnique({
      where: { id: t.bizId },
      select: { id: true, code: true },
    });
    if (!a) return null;
    return { titleKey: 'flow.mirror.title.roleUpgrade', titleParams: { code: a.code || a.id } };
  },
  TEAM_JOIN: async (t) => {
    const a = await prisma.teamJoinApplication.findUnique({
      where: { id: t.bizId },
      select: { id: true },
    });
    if (!a) return null;
    return { titleKey: 'flow.mirror.title.teamJoin', titleParams: { code: a.id } };
  },
  BUSINESS_DEVELOPMENT: async (t) => {
    const l = await prisma.recruitLead.findUnique({
      where: { id: t.bizId },
      select: { id: true, name: true, phone: true },
    });
    if (!l) return null;
    const who = [l.name, l.phone].filter(Boolean).join(' ').trim() || l.id;
    return { titleKey: 'flow.mirror.title.recruit', titleParams: { who } };
  },
};

/** 与 flow-core 的 sanitizeTitleParams 同语义：丢弃空值，其余转字符串 */
function sanitize(params) {
  const out = {};
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v === null || v === undefined || v === '') continue;
    out[k] = String(v);
  }
  return Object.keys(out).length ? out : null;
}

async function main() {
  const kinds = Object.keys(RESOLVERS);
  console.log(`镜像单标题回填开始 ${DRY ? '(DRY)' : '(WRITE)'}`);

  let scanned = 0;
  let filled = 0;
  let orphan = 0;
  const byKind = {};

  for (const kind of kinds) {
    const tickets = await prisma.flowTicket.findMany({
      where: { kind, titleKey: null, bizId: { not: null } },
      select: { id: true, kind: true, bizId: true, title: true },
    });
    byKind[kind] = { scanned: tickets.length, filled: 0, orphan: 0 };
    for (const t of tickets) {
      scanned += 1;
      const resolved = await RESOLVERS[kind](t);
      if (!resolved) {
        orphan += 1;
        byKind[kind].orphan += 1;
        console.warn(`  [SKIP] ${kind} ticket=${t.id} 领域对象 ${t.bizId} 不存在`);
        continue;
      }
      const titleParams = sanitize(resolved.titleParams);
      if (!DRY) {
        await prisma.flowTicket.update({
          where: { id: t.id },
          data: {
            titleKey: resolved.titleKey,
            ...(titleParams ? { titleParams } : {}),
          },
        });
      }
      filled += 1;
      byKind[kind].filled += 1;
    }
    console.log(
      `  [${kind}] scanned=${byKind[kind].scanned} filled=${byKind[kind].filled} orphan=${byKind[kind].orphan}`,
    );
  }

  // 复核：镜像 kind 中仍缺 titleKey 的残留数（应为 0；orphan 除外）
  if (!DRY) {
    const left = await prisma.flowTicket.count({
      where: { kind: { in: kinds }, titleKey: null },
    });
    console.log(`\n剩余未回填（含 orphan）：${left}`);
  }

  console.log(`\n镜像单标题回填完成 scanned=${scanned} filled=${filled} orphan=${orphan}`);
}

main()
  .catch((e) => {
    console.error('回填失败：', e?.message ?? e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
