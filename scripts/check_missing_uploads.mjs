/**
 * uploads 资源完整性体检
 * ----------------------------------------------------------------------------
 * 背景：作品/Illustration schema 里的图片都以 `/uploads/xxx` **相对路径**存库，
 * 物理文件落在 apps/server/uploads（该目录 gitignored，单点存放）。一旦文件被删，
 * 发布页/预览/导出会静默降级成「灰色 Image 占位」，而 DB 记录仍是 ready —— 排查成本极高。
 *
 * 本脚本自动对齐「DB 里的引用」与「磁盘上的文件」，输出缺失清单 + 受影响作品清单。
 *
 * 用法： pnpm exec node scripts/check_missing_uploads.mjs
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const UPLOADS = join(ROOT, 'apps/server/uploads');
const CONTAINER = 'h5design-postgres';
const DB_USER = 'h5design';
const DB_NAME = 'h5design_platform';

function psql(sql) {
  return execFileSync('docker', ['exec', CONTAINER, 'psql', '-U', DB_USER, '-d', DB_NAME, '-t', '-A', '-c', sql], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

// 1) 磁盘真值
if (!existsSync(UPLOADS)) {
  console.error(`[FATAL] uploads 目录不存在: ${UPLOADS}`);
  process.exit(1);
}
const onDisk = new Set(readdirSync(UPLOADS));
console.log(`磁盘文件数: ${onDisk.size}\n`);

// 2) DB 引用真值：正则抽出所有 /uploads/xxx 引用
const REF_SQL = `
WITH refs AS (
  SELECT 'Project.schema'      AS src, p.id AS entity, 'scheme' AS kind, (regexp_matches(p.schema::text,       '/uploads/[A-Za-z0-9._-]+', 'g'))[1] AS ref FROM "Project" p
  UNION ALL
  SELECT 'Project.draftSchema' AS src, p.id, 'draft', (regexp_matches(p.draft_schema::text, '/uploads/[A-Za-z0-9._-]+', 'g'))[1] FROM "Project" p WHERE p.draft_schema IS NOT NULL
  UNION ALL
  SELECT 'Project.cover'       AS src, p.id, 'cover', (regexp_matches(coalesce(p.cover,''), '/uploads/[A-Za-z0-9._-]+', 'g'))[1] FROM "Project" p
  UNION ALL
  SELECT 'Template.schema'     AS src, t.id, 'scheme', (regexp_matches(t.schema::text,      '/uploads/[A-Za-z0-9._-]+', 'g'))[1] FROM "Template" t
  UNION ALL
  SELECT 'Asset.url'           AS src, a.id, 'asset',  (regexp_matches(a.url,               '/uploads/[A-Za-z0-9._-]+', 'g'))[1] FROM "Asset" a
)
SELECT src || '|' || entity || '|' || kind || '|' || ref FROM refs;
`;

const rows = psql(REF_SQL)
  .split('\n')
  .map((l) => l.trim())
  .filter(Boolean);

const missingByRef = new Map(); // ref -> Set(entityLabel)
const totalRefs = new Set();

for (const line of rows) {
  const [src, entity, kind, ref] = line.split('|');
  const file = ref.replace('/uploads/', '');
  totalRefs.add(ref);
  if (!onDisk.has(file)) {
    if (!missingByRef.has(ref)) missingByRef.set(ref, new Set());
    missingByRef.get(ref).add(`${src} :: ${entity}`);
  }
}

console.log(`DB 引用的 /uploads 资源数: ${totalRefs.size}`);
console.log(`缺失文件数: ${missingByRef.size}\n`);

if (missingByRef.size === 0) {
  console.log('✅ 无缺失：所有引用到的资源都在磁盘上。');
  process.exit(0);
}

console.log('—— 缺失清单（引用 → 受影响对象）——');
for (const [ref, who] of missingByRef) {
  console.log(`✗ ${ref}   (${who.size} 处引用)`);
  const list = [...who].slice(0, 4);
  for (const w of list) console.log(`     - ${w}`);
  if (who.size > 4) console.log(`     - … 其余 ${who.size - 4} 处`);
}

// 3) 受影响作品（含 publishCode，便于直接核对线上链接）
const ids = new Set();
for (const who of missingByRef.values()) {
  for (const w of who) {
    const m = w.match(/::\s*([A-Za-z0-9_-]+)$/);
    if (m) ids.add(m[1]);
  }
}
if (ids.size) {
  const list = `'${[...ids].join("','")}'`;
  const projRows = psql(
    `SELECT id, title, status, "publishCode", "userId" FROM "Project" WHERE id IN (${list})`,
  );
  console.log('\n—— 受影响作品 ——');
  for (const r of projRows.split('\n').map((x) => x.trim()).filter(Boolean)) {
    console.log(`  ${r}`);
  }
}
process.exit(missingByRef.size ? 2 : 0);
