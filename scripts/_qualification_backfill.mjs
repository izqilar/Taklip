/**
 * 入驻 / 升级管线历史数据回填（一次性）。
 *
 * 目标：让迁移前已存在的 QualificationApplication 具备与新建单据一致的可观测能力：
 *  ① `code`        申请单号 QA-YYMMDD-XXXX（撞号时追加随机位保唯一）
 *  ② `settleStatus` APPROVED → DONE；其余 → NONE
 *  ③ `stageEnteredAt` 空时回落：优先 finalReviewedAt / firstReviewedAt，否则 createdAt
 *  ④ `QualificationTransition` 按现有扁平审核字段合成流转记录（可重复执行，靠幂等键去重）
 *
 * 幂等：每次执行前按 `idempotencyKey` 检查，已存在则跳过；可安全重跑。
 * 用法：node scripts/_qualification_backfill.mjs [--dry-run]
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientEntry = path.resolve(__dirname, '../apps/server/prisma/prisma-client/index.js');
const { PrismaClient } = require(clientEntry);

const DRY = process.argv.includes('--dry-run');
const prisma = new PrismaClient();

const pad = (n) => String(n).padStart(2, '0');
const buildCode = (id, at) => {
  const d = at ? new Date(at) : new Date();
  const yy = String(d.getFullYear()).slice(-2);
  return `QA-${yy}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${(id || '').slice(-4).toUpperCase().padEnd(4, '0')}`;
};

async function ensureUniqueCode(id, at) {
  let code = buildCode(id, at);
  for (let i = 0; i < 5; i += 1) {
    const hit = await prisma.qualificationApplication.findFirst({ where: { code }, select: { id: true } });
    if (!hit || hit.id === id) return code;
    code = `${buildCode(id, at).slice(0, -1)}${Math.floor(Math.random() * 36).toString(36).toUpperCase()}`;
  }
  return null;
}

async function main() {
  const stats = { scanned: 0, codeUpdated: 0, settleUpdated: 0, stageTimeUpdated: 0, transitions: 0, skipped: 0 };
  const apps = await prisma.qualificationApplication.findMany({ orderBy: { createdAt: 'asc' } });
  stats.scanned = apps.length;

  for (const app of apps) {
    const patch = {};

    // ① 单号
    if (!app.code) {
      const code = await ensureUniqueCode(app.id, app.createdAt);
      if (code) {
        patch.code = code;
        stats.codeUpdated += 1;
      } else {
        console.warn(`  ! 单号生成失败（连续冲突）app=${app.id}`);
      }
    }

    // ② 落地状态
    const wantSettle = app.status === 'APPROVED' ? 'DONE' : 'NONE';
    if ((app.settleStatus ?? 'NONE') !== wantSettle) {
      patch.settleStatus = wantSettle;
      stats.settleUpdated += 1;
    }

    // ③ 环节计时
    if (!app.stageEnteredAt) {
      patch.stageEnteredAt = app.finalReviewedAt ?? app.firstReviewedAt ?? app.createdAt;
      stats.stageTimeUpdated += 1;
    }

    if (Object.keys(patch).length && !DRY) {
      await prisma.qualificationApplication.update({ where: { id: app.id }, data: patch });
    }

    // ④ 合成流转记录
    const code = app.code ?? patch.code ?? null;
    const plan = [];
    plan.push({
      key: `SUBMIT:${app.id}`,
      row: {
        applicationId: app.id,
        fromStatus: 'INIT',
        toStatus: 'FIRST_PENDING',
        action: 'SUBMIT',
        actorId: app.userId,
        actorRole: 'USER',
        reason: '历史数据回填（提交）',
        createdAt: app.createdAt,
        snapshot: { status: 'FIRST_PENDING', kind: app.kind, regionPath: app.regionPath, riskFlags: app.riskFlags, code },
      },
    });

    const reviewed = ['FIRST_PASSED', 'FINAL_PENDING', 'APPROVED'].includes(app.status);
    if (reviewed && app.firstReviewedAt) {
      plan.push({
        key: `FIRST_REVIEW_PASS:${app.id}`,
        row: {
          applicationId: app.id,
          fromStatus: 'FIRST_PENDING',
          toStatus: 'FIRST_PASSED',
          action: 'FIRST_REVIEW_PASS',
          actorId: app.firstReviewedById ?? 'system',
          actorRole: app.firstReviewedById ? 'AGENT' : 'SYSTEM',
          reason: '历史数据回填（一审通过）',
          createdAt: app.firstReviewedAt,
          snapshot: { status: 'FIRST_PASSED', reviewNote: app.reviewNote, code },
        },
      });
    }
    if (app.status === 'REJECTED' && app.firstReviewedAt && !app.finalReviewedAt) {
      plan.push({
        key: `FIRST_REVIEW_REJECT:${app.id}`,
        row: {
          applicationId: app.id,
          fromStatus: 'FIRST_PENDING',
          toStatus: 'REJECTED',
          action: 'FIRST_REVIEW_REJECT',
          actorId: app.firstReviewedById ?? 'system',
          actorRole: app.firstReviewedById ? 'AGENT' : 'SYSTEM',
          reason: app.reviewNote ?? '历史数据回填（一审驳回）',
          createdAt: app.firstReviewedAt,
          snapshot: { status: 'REJECTED', reviewNote: app.reviewNote, code },
        },
      });
    }
    if (app.materialSubmittedAt) {
      plan.push({
        key: `MATERIAL_SUBMIT:${app.id}`,
        row: {
          applicationId: app.id,
          fromStatus: 'FIRST_PASSED',
          toStatus: ['FINAL_PENDING', 'APPROVED'].includes(app.status) ? 'FINAL_PENDING' : 'FIRST_PASSED',
          action: 'MATERIAL_SUBMIT',
          actorId: app.userId,
          actorRole: 'USER',
          reason: '历史数据回填（材料提交）',
          createdAt: app.materialSubmittedAt,
          snapshot: { status: 'FINAL_PENDING', certNo: app.certNo, code },
        },
      });
    }
    if (app.finalReviewedAt) {
      const passed = app.status === 'APPROVED';
      plan.push({
        key: `${passed ? 'FINAL_REVIEW_PASS' : 'FINAL_REVIEW_REJECT'}:${app.id}`,
        row: {
          applicationId: app.id,
          fromStatus: 'FINAL_PENDING',
          toStatus: passed ? 'APPROVED' : 'REJECTED',
          action: passed ? 'FINAL_REVIEW_PASS' : 'FINAL_REVIEW_REJECT',
          actorId: app.finalReviewedById ?? 'system',
          actorRole: app.finalReviewedById ? 'ADMIN' : 'SYSTEM',
          reason: app.reviewNote ?? `历史数据回填（终审${passed ? '通过' : '驳回'}）`,
          createdAt: app.finalReviewedAt,
          snapshot: { status: passed ? 'APPROVED' : 'REJECTED', reviewNote: app.reviewNote, code },
        },
      });
    }
    if (app.status === 'WITHDRAWN') {
      plan.push({
        key: `WITHDRAW:${app.id}`,
        row: {
          applicationId: app.id,
          fromStatus: 'FIRST_PENDING',
          toStatus: 'WITHDRAWN',
          action: 'WITHDRAW',
          actorId: app.userId,
          actorRole: 'USER',
          reason: '历史数据回填（撤回）',
          createdAt: app.updatedAt ?? app.createdAt,
          snapshot: { status: 'WITHDRAWN', code },
        },
      });
    }

    for (const p of plan) {
      const existed = await prisma.qualificationTransition.findFirst({
        where: { applicationId: app.id, idempotencyKey: p.key },
        select: { id: true },
      });
      if (existed) {
        stats.skipped += 1;
        continue;
      }
      if (!DRY) {
        await prisma.qualificationTransition.create({ data: { ...p.row, idempotencyKey: p.key } });
      }
      stats.transitions += 1;
    }
  }

  console.log(`\n回填完成${DRY ? '（dry-run，未写库）' : ''}：`);
  console.log(`  扫描申请单        ${stats.scanned}`);
  console.log(`  回填单号          ${stats.codeUpdated}`);
  console.log(`  回填落地状态      ${stats.settleUpdated}`);
  console.log(`  回填环节计时      ${stats.stageTimeUpdated}`);
  console.log(`  写入流转记录      ${stats.transitions}`);
  console.log(`  已存在跳过        ${stats.skipped}`);
}

main()
  .catch((e) => {
    console.error('回填失败：', e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
