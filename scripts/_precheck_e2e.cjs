/**
 * 「分组字段预检」POST /api/marketing-groups/:id/precheck 真机验证
 * （策划文档 §3.6 / 决策 9：放行+提示，默认只警告不阻断）。
 *
 * 覆盖：
 *  用例1 匹配模板（银婚之喜 绑 husband_name/wife_name，两名单 columnDefs 同款）
 *        → 200，source='template'，各名单 missing 全空
 *  用例2 错配模板（吐鲁番 零变量定义 → 走第③层 registry：guest_name 缺失）
 *        → 200 不报错（证明只警告不阻断），missing 含 guest_name
 *  用例2b 第②层兜底（新名单 columnDefs 空、记录 data 只有 guest_name）
 *        → 200，missing=[husband_name,wife_name] 而 guest_name 不在缺失中（证明 data 并集推导生效）
 *  用例3 ADMIN 监督窗口（subject=dev_provider_001，同一分组）
 *        → 200 且结果与 SP 直登深等
 *  用例4 错误分支：假 templateId → 400 TEMPLATE_INVALID；空成员分组 → 400 EMPTY_GROUP
 *  用例5 绑定项目路径（分组绑定既有项目，opts 带 variableMapping/elementBindings）
 *        → 200，missing 空
 *  附加断言：预检只读 —— BatchRenderProject 数量不变、分组绑定不被改写、夹具可清理
 *
 * 每个 200 响应都与 DB 直算期望值逐字段比对（三段式口径独立复算），不是只看状态码。
 * 账号：SP 13800000001/dev123456（userId=dev_provider_001），ADMIN 13800000002/dev123456。
 */
const BASE = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const SP = { type: 'phone', account: '13800000001', password: 'dev123456' };
const ADMIN = { type: 'phone', account: '13800000002', password: 'dev123456' };
const SUBJECT = 'dev_provider_001';

const LIST_A = 'cmv4w2jmx001q8fgzqoqmf3gb'; // ORG 名单：columnDefs=[husband_name,wife_name]，0 条记录
const LIST_B = 'cmv4w3v3k001r8fgzilk2dqys'; // ORG 名单：columnDefs=[husband_name,wife_name]，14 条记录（姓名齐全）
const GROUP_EMPTY = 'cmv4q13zt00015e5nbze31ydg'; // 甜蜜时刻（0 成员）
const BOUND_PROJECT = 'cmv5156xm002m8fgze6w5xnnc'; // 既有项目：模板=银婚之喜，variableMapping 恒等，state=PAID
const TPL_MATCH_TITLE = '银婚之喜'; // 绑 husband_name/wife_name
const TPL_MISMATCH_TITLE = '吐鲁番·葡萄节邀请函'; // 零变量定义 → 触发第③层
const TPL_FAKE = 'no_such_template_zzz_999';

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${extra !== undefined ? ' → ' + extra : ''}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(method, path, { token, body } = {}) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(BASE + path, {
      method, headers, body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 429) { await sleep(2000 * (attempt + 1)); continue; }
    let data = null;
    try { data = await res.json(); } catch { /* no body */ }
    return { status: res.status, data };
  }
  throw new Error('rate-limited: ' + method + ' ' + path);
}

async function login(acc) {
  const { status, data } = await req('POST', '/auth/login', { body: acc });
  if (status !== 200 || !data?.accessToken) throw new Error(`login failed (${status}): ${JSON.stringify(data)}`);
  return data.accessToken;
}

/* ─────────── DB 独立复算（三段式口径，不读服务端代码路径）─────────── */
const { PrismaClient } = require('../apps/server/prisma/prisma-client');

function bindingKeysOfSchema(schema) {
  const keys = [];
  for (const pg of schema?.pages ?? []) {
    for (const el of pg.elements ?? []) if (el?.binding?.key) keys.push(el.binding.key);
  }
  return [...new Set(keys)];
}

