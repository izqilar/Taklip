/**
 * T1 模板占位符迁移：el.bind (旧字符串) → el.binding (新对象)
 *
 * 背景：文档约定占位符唯一真源是 schema 元素的 binding.key，
 * 但存量 17 个模板只带旧格式 el.bind（title/date/location 等），
 * 若不迁移，H5 模板库为空、编辑流程无法跑通。
 *
 * 转换规则（忠实转换，不臆造语义映射）：
 *   binding.key      = 原 bind 值（保留 ASCII，稳定）
 *   binding.name     = 中文标签（BINDLABEL 映射，未命中回落原值）
 *   binding.sample   = 原 text（设计态样例）
 *   binding.fallback = 原 text（运行态兜底）
 *   保留原 el.bind 字段，向后兼容旧渲染器
 *
 * 用法（DB 连接来自环境变量，默认本地开发库）：
 *   node scripts/migrate_template_binding.mjs --dry-run   # 只打印转换结果
 *   node scripts/migrate_template_binding.mjs --apply     # 执行 UPDATE
 *
 * 安全：--apply 前须另存备份（见 scripts/migration-backup/）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BACKUP = path.join(__dirname, 'migration-backup', 'template_bind_before_20261129.jsonl');

/** bind 键 → 中文标签（按请柬场景语义，非标准名单字段） */
const BIND_LABEL = {
  title: '标题',
  subtitle: '副标题',
  invitation: '邀请文案',
  content: '正文内容',
  info: '详情信息',
  date: '日期时间',
  location: '地点',
  slogan: '宣传语',
  position: '职位',
  requirements: '要求说明',
  contact: '联系方式',
  website: '网址',
  blessing: '祝福语',
  cta: '按钮文案',
  from: '落款',
  highlights: '亮点',
  sign: '署名',
};

const args = new Set(process.argv.slice(2));
const dryRun = args.has('--dry-run') || !args.has('--apply');

if (!fs.existsSync(BACKUP)) {
  console.error('缺少备份文件：' + BACKUP);
  process.exit(1);
}
const templates = fs
  .readFileSync(BACKUP, 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l));

/** 转换单个模板 schema，返回 {schema, changed} */
function migrate(schema) {
  let changed = 0;
  for (const page of schema.pages ?? []) {
    for (const el of page.elements ?? []) {
      const key = el.bind;
      if (typeof key !== 'string' || !key.trim()) continue;
      // 已有 binding 的不覆盖，只补缺
      if (el.binding?.key) continue;
      const label = BIND_LABEL[key] ?? key;
      const sample = typeof el.text === 'string' ? el.text : undefined;
      el.binding = {
        key,
        name: label,
        ...(sample !== undefined ? { sample, fallback: sample } : {}),
      };
      changed++;
    }
  }
  return { schema, changed };
}

const converted = templates.map((t) => {
  const { schema, changed } = migrate(t.schema);
  return { id: t.id, name: t.name, schema, changed };
});
const totalChanged = converted.reduce((s, t) => s + t.changed, 0);
console.log(`模板数 ${converted.length}，新增 binding 元素 ${totalChanged}`);
converted.forEach((t) => console.log(`  ${t.id} | ${t.name} | +${t.changed}`));

if (dryRun) {
  console.log('\n[DRY-RUN] 未写库。示例（第一个模板首元素 binding）：');
  const first = converted[0].schema.pages[0].elements.find((e) => e.binding);
  console.log(JSON.stringify(first.binding, null, 2));
  process.exit(0);
}

// --apply: 通过 psql 逐条 UPDATE（schema 列整体替换）
import { execFileSync } from 'node:child_process';
for (const t of converted) {
  if (!t.changed) continue;
  const payload = JSON.stringify(t.schema).replace(/'/g, "''");
  const sql = `UPDATE "Template" SET schema='${payload}'::jsonb WHERE id='${t.id}';`;
  try {
    execFileSync(
      'docker',
      ['exec', '-i', 'h5design-postgres', 'psql', '-U', 'h5design', '-d', 'h5design_platform', '-v', 'ON_ERROR_STOP=1', '-Atc', sql],
      { input: '', stdio: ['pipe', 'pipe', 'pipe'] },
    );
    console.log(`  ✓ ${t.id}`);
  } catch (e) {
    console.error(`  ✗ ${t.id}: ${e.stderr?.toString() || e.message}`);
    process.exit(1);
  }
}
console.log('\n迁移完成。请运行验证脚本确认 collectBindings 已能识别。');
