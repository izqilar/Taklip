// 歧义键名全量侦查（只读）
const { PrismaClient } = require('../apps/server/prisma/prisma-client');
const p = new PrismaClient();

const out = [];
const log = (...a) => { out.push(a.join(' ')); console.log(...a); };

(async () => {
  try {
    // 1. GuestRecord.data 键分布（含软删）
    const recKeys = await p.$queryRawUnsafe(`
      SELECT k AS key, COUNT(*)::int AS cnt
      FROM "GuestRecord" r, LATERAL jsonb_each(COALESCE(r.data,'{}'::jsonb)) e(k,v)
      GROUP BY k ORDER BY cnt DESC, k
    `);
    log('=== 1. GuestRecord.data 键分布（含软删）===');
    for (const r of recKeys) log(`  ${String(r.key).padEnd(24)} ${r.cnt}`);

    // 2. 仅存活记录
    const recKeysLive = await p.$queryRawUnsafe(`
      SELECT k AS key, COUNT(*)::int AS cnt
      FROM "GuestRecord" r, LATERAL jsonb_each(COALESCE(r.data,'{}'::jsonb)) e(k,v)
      WHERE r."deleted_at" IS NULL
      GROUP BY k ORDER BY cnt DESC, k
    `);
    log('=== 2. GuestRecord.data 键分布（仅存活）===');
    for (const r of recKeysLive) log(`  ${String(r.key).padEnd(24)} ${r.cnt}`);

    // 3. GuestList.columnDefs 键分布
    const listKeys = await p.$queryRawUnsafe(`
      SELECT d->>'key' AS key, COUNT(*)::int AS cnt
      FROM "GuestList" l, LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(l."column_defs")='array' THEN l."column_defs" ELSE '[]'::jsonb END) d
      GROUP BY 1 ORDER BY cnt DESC, key
    `);
    log('=== 3. GuestList.columnDefs 键分布 ===');
    if (!listKeys.length) log('  (无)');
    for (const r of listKeys) log(`  ${String(r.key).padEnd(24)} ${r.cnt}`);

    // 4. GuestList 空/非空 columnDefs
    const listCd = await p.$queryRawUnsafe(`
      SELECT
        CASE WHEN jsonb_typeof("column_defs")='array' AND jsonb_array_length("column_defs")>0 THEN 'nonempty' ELSE 'empty' END AS kind,
        COUNT(*)::int AS cnt
      FROM "GuestList" GROUP BY 1
    `);
    log('=== 4. GuestList columnDefs 空/非空 ===');
    for (const r of listCd) log(`  ${r.kind} ${r.cnt}`);

    // 5. PlaceholderRegistry 全量
    try {
      const pr = await p.placeholderRegistry.findMany({ orderBy: [{ scope: 'asc' }, { key: 'asc' }] });
      log('=== 5. PlaceholderRegistry 全量 ===');
      for (const r of pr) log(`  scope=${r.scope} key=${r.key} label=${r.label} requiredDef=${r.requiredDef} id=${r.id}`);
    } catch (e) { log('  (查询失败: ' + e.message + ')'); }

    // 6. GuestTemplate.fields 键分布
    const tplCols = await p.$queryRawUnsafe(`
      SELECT column_name FROM information_schema.columns
      WHERE table_name='GuestTemplate' ORDER BY ordinal_position
    `);
    log('=== 6. GuestTemplate 列 ===');
    for (const c of tplCols) log('  ' + c.column_name);

    const tplKeys = await p.$queryRawUnsafe(`
      SELECT t.id, t.name, d->>'key' AS key, (d->>'required') AS req
      FROM "GuestTemplate" t, LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(t.fields)='array' THEN t.fields ELSE '[]'::jsonb END) d
      ORDER BY t.name, key
    `);
    log('=== 6b. GuestTemplate.fields 键分布 ===');
    let cur = '';
    for (const r of tplKeys) {
      if (r.id !== cur) { cur = r.id; log(`  [${r.name}] id=${r.id}`); }
      log(`      ${String(r.key).padEnd(24)} required=${r.req}`);
    }
    if (!tplKeys.length) log('  (无)');

    // 7. BatchRenderProject variableMapping / elementBindings 键分布
    const projMap = await p.$queryRawUnsafe(`
      SELECT k AS key, COUNT(*)::int AS cnt
      FROM "BatchRenderProject" b, LATERAL jsonb_each(COALESCE(b."variable_mapping",'{}'::jsonb)) e(k,v)
      GROUP BY k ORDER BY cnt DESC, key
    `);
    log('=== 7. BatchRenderProject.variableMapping 键（key=变量名, value=名单字段）===');
    if (!projMap.length) log('  (无)');
    for (const r of projMap) log(`  ${String(r.key).padEnd(24)} ${r.cnt}`);

    const projMapVals = await p.$queryRawUnsafe(`
      SELECT v AS target, COUNT(*)::int AS cnt
      FROM "BatchRenderProject" b, LATERAL jsonb_each_text(COALESCE(b."variable_mapping",'{}'::jsonb)) e(k,v)
      GROUP BY v ORDER BY cnt DESC, target
    `);
    log('=== 7b. variableMapping 的 value（映射目标名单字段）分布 ===');
    if (!projMapVals.length) log('  (无)');
    for (const r of projMapVals) log(`  ${String(r.target).padEnd(24)} ${r.cnt}`);

    // 8. elementBindings
    const eb = await p.$queryRawUnsafe(`
      SELECT d->>'key' AS key, COUNT(*)::int AS cnt
      FROM "BatchRenderProject" b, LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(b."element_bindings")='array' THEN b."element_bindings" ELSE '[]'::jsonb END) d
      GROUP BY 1 ORDER BY cnt DESC, key
    `);
    log('=== 8. BatchRenderProject.elementBindings[].key 分布 ===');
    if (!eb.length) log('  (无)');
    for (const r of eb) log(`  ${String(r.key).padEnd(24)} ${r.cnt}`);

    // 9. Project schema/draftSchema 中 binding.key 分布
    const projBind = await p.$queryRawUnsafe(`
      SELECT b->>'key' AS key, COUNT(*)::int AS cnt
      FROM "Project" pr,
           LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(pr.schema->'pages')='array' THEN pr.schema->'pages' ELSE '[]'::jsonb END) pg,
           LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(pg->'elements')='array' THEN pg->'elements' ELSE '[]'::jsonb END) el,
           LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(el->'binding')='object' THEN jsonb_build_array(el->'binding') ELSE '[]'::jsonb END) b
      GROUP BY 1 ORDER BY cnt DESC, key
    `);
    log('=== 9. Project.schema binding.key 分布 ===');
    if (!projBind.length) log('  (无)');
    for (const r of projBind) log(`  ${String(r.key).padEnd(24)} ${r.cnt}`);

    const projBindD = await p.$queryRawUnsafe(`
      SELECT b->>'key' AS key, COUNT(*)::int AS cnt
      FROM "Project" pr,
           LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(pr."draft_schema"->'pages')='array' THEN pr."draft_schema"->'pages' ELSE '[]'::jsonb END) pg,
           LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(pg->'elements')='array' THEN pg->'elements' ELSE '[]'::jsonb END) el,
           LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(el->'binding')='object' THEN jsonb_build_array(el->'binding') ELSE '[]'::jsonb END) b
      GROUP BY 1 ORDER BY cnt DESC, key
    `);
    log('=== 9b. Project.draftSchema binding.key 分布 ===');
    if (!projBindD.length) log('  (无)');
    for (const r of projBindD) log(`  ${String(r.key).padEnd(24)} ${r.cnt}`);

    // 10. RenderSnapshot 内容键（recordIds 之外的 variableMapping 等）
    try {
      const snapCols = await p.$queryRawUnsafe(`
        SELECT column_name FROM information_schema.columns
        WHERE table_name='RenderSnapshot' ORDER BY ordinal_position
      `);
      log('=== 10. RenderSnapshot 列 ===');
      for (const c of snapCols) log('  ' + c.column_name);
    } catch (e) { log('  10 失败 ' + e.message); }

    // 11. 歧义键精确命中统计
    const amb = await p.$queryRawUnsafe(`
      SELECT k AS key, COUNT(*)::int AS cnt
      FROM "GuestRecord" r, LATERAL jsonb_each(COALESCE(r.data,'{}'::jsonb)) e(k,v)
      WHERE k IN ('Gentleman','Gentlewoman','guest_husband','guest_wife','ext_husband','ext_wife','husband_name','wife_name','d_h','d_w','Male','Female','bride_name','groom_name')
      GROUP BY k ORDER BY k
    `);
    log('=== 11. 歧义键在 GuestRecord.data 中的命中 ===');
    if (!amb.length) log('  (无)');
    for (const r of amb) log(`  ${String(r.key).padEnd(24)} ${r.cnt}`);

    const ambList = await p.$queryRawUnsafe(`
      SELECT d->>'key' AS key, COUNT(*)::int AS cnt
      FROM "GuestList" l, LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(l."column_defs")='array' THEN l."column_defs" ELSE '[]'::jsonb END) d
      WHERE d->>'key' IN ('Gentleman','Gentlewoman','guest_husband','guest_wife','ext_husband','ext_wife','husband_name','wife_name')
      GROUP BY 1 ORDER BY key
    `);
    log('=== 11b. 歧义键在 GuestList.columnDefs 中的命中 ===');
    if (!ambList.length) log('  (无)');
    for (const r of ambList) log(`  ${String(r.key).padEnd(24)} ${r.cnt}`);

    const ambTpl = await p.$queryRawUnsafe(`
      SELECT d->>'key' AS key, COUNT(*)::int AS cnt
      FROM "GuestTemplate" t, LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(t.fields)='array' THEN t.fields ELSE '[]'::jsonb END) d
      WHERE d->>'key' IN ('Gentleman','Gentlewoman','guest_husband','guest_wife','ext_husband','ext_wife','husband_name','wife_name')
      GROUP BY 1 ORDER BY key
    `);
    log('=== 11c. 歧义键在 GuestTemplate.fields 中的命中 ===');
    if (!ambTpl.length) log('  (无)');
    for (const r of ambTpl) log(`  ${String(r.key).padEnd(24)} ${r.cnt}`);

    const ambMap = await p.$queryRawUnsafe(`
      SELECT v AS target, COUNT(*)::int AS cnt
      FROM "BatchRenderProject" b, LATERAL jsonb_each_text(COALESCE(b."variable_mapping",'{}'::jsonb)) e(k,v)
      WHERE v IN ('Gentleman','Gentlewoman','guest_husband','guest_wife','ext_husband','ext_wife','husband_name','wife_name')
      GROUP BY v ORDER BY target
    `);
    log('=== 11d. 歧义键作为 variableMapping value 的命中 ===');
    if (!ambMap.length) log('  (无)');
    for (const r of ambMap) log(`  ${String(r.target).padEnd(24)} ${r.cnt}`);

    const ambBind = await p.$queryRawUnsafe(`
      SELECT b->>'key' AS key, COUNT(*)::int AS cnt
      FROM "Project" pr,
           LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(pr."draft_schema"->'pages')='array' THEN pr."draft_schema"->'pages' ELSE '[]'::jsonb END) pg,
           LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(pg->'elements')='array' THEN pg->'elements' ELSE '[]'::jsonb END) el,
           LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(el->'binding')='object' THEN jsonb_build_array(el->'binding') ELSE '[]'::jsonb END) b
      WHERE b->>'key' IN ('Gentleman','Gentlewoman','guest_husband','guest_wife','ext_husband','ext_wife','husband_name','wife_name')
      GROUP BY 1 ORDER BY key
    `);
    log('=== 11e. 歧义键在 Project.draftSchema binding.key 中的命中 ===');
    if (!ambBind.length) log('  (无)');
    for (const r of ambBind) log(`  ${String(r.key).padEnd(24)} ${r.cnt}`);

    const ambBindS = await p.$queryRawUnsafe(`
      SELECT b->>'key' AS key, COUNT(*)::int AS cnt
      FROM "Project" pr,
           LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(pr.schema->'pages')='array' THEN pr.schema->'pages' ELSE '[]'::jsonb END) pg,
           LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(pg->'elements')='array' THEN pg->'elements' ELSE '[]'::jsonb END) el,
           LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(el->'binding')='object' THEN jsonb_build_array(el->'binding') ELSE '[]'::jsonb END) b
      WHERE b->>'key' IN ('Gentleman','Gentlewoman','guest_husband','guest_wife','ext_husband','ext_wife','husband_name','wife_name')
      GROUP BY 1 ORDER BY key
    `);
    log('=== 11f. 歧义键在 Project.schema binding.key 中的命中 ===');
    if (!ambBindS.length) log('  (无)');
    for (const r of ambBindS) log(`  ${String(r.key).padEnd(24)} ${r.cnt}`);

    require('fs').writeFileSync('scripts/_key_audit_out.txt', out.join('\n'), 'utf8');
    log('\n[written] scripts/_key_audit_out.txt');
  } catch (e) {
    console.error('FATAL', e);
    process.exitCode = 1;
  } finally {
    await p.$disconnect();
  }
})();
