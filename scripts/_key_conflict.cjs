// 冲突与落地面检查：同一条记录是否同时存在目标键与旧键（只读）
const { PrismaClient } = require('../apps/server/prisma/prisma-client');
const p = new PrismaClient();
const AMB = ['Gentleman','Gentlewoman','gentleman','gentlewoman','guest_husband','guest_wife','ext_husband','ext_wife','d_h','d_w','Male','Female'];

(async () => {
  try {
    // 1. data 中同时存在 husband_name 与任一旧歧义键的记录
    const conflict = await p.$queryRawUnsafe(`
      SELECT r.id, l.name AS list_name, r.data
      FROM "GuestRecord" r JOIN "GuestList" l ON l.id = r."list_id"
      WHERE r."deleted_at" IS NULL
        AND (r.data ? 'husband_name' OR r.data ? 'wife_name')
        AND (${AMB.map((k) => `r.data ? '${k}'`).join(' OR ')})
      ORDER BY l.name LIMIT 20
    `);
    console.log('=== 1. data 同时含 husband_name/wife_name 与旧歧义键的记录 ===');
    if (!conflict.length) console.log('  (无冲突)');
    for (const r of conflict) console.log(`  list=[${r.list_name}] ${JSON.stringify(r.data)}`);

    // 2. 同一名单内不同记录键集合不一致的情况（按名单统计键集合种类数）
    const mixed = await p.$queryRawUnsafe(`
      SELECT l.id, l.name, COUNT(DISTINCT ks) AS key_set_variants
      FROM "GuestList" l
      JOIN LATERAL (
        SELECT r."list_id", (SELECT string_agg(k, ',' ORDER BY k) FROM jsonb_object_keys(r.data) k) AS ks
        FROM "GuestRecord" r WHERE r."list_id" = l.id AND r."deleted_at" IS NULL
      ) x ON true
      WHERE l."deleted_at" IS NULL
      GROUP BY l.id, l.name HAVING COUNT(DISTINCT ks) > 1
      ORDER BY key_set_variants DESC
    `);
    console.log('=== 2. 同名单内记录键集合不一致的名单 ===');
    if (!mixed.length) console.log('  (无不一致)');
    for (const r of mixed) console.log(`  [${r.name}] ${r.key_set_variants} 种键集合`);

    // 3. GuestListFieldDesign 表是否存在及其 fields 键分布
    const tbl = await p.$queryRawUnsafe(`
      SELECT table_name FROM information_schema.tables WHERE table_name ILIKE '%fielddesign%' OR table_name ILIKE '%field_design%'
    `);
    console.log('=== 3. 字段设计相关表 ===');
    for (const t of tbl) console.log('  ' + t.table_name);

    // 4. column_defs 中同时含 husband_name 与旧键的名单
    const cdConflict = await p.$queryRawUnsafe(`
      SELECT l.id, l.name, l."column_defs"
      FROM "GuestList" l
      WHERE l."deleted_at" IS NULL
        AND jsonb_typeof(l."column_defs") = 'array'
        AND (l."column_defs" @> '[{"key":"husband_name"}]' OR l."column_defs" @> '[{"key":"wife_name"}]')
        AND (${AMB.map((k) => `l."column_defs" @> '[{"key":"${k}"}]'`).join(' OR ')})
    `);
    console.log('=== 4. columnDefs 同时含目标键与旧键的名单 ===');
    if (!cdConflict.length) console.log('  (无冲突)');
    for (const r of cdConflict) console.log(`  [${r.name}] ${JSON.stringify(r.column_defs)}`);

    // 5. GuestTemplate.fields 同时含目标键与旧键的模板
    const tplConflict = await p.$queryRawUnsafe(`
      SELECT t.id, t.name, t.fields
      FROM "GuestTemplate" t
      WHERE (t.fields @> '[{"key":"husband_name"}]' OR t.fields @> '[{"key":"wife_name"}]')
        AND (${AMB.map((k) => `t.fields @> '[{"key":"${k}"}]'`).join(' OR ')})
    `);
    console.log('=== 5. GuestTemplate.fields 同时含目标键与旧键的模板 ===');
    if (!tplConflict.length) console.log('  (无冲突)');
    for (const r of tplConflict) console.log(`  [${r.name}] ${JSON.stringify(r.fields)}`);

    // 6. 每个歧义键出现在哪些名单（用于迁移范围确认）
    for (const k of [...AMB, 'groom_bride']) {
      const lists = await p.$queryRawUnsafe(`
        SELECT DISTINCT l.id, l.name FROM "GuestList" l
        JOIN "GuestRecord" r ON r."list_id" = l.id
        WHERE r."deleted_at" IS NULL AND r.data ? $1
        ORDER BY l.name
      `, k);
      console.log(`=== 6. 键 '${k}' 出现在 ${lists.length} 个名单 ===`);
      for (const l of lists) console.log(`    [${l.name}] ${l.id}`);
    }
  } catch (e) {
    console.error('FATAL', e.message);
    process.exitCode = 1;
  } finally {
    await p.$disconnect();
  }
})();
