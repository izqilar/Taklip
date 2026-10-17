// 执行歧义键统一迁移：按 -- ==== STMT n ==== 分割，包在 Prisma 交互事务里逐条执行
const fs = require('fs');
const path = require('path');
const { PrismaClient } = require('../apps/server/prisma/prisma-client');
const p = new PrismaClient();

(async () => {
  const file = path.join(__dirname, '../apps/server/prisma/migrations/20261017100000_unify_wedding_name_keys/migration.sql');
  const raw = fs.readFileSync(file, 'utf8');
  // 按 STMT 标记分割
  const parts = raw.split(/-- ==== STMT \d+ ====/).map((s) => s.trim()).filter(Boolean);
  const stmts = parts.filter((s) => s.length > 0 && !/^--/.test(s.split('\n').filter((l) => l.trim() && !l.trim().startsWith('--')).join('\n')));
  console.log(`共 ${parts.length} 条语句待执行`);
  let i = 0;

  try {
    await p.$transaction(async (tx) => {
      for (const s of parts) {
        i++;
        // 去掉纯注释行后判断是否还有实体
        const body = s.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').trim();
        if (!body) { console.log(`  [${i}] (仅注释，跳过)`); continue; }
        const n = await tx.$executeRawUnsafe(s);
        console.log(`  [${i}] OK affected=${n}`);
      }
    });
    console.log('MIGRATION_COMMITTED');
  } catch (e) {
    console.error('MIGRATION_FAILED at stmt', i, ':', e.message);
    console.error('code =', e.code);
    if (e.meta) console.error('meta =', JSON.stringify(e.meta));
    process.exitCode = 1;
  } finally {
    await p.$disconnect();
  }
})();
