// 迁移成果验证（只读）
const { PrismaClient } = require('../apps/server/prisma/prisma-client');
const p = new PrismaClient();
const OLD = ['Gentleman','Gentlewoman','gentleman','gentlewoman','guest_husband','guest_wife','ext_husband','ext_wife','d_h','d_w','Male','Female'];

const j = (v) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? Number(x) : x));

(async () => {
  const q = async (label, sql) => { const r = await p.$queryRawUnsafe(sql); console.log(label, j(r[0])); };

  await q('M1 GuestRecord.data 旧键残留:', 'SELECT ' + OLD.map(k => `COUNT(*) FILTER (WHERE data ? '${k}') AS "${k}"`).join(',') + ' FROM "GuestRecord"');
  await q('M1 新键计数:', "SELECT COUNT(*) FILTER (WHERE data ? 'husband_name') AS husband_name, COUNT(*) FILTER (WHERE data ? 'wife_name') AS wife_name FROM \"GuestRecord\"");
  await q('M2 column_defs 旧键:', 'SELECT ' + OLD.map(k => `COUNT(*) FILTER (WHERE column_defs @> '[{"key":"${k}"}]')`).join(',') + ' FROM "GuestList"');
  await q('M3 fields 旧键:', 'SELECT ' + OLD.map(k => `COUNT(*) FILTER (WHERE fields @> '[{"key":"${k}"}]')`).join(',') + ' FROM "GuestTemplate"');
  await q('M4 BRP.mapping 旧键:', `SELECT COUNT(*)::int AS n FROM "BatchRenderProject" WHERE variable_mapping ?| ARRAY['${OLD.join("','")}','groom_bride'] OR EXISTS(SELECT 1 FROM jsonb_each_text(variable_mapping) e(k,v) WHERE v = ANY(ARRAY['${OLD.join("','")}']))`);
  await q('M5 Snap.mapping 旧键:', `SELECT COUNT(*)::int AS n FROM "RenderSnapshot" WHERE variable_mapping ?| ARRAY['${OLD.join("','")}','groom_bride'] OR EXISTS(SELECT 1 FROM jsonb_each_text(variable_mapping) e(k,v) WHERE v = ANY(ARRAY['${OLD.join("','")}']))`);
  await q('M6 rendered_data 旧键:', `SELECT COUNT(*)::int AS n FROM "RenderSnapshot" WHERE (rendered_data::text) ~ '"(${OLD.join('|')}):"'`);
  await q('M7 draft_schema binding.key 旧键:', `SELECT COUNT(*)::int AS n FROM "Project" WHERE (draft_schema::text) ~ '"key":\\s*"(${OLD.join('|')}|groom_bride)"'`);
  await q('M7 schema binding.key 旧键:', `SELECT COUNT(*)::int AS n FROM "Project" WHERE (schema::text) ~ '"key":\\s*"(${OLD.join('|')}|groom_bride)"'`);

  console.log('\nM8 PlaceholderRegistry 全量:');
  const pr = await p.$queryRawUnsafe('SELECT key, label, scope, required_def, legacy FROM "PlaceholderRegistry" ORDER BY scope, key');
  for (const r of pr) console.log(`  scope=${r.scope} key=${r.key} label=${r.label} required=${r.required_def} legacy=${r.legacy}`);

  console.log('\nM4/M5 现存 mapping 内容:');
  const brp = await p.$queryRawUnsafe('SELECT id, state, variable_mapping FROM "BatchRenderProject" WHERE variable_mapping <> \'{}\'::jsonb ORDER BY id');
  for (const r of brp) console.log(`  BRP ${r.id} [${r.state}] ${j(r.variable_mapping)}`);
  const sn = await p.$queryRawUnsafe('SELECT project_id, variable_mapping FROM "RenderSnapshot" WHERE variable_mapping <> \'{}\'::jsonb ORDER BY project_id');
  for (const r of sn) console.log(`  SNAP ${r.project_id} ${j(r.variable_mapping)}`);

  await p.$disconnect();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
