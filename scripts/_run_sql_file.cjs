// 执行单文件多语句 SQL（按 ; 分割，交互事务逐条）
const fs = require('fs');
const path = require('path');
const { PrismaClient } = require('../apps/server/prisma/prisma-client');
const p = new PrismaClient();

(async () => {
  const file = process.argv[2];
  if (!file) { console.error('usage: node _run_sql_file.cjs <file.sql>'); process.exit(1); }
  const raw = fs.readFileSync(file, 'utf8');
  // 去注释行后按 ; 分割
  const cleaned = raw.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  const stmts = cleaned.split(';').map((s) => s.trim()).filter(Boolean);
  console.log(`${path.basename(file)}: ${stmts.length} 条语句`);
  try {
    let i = 0;
    await p.$transaction(async (tx) => {
      for (const s of stmts) {
        i++;
        const n = await tx.$executeRawUnsafe(s);
        console.log(`  [${i}] OK affected=${n} :: ${s.slice(0, 70).replace(/\s+/g, ' ')}`);
      }
    });
    console.log('COMMITTED');
  } catch (e) {
    console.error(`FAILED at stmt ${i}:`, (e.meta && e.meta.message) || e.message);
    process.exitCode = 1;
  } finally {
    await p.$disconnect();
  }
})();