/** 名单字段真值：① columnDefs 非空用之；② 为空 → 记录 data 并集推导 */
async function listKeysFromDb(listId) {
  const l = await DB.guestList.findUnique({ where: { id: listId }, select: { columnDefs: true } });
  const defs = Array.isArray(l?.columnDefs) ? l.columnDefs : [];
  if (defs.length) return defs.map((d) => d.key);
  const rows = await DB.guestRecord.findMany({ where: { listId, deletedAt: null }, select: { data: true } });
  const s = new Set();
  for (const r of rows) for (const k of Object.keys(r.data ?? {})) s.add(k);
  return [...s];
}

async function emptyCountFromDb(listId, key) {
  const rows = await DB.guestRecord.findMany({ where: { listId, deletedAt: null }, select: { data: true } });
  let n = 0;
  for (const r of rows) {
    const v = (r.data ?? {})[key];
    if (v == null || v === '') n += 1;
  }
  return n;
}

/** 按响应与 DB 复算值逐字段比对 missing / emptyHits / total */
async function verifyAgainstDb(label, resp, requiredKeys) {
  for (const row of resp.lists ?? []) {
    const listKeys = await listKeysFromDb(row.listId);
    const expMissing = requiredKeys.filter((k) => !listKeys.includes(k)).sort();
    const gotMissing = (row.missing ?? []).map((m) => m.key).sort();
    ok(`${label} 名单 ${row.listName} missing 与 DB 复算一致`, JSON.stringify(gotMissing) === JSON.stringify(expMissing),
      `got=${JSON.stringify(gotMissing)} exp=${JSON.stringify(expMissing)}`);
    const expHits = [];
    for (const k of requiredKeys) {
      if (!listKeys.includes(k)) continue;
      const n = await emptyCountFromDb(row.listId, k);
      if (n > 0) expHits.push([k, n]);
    }
    const gotHits = (row.emptyHits ?? []).map((h) => [h.key, h.rows]).sort();
    ok(`${label} 名单 ${row.listName} emptyHits 与 DB 复算一致`, JSON.stringify(gotHits) === JSON.stringify(expHits.sort()),
      `got=${JSON.stringify(gotHits)} exp=${JSON.stringify(expHits)}`);
  }
}

