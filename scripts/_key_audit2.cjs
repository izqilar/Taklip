// 歧义键补充侦查：RenderSnapshot、样例数据、受影响对象清单（只读）
const { PrismaClient } = require('../apps/server/prisma/prisma-client');
const p = new PrismaClient();
const out = [];
const log = (...a) => { out.push(a.join(' ')); console.log(...a); };

const AMB = ['Gentleman','Gentlewoman','gentleman','gentlewoman','guest_husband','guest_wife','ext_husband','ext_wife','d_h','d_w','Male','Female','husband_name','wife_name'];

(async () => {
  try {
    // A. RenderSnapshot.variable_mapping 键分布
    const snap = await p.$queryRawUnsafe(`
      SELECT k AS key, COUNT(*)::int AS cnt
      FROM "RenderSnapshot" s, LATERAL jsonb_each(COALESCE(s.variable_mapping,'{}'::jsonb)) e(k,v)
      GROUP BY k ORDER BY cnt DESC, key
    `);
    log('=== A. RenderSnapshot.variable_mapping 键（key=变量名, value=名单字段）===');
    if (!snap.length) log('  (无)');
    for (const r of snap) log(`  ${String(r.key).padEnd(24)} ${r.cnt}`);

    const snapV = await p.$queryRawUnsafe(`
      SELECT v AS target, COUNT(*)::int AS cnt
      FROM "RenderSnapshot" s, LATERAL jsonb_each_text(COALESCE(s.variable_mapping,'{}'::jsonb)) e(k,v)
      GROUP BY v ORDER BY cnt DESC, target
    `);
    log('=== Ab. RenderSnapshot.variable_mapping value 分布 ===');
    if (!snapV.length) log('  (无)');
    for (const r of snapV) log(`  ${String(r.target).padEnd(24)} ${r.cnt}`);

    // A2. RenderSnapshot.rendered_data 键分布
    const rd = await p.$queryRawUnsafe(`
      SELECT k AS key, COUNT(*)::int AS cnt
      FROM "RenderSnapshot" s, LATERAL jsonb_each(COALESCE(s.rendered_data,'{}'::jsonb)) e(k,v)
      GROUP BY k ORDER BY cnt DESC, key
    `);
    log('=== A2. RenderSnapshot.rendered_data 键分布 ===');
    if (!rd.length) log('  (无)');
    for (const r of rd) log(`  ${String(r.key).padEnd(24)} ${r.cnt}`);

    // B. Male/Female 样例
    const mf = await p.$queryRawUnsafe(`
      SELECT r.id, l.name AS list_name, l."owner_type", r.data
      FROM "GuestRecord" r JOIN "GuestList" l ON l.id = r."list_id"
      WHERE r.data ? 'Male' OR r.data ? 'Female'
      ORDER BY l.name LIMIT 6
    `);
    log('=== B. Male/Female 样例 ===');
    for (const r of mf) log(`  list=[${r.list_name}] owner=${r.owner_type} data=${JSON.stringify(r.data)}`);

    // C. d_h/d_w 样例
    const dh = await p.$queryRawUnsafe(`
      SELECT r.id, l.name AS list_name, l."owner_type", r.data
      FROM "GuestRecord" r JOIN "GuestList" l ON l.id = r."list_id"
      WHERE r.data ? 'd_h' OR r.data ? 'd_w'
      ORDER BY l.name LIMIT 6
    `);
    log('=== C. d_h/d_w 样例 ===');
    for (const r of dh) log(`  list=[${r.list_name}] owner=${r.owner_type} data=${JSON.stringify(r.data)}`);

    // D. Gentleman/gentleman 样例
    const gen = await p.$queryRawUnsafe(`
      SELECT r.id, l.name AS list_name, l."owner_type", r.data
      FROM "GuestRecord" r JOIN "GuestList" l ON l.id = r."list_id"
      WHERE r.data ? 'Gentleman' OR r.data ? 'gentleman'
      ORDER BY l.name LIMIT 4
    `);
    log('=== D. Gentleman/gentleman 样例 ===');
    for (const r of gen) log(`  list=[${r.list_name}] owner=${r.owner_type} data=${JSON.stringify(r.data)}`);

    // E. ext_husband/ext_wife 样例
    const ext = await p.$queryRawUnsafe(`
      SELECT r.id, l.name AS list_name, l."owner_type", r.data
      FROM "GuestRecord" r JOIN "GuestList" l ON l.id = r."list_id"
      WHERE r.data ? 'ext_husband' OR r.data ? 'ext_wife'
      ORDER BY l.name LIMIT 4
    `);
    log('=== E. ext_husband/ext_wife 样例 ===');
    for (const r of ext) log(`  list=[${r.list_name}] owner=${r.owner_type} data=${JSON.stringify(r.data)}`);

    // F. 受影响的 GuestList 清单
    const lists = await p.$queryRawUnsafe(`
      SELECT l.id, l.name, l."owner_type", l."owner_id", l."org_id", l."client_id",
        (l."column_defs" ? 'Gentleman') AS cd_gentleman,
        (l."column_defs" ? 'gentleman') AS cd_gentleman_lc,
        (l."column_defs" ? 'ext_husband') AS cd_ext_husband,
        (l."column_defs" ? 'd_h') AS cd_d_h,
        (l."column_defs" ? 'husband_name') AS cd_husband_name,
        EXISTS(SELECT 1 FROM "GuestRecord" r WHERE r."list_id"=l.id AND r."deleted_at" IS NULL AND (
          r.data ? 'Gentleman' OR r.data ? 'gentleman' OR r.data ? 'ext_husband' OR r.data ? 'guest_husband' OR r.data ? 'd_h' OR r.data ? 'Male'
        )) AS has_amb_data
      FROM "GuestList" l
      WHERE l."deleted_at" IS NULL
        AND (l."column_defs" ? 'Gentleman' OR l."column_defs" ? 'gentleman'
          OR l."column_defs" ? 'ext_husband' OR l."column_defs" ? 'ext_wife'
          OR l."column_defs" ? 'd_h' OR l."column_defs" ? 'd_w'
          OR EXISTS(SELECT 1 FROM "GuestRecord" r WHERE r."list_id"=l.id AND r."deleted_at" IS NULL AND (
             r.data ? 'Gentleman' OR r.data ? 'gentleman' OR r.data ? 'ext_husband' OR r.data ? 'guest_husband' OR r.data ? 'd_h' OR r.data ? 'Male')))
      ORDER BY l.name
    `);
    log('=== F. 含歧义键的存活 GuestList ===');
    for (const r of lists) log(`  [${r.name}] id=${r.id} owner=${r.owner_type} org=${r.org_id} client=${r.client_id} cd:{G=${r.cd_gentleman},g=${r.cd_gentleman_lc},ext=${r.cd_ext_husband},d=${r.cd_d_h},hn=${r.cd_husband_name}} ambData=${r.has_amb_data}`);

    // G. 含歧义 binding.key 的 Project
    const projs = await p.$queryRawUnsafe(`
      SELECT pr.id, pr.title AS name, b->>'key' AS key
      FROM "Project" pr,
        LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(pr."draft_schema"->'pages')='array' THEN pr."draft_schema"->'pages' ELSE '[]'::jsonb END) pg,
        LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(pg->'elements')='array' THEN pg->'elements' ELSE '[]'::jsonb END) el,
        LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(el->'binding')='object' THEN jsonb_build_array(el->'binding') ELSE '[]'::jsonb END) b
      WHERE b->>'key' IN ('Gentleman','Gentlewoman','guest_husband','guest_wife','ext_husband','ext_wife','d_h','d_w','groom_bride')
      ORDER BY pr.title, key
    `);
    log('=== G. 含歧义 binding.key 的 Project.draftSchema ===');
    let cp = '';
    for (const r of projs) { if (r.id !== cp) { cp = r.id; log(`  [${r.name}] id=${r.id}`); } log(`      ${r.key}`); }

    // H. 含歧义 variableMapping 的 BatchRenderProject
    const brp = await p.$queryRawUnsafe(`
      SELECT b.id, b.state, b."template_id", e.k AS var_key, e.v AS target
      FROM "BatchRenderProject" b, LATERAL jsonb_each_text(COALESCE(b."variable_mapping",'{}'::jsonb)) e(k,v)
      WHERE e.v IN ('Gentleman','Gentlewoman','gentleman','gentlewoman','ext_husband','ext_wife','guest_husband','guest_wife','d_h','d_w')
         OR e.k IN ('guest_husband','guest_wife','ext_husband','ext_wife','groom_bride','Gentleman','Gentlewoman')
      ORDER BY b.id
    `);
    log('=== H. 含歧义映射的 BatchRenderProject ===');
    for (const r of brp) log(`  id=${r.id} state=${r.state} tpl=${r.template_id} ${r.var_key} -> ${r.target}`);

    // I. GuestList 总量
    const cnt = await p.$queryRawUnsafe(`
      SELECT
        (SELECT COUNT(*) FROM "GuestList") AS lists_all,
        (SELECT COUNT(*) FROM "GuestList" WHERE "deleted_at" IS NULL) AS lists_live,
        (SELECT COUNT(*) FROM "GuestRecord") AS recs_all,
        (SELECT COUNT(*) FROM "GuestRecord" WHERE "deleted_at" IS NULL) AS recs_live,
        (SELECT COUNT(*) FROM "BatchRenderProject") AS projects,
        (SELECT COUNT(*) FROM "RenderSnapshot") AS snapshots,
        (SELECT COUNT(*) FROM "GuestTemplate") AS templates,
        (SELECT COUNT(*) FROM "GuestTemplate" WHERE "is_system") AS sys_templates
    `);
    log('=== I. 总量 ===');
    log('  ' + JSON.stringify(cnt[0]));

    require('fs').writeFileSync('../../scripts/_key_audit2_out.txt', out.join('\n'), 'utf8');
    log('\n[written] scripts/_key_audit2_out.txt');
  } catch (e) {
    console.error('FATAL', e.message);
    process.exitCode = 1;
  } finally {
    await p.$disconnect();
  }
})();