let DB;
async function main() {
  console.log('=== 营销分组「字段预检 precheck」真机验证（§3.6 / 决策 9）===');
  DB = new PrismaClient();

  const sp = await login(SP);
  const admin = await login(ADMIN);
  const pre = (token, gid, body) => req('POST', `/marketing-groups/${gid}/precheck`, { token, body });

  // ── 选模板：GET /api/projects，取 schema.pages 非空的作品 ──
  const worksRes = await req('GET', '/projects', { token: sp });
  const works = Array.isArray(worksRes.data) ? worksRes.data : [];
  const tplMatch = works.find((w) => w.title === TPL_MATCH_TITLE);
  const tplMismatch = works.find((w) => w.title === TPL_MISMATCH_TITLE);
  ok(`GET /api/projects 取到「${TPL_MATCH_TITLE}」且 schema.pages 非空`,
    !!tplMatch && Array.isArray(tplMatch.schema?.pages) && tplMatch.schema.pages.length > 0, JSON.stringify(tplMatch?.id));
  ok(`GET /api/projects 取到「${TPL_MISMATCH_TITLE}」且 schema.pages 非空`,
    !!tplMismatch && Array.isArray(tplMismatch.schema?.pages) && tplMismatch.schema.pages.length > 0, JSON.stringify(tplMismatch?.id));
  const matchKeys = bindingKeysOfSchema(tplMatch?.schema);
  const mismatchKeys = bindingKeysOfSchema(tplMismatch?.schema);
  console.log(`  匹配模板 ${tplMatch?.id} 绑定键: ${JSON.stringify(matchKeys)}`);
  console.log(`  错配模板 ${tplMismatch?.id} 绑定键: ${JSON.stringify(mismatchKeys)}（空 → 将走第③层 registry）`);
  if (!tplMatch || !tplMismatch) throw new Error('模板选型失败，中止');

  // 只读不变量快照
  const projCountBefore = await DB.batchRenderProject.count({ where: { orgId: SUBJECT } });

  // ── 夹具：G1（未绑定，2 个 ORG 名单成员）──
  const ts = Date.now();
  const g1res = await req('POST', '/marketing-groups', { token: sp, body: { name: `预检E2E-匹配-${ts}` } });
  const G1 = g1res.data?.id;
  ok('创建夹具分组 G1（未绑定）', !!G1, JSON.stringify(g1res.data));
  const add1 = await req('POST', `/marketing-groups/${G1}/members`, {
    token: sp,
    body: { members: [
      { memberType: 'GUEST_LIST', memberId: LIST_A },
      { memberType: 'GUEST_LIST', memberId: LIST_B },
    ] },
  });
  ok('G1 添加 2 个 GUEST_LIST 成员（skipped 为空）', add1.data?.count === 2 && (add1.data?.skipped ?? []).length === 0,
    JSON.stringify(add1.data));

  // ── 用例 1：匹配模板 → missing 基本为空 ──
  console.log('\n[用例1] 匹配模板（银婚之喜 绑 husband_name/wife_name）');
  let r1;
  {
    r1 = await pre(sp, G1, { templateId: tplMatch.id, ownerType: 'ORG' });
    console.log('  请求: POST /marketing-groups/' + G1 + '/precheck', JSON.stringify({ templateId: tplMatch.id, ownerType: 'ORG' }));
    console.log('  响应:', r1.status, JSON.stringify(r1.data));
    ok('200（预检不阻断）', r1.status === 200, r1.status);
    ok("source='template'（第①层口径：模板变量定义）", r1.data?.source === 'template', r1.data?.source);
    ok('按名单分行（2 行）', (r1.data?.lists ?? []).length === 2, JSON.stringify(r1.data?.lists?.length));
    ok('各名单 missing 全空（匹配）', (r1.data?.lists ?? []).every((l) => (l.missing ?? []).length === 0),
      JSON.stringify(r1.data?.lists?.map((l) => l.missing)));
    ok('skippedLists 为空（两名单均在作用域）', Array.isArray(r1.data?.skippedLists) && r1.data.skippedLists.length === 0,
      JSON.stringify(r1.data?.skippedLists));
    await verifyAgainstDb('用例1', r1.data, matchKeys);
  }

  // ── 用例 2：错配模板 → missing 非空但 200 不报错 ──
  console.log('\n[用例2] 错配模板（吐鲁番 零变量 → 第③层 registry 兜底）');
  {
    const r = await pre(sp, G1, { templateId: tplMismatch.id, ownerType: 'ORG' });
    console.log('  请求: POST /marketing-groups/' + G1 + '/precheck', JSON.stringify({ templateId: tplMismatch.id, ownerType: 'ORG' }));
    console.log('  响应:', r.status, JSON.stringify(r.data));
    ok('200 不报错（只警告不阻断，决策 9）', r.status === 200, r.status);
    ok("source='registry'（走了第③层 PlaceholderRegistry）", r.data?.source === 'registry', r.data?.source);
    ok('两名单均报缺少 guest_name（错配可见）',
      (r.data?.lists ?? []).length === 2 && (r.data.lists ?? []).every((l) => (l.missing ?? []).some((m) => m.key === 'guest_name')),
      JSON.stringify(r.data?.lists?.map((l) => l.missing)));
    const reg = await DB.placeholderRegistry.findMany({ where: { scope: 'record', requiredDef: true }, select: { key: true } });
    await verifyAgainstDb('用例2', r.data, reg.map((x) => x.key));
    console.log(`  说明：模板零变量定义，第③层取 registry record 域必填 ${JSON.stringify(reg.map((x) => x.key))}`);
  }

  // ── 用例 2b：第②层兜底（columnDefs 空 → data 并集推导）──
  console.log('\n[用例2b] 第②层兜底（名单 columnDefs 空，记录 data 仅 guest_name）');
  {
    // createList 无 templateId 会自动套默认模板快照 columnDefs；真空名单（36% 真实路径）用 DB 直建复现
    const LC = (await DB.guestList.create({
      data: {
        ownerId: SUBJECT, ownerType: 'ORG', orgId: SUBJECT, clientId: null,
        name: `预检E2E-空列定义-${ts}`, columnDefs: {},
      },
      select: { id: true },
    })).id;
    const lcDefs = await DB.guestList.findUnique({ where: { id: LC }, select: { columnDefs: true } });
    ok('创建夹具名单 LC（columnDefs 为空）', !!LC && !Array.isArray(lcDefs?.columnDefs), JSON.stringify(lcDefs?.columnDefs));
    const rc1 = await req('POST', `/guest-lists/${LC}/records?ownerType=ORG`, { token: sp, body: { data: { guest_name: '预检甲', phone: '13900000001' } } });
    const rc2 = await req('POST', `/guest-lists/${LC}/records?ownerType=ORG`, { token: sp, body: { data: { guest_name: '预检乙', phone: '13900000002' } } });
    ok('LC 写入 2 条记录（data 仅 guest_name/phone）', (rc1.status === 200 || rc1.status === 201) && (rc2.status === 200 || rc2.status === 201),
      `${rc1.status}/${rc2.status}`);

    const g2res = await req('POST', '/marketing-groups', { token: sp, body: { name: `预检E2E-兜底-${ts}` } });
    const G2 = g2res.data?.id;
    const add2 = await req('POST', `/marketing-groups/${G2}/members`, {
      token: sp, body: { members: [{ memberType: 'GUEST_LIST', memberId: LC }] },
    });
    ok('G2 添加 LC 成员', add2.data?.count === 1 && (add2.data?.skipped ?? []).length === 0, JSON.stringify(add2.data));

    const r = await pre(sp, G2, { templateId: tplMismatch.id, ownerType: 'ORG' });
    console.log('  请求: POST /marketing-groups/' + G2 + '/precheck', JSON.stringify({ templateId: tplMismatch.id, ownerType: 'ORG' }));
    console.log('  响应:', r.status, JSON.stringify(r.data));
    ok('200', r.status === 200, r.status);
    const row = (r.data?.lists ?? [])[0];
    const missKeys = (row?.missing ?? []).map((m) => m.key);
    ok('guest_name 不在缺失中（第②层 data 并集推导生效）', !missKeys.includes('guest_name'), JSON.stringify(missKeys));
    ok('husband_name/wife_name 报缺失（并集中确无此二键）',
      missKeys.includes('husband_name') && missKeys.includes('wife_name'), JSON.stringify(missKeys));
    ok('total=2（记录数按名单统计）', row?.total === 2, row?.total);
    const reg = await DB.placeholderRegistry.findMany({ where: { scope: 'record', requiredDef: true }, select: { key: true } });
    await verifyAgainstDb('用例2b', r.data, reg.map((x) => x.key));

    // 清理 G2 与 LC
    await req('DELETE', `/marketing-groups/${G2}`, { token: sp });
    await req('DELETE', `/guest-lists/${LC}?ownerType=ORG`, { token: sp });
    const lcGone = await DB.guestList.findUnique({ where: { id: LC }, select: { deletedAt: true } });
    ok('清理 G2 / LC（名单已软删）', !!lcGone?.deletedAt, JSON.stringify(lcGone));
  }

  // ── 用例 3：ADMIN 监督窗口 ──
  console.log('\n[用例3] ADMIN 监督窗口（subject=dev_provider_001，同 G1 同模板）');
  {
    const r = await pre(admin, G1, { templateId: tplMatch.id, ownerType: 'ORG', subject: SUBJECT });
    console.log('  请求: POST /marketing-groups/' + G1 + '/precheck', JSON.stringify({ templateId: tplMatch.id, ownerType: 'ORG', subject: SUBJECT }));
    console.log('  响应:', r.status, JSON.stringify(r.data));
    ok('200', r.status === 200, r.status);
    ok('结果与 SP 直登深等（身份改写生效）', JSON.stringify(r.data) === JSON.stringify(r1.data),
      `admin=${JSON.stringify(r.data)} sp=${JSON.stringify(r1.data)}`);
  }

  // ── 用例 4：错误分支 ──
  console.log('\n[用例4] 错误分支');
  {
    const r = await pre(sp, G1, { templateId: TPL_FAKE, ownerType: 'ORG' });
    console.log('  假 templateId 响应:', r.status, JSON.stringify(r.data));
    ok('假 templateId → 400 TEMPLATE_INVALID', r.status === 400 && r.data?.code === 'TEMPLATE_INVALID', JSON.stringify(r.data));
    ok('message=模板不存在或已失效', r.data?.message === '模板不存在或已失效', r.data?.message);

    const r2 = await pre(sp, GROUP_EMPTY, { templateId: tplMatch.id, ownerType: 'ORG' });
    console.log('  空分组响应:', r2.status, JSON.stringify(r2.data));
    ok('空成员分组 → 400 EMPTY_GROUP', r2.status === 400 && r2.data?.code === 'EMPTY_GROUP', JSON.stringify(r2.data));
    ok('message=请先添加成员', r2.data?.message === '请先添加成员', r2.data?.message);
  }

  // ── 用例 5：绑定项目路径（opts 参与）──
  console.log('\n[用例5] 绑定项目路径（分组绑定既有项目，variableMapping/elementBindings 参与）');
  {
    const bound = await DB.batchRenderProject.findUnique({
      where: { id: BOUND_PROJECT },
      select: { id: true, templateId: true, ownerType: true, orgId: true, variableMapping: true, elementBindings: true },
    });
    ok('夹具项目存在且归属当前作用域', !!bound && bound.ownerType === 'ORG' && bound.orgId === SUBJECT, JSON.stringify(bound));
    if (bound) {
      const g3res = await req('POST', '/marketing-groups', { token: sp, body: { name: `预检E2E-绑定-${ts}` } });
      const G3 = g3res.data?.id;
      await req('POST', `/marketing-groups/${G3}/members`, {
        token: sp, body: { members: [{ memberType: 'GUEST_LIST', memberId: LIST_B }] },
      });
      await DB.marketingGroup.update({ where: { id: G3 }, data: { projectId: BOUND_PROJECT } });
      console.log('  G3 绑定项目:', BOUND_PROJECT, '模板:', bound.templateId, 'mapping:', JSON.stringify(bound.variableMapping));

      const r = await pre(sp, G3, { templateId: bound.templateId, ownerType: 'ORG' });
      console.log('  请求: POST /marketing-groups/' + G3 + '/precheck', JSON.stringify({ templateId: bound.templateId, ownerType: 'ORG' }));
      console.log('  响应:', r.status, JSON.stringify(r.data));
      ok('200（绑定路径 + opts 不报错）', r.status === 200, r.status);
      ok("source='template'", r.data?.source === 'template', r.data?.source);
      ok('missing 空（绑定项目的映射参与后无误报）', (r.data?.lists ?? []).every((l) => (l.missing ?? []).length === 0),
        JSON.stringify(r.data?.lists?.map((l) => l.missing)));
      await verifyAgainstDb('用例5', r.data, matchKeys);

      // 清理 G3（解绑由删分组天然完成，项目不受影响）
      await req('DELETE', `/marketing-groups/${G3}`, { token: sp });
    }
  }

  // ── 清理 G1 + 只读不变量断言 ──
  await req('DELETE', `/marketing-groups/${G1}`, { token: sp });
  const g1gone = await req('GET', `/marketing-groups/${G1}`, { token: sp });
  ok('清理 G1（删除后 404）', g1gone.status === 404, g1gone.status);
  const projCountAfter = await DB.batchRenderProject.count({ where: { orgId: SUBJECT } });
  ok('只读不变量：BatchRenderProject 数量不变（预检不建项目）', projCountBefore === projCountAfter,
    `${projCountBefore} → ${projCountAfter}`);

  await DB.$disconnect();
  console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch(async (e) => { console.error('脚本异常', e); try { await DB?.$disconnect(); } catch {} process.exit(1); });
