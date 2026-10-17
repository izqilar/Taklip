/**
 * QA 冒烟（只读）：验证运营端「按分组生成 + 字段预检」前端契约的数据基础。
 *
 * 覆盖（全部只读，不调用 generate，不建项目/不扣额度）：
 *  1. GET /api/projects            —— 前端模板下拉的数据基础（id/title/schema|draftSchema、pages 非空过滤）
 *  2. GET /api/marketing-groups    —— 找含 GUEST_LIST 成员的分组
 *  3. POST /api/marketing-groups/:id/precheck（前端同款 body {templateId, ownerType:'ORG'}）
 *       —— 200 且形状逐字段对得上前端 PrecheckGroupResult
 *  4. 错误分支（只读）：伪造 templateId → 400 TEMPLATE_INVALID；空分组 → 400 EMPTY_GROUP
 *
 * 账号：SP 主账号 13800000001/dev123456（dev_provider_001 / SERVICE_PROVIDER，登录写法同 _verify_group_generate.cjs）。
 * 注意：purchase 端点可能被闸门挡（403 PURCHASE_DISABLED 预期），本脚本不碰 purchase / generate。
 */
const BASE = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const SP = { type: 'phone', account: '13800000001', password: 'dev123456' };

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

/** 前端 openGenerate 的同款过滤：draftSchema ?? schema；无 schema 保留，有 schema 须 pages 非空 */
function frontendFilter(list) {
  return (list ?? []).filter((p) => {
    const schema = p.draftSchema ?? p.schema;
    return schema ? Boolean(schema?.pages?.length) : true;
  });
}

/** 逐字段核对 PrecheckGroupResult（apps/admin/src/pages/marketingGroupApi.ts） */
function checkPrecheckShape(r) {
  const errs = [];
  if (!(r.source === 'template' || r.source === 'registry')) errs.push(`source 非法: ${JSON.stringify(r.source)}`);
  if (!Array.isArray(r.lists)) errs.push('lists 非数组');
  if (!Array.isArray(r.skippedLists)) errs.push('skippedLists 非数组');
  (r.lists ?? []).forEach((l, i) => {
    if (typeof l.listId !== 'string') errs.push(`lists[${i}].listId 非 string`);
    if (typeof l.listName !== 'string') errs.push(`lists[${i}].listName 非 string`);
    if (typeof l.total !== 'number') errs.push(`lists[${i}].total 非 number`);
    if (!Array.isArray(l.missing)) errs.push(`lists[${i}].missing 非数组`);
    if (!Array.isArray(l.emptyHits)) errs.push(`lists[${i}].emptyHits 非数组`);
    (l.missing ?? []).forEach((m, j) => {
      if (typeof m.key !== 'string' || typeof m.label !== 'string') errs.push(`lists[${i}].missing[${j}] 缺 key/label`);
    });
    (l.emptyHits ?? []).forEach((h, j) => {
      if (typeof h.key !== 'string' || typeof h.label !== 'string' || typeof h.rows !== 'number') {
        errs.push(`lists[${i}].emptyHits[${j}] 缺 key/label/rows(number)`);
      }
    });
  });
  (r.skippedLists ?? []).forEach((s, i) => {
    if (typeof s.id !== 'string' || typeof s.name !== 'string' || typeof s.reason !== 'string') {
      errs.push(`skippedLists[${i}] 缺 id/name/reason(string)`);
    }
  });
  return errs;
}

(async () => {
  console.log('== QA 冒烟：按分组生成 + 字段预检（前端契约数据基础，只读） ==');
  const token = await login(SP);
  console.log('  登录 SP 13800000001 成功');

  // ── 1. GET /api/projects（前端模板下拉数据基础）──
  const proj = await req('GET', '/projects', { token });
  ok('GET /api/projects 返回 200', proj.status === 200, proj.status);
  ok('GET /api/projects 返回数组', Array.isArray(proj.data), typeof proj.data);
  const all = Array.isArray(proj.data) ? proj.data : [];
  const withIdTitle = all.filter((p) => p && typeof p.id === 'string');
  ok('每项含 id（string）', withIdTitle.length === all.length, `${withIdTitle.length}/${all.length}`);
  const hasSchemaField = all.filter((p) => p && ('schema' in p || 'draftSchema' in p));
  ok('项含 schema 或 draftSchema 字段', hasSchemaField.length === all.length, `${hasSchemaField.length}/${all.length}`);
  const usable = frontendFilter(all);
  console.log(`  /projects 共 ${all.length} 项；前端过滤后可用 ${usable.length} 项`);
  const withPages = all.filter((p) => Boolean((p.draftSchema ?? p.schema)?.pages?.length));
  console.log(`  其中带 schema 且 pages 非空 ${withPages.length} 项；无 schema 保留 ${all.length - withPages.length} 项`);
  const tplCandidates = usable.filter((p) => (p.draftSchema ?? p.schema)?.pages?.length);
  ok('存在 pages 非空的模板候选（预检 templateId 来源）', tplCandidates.length > 0, tplCandidates.length);
  if (!tplCandidates.length) { console.log('  ⚠️ 无可用模板候选，跳过预检 200 用例'); }

  // ── 2. 找含 GUEST_LIST 成员的分组 ──
  const groupsRes = await req('GET', '/marketing-groups', { token });
  ok('GET /api/marketing-groups 返回 200', groupsRes.status === 200, groupsRes.status);
  const groups = Array.isArray(groupsRes.data) ? groupsRes.data : [];
  let target = null;
  for (const g of groups) {
    const d = await req('GET', `/marketing-groups/${g.id}`, { token });
    if (d.status !== 200) continue;
    const members = Array.isArray(d.data?.members) ? d.data.members : [];
    const guestLists = members.filter((m) => m.memberType === 'GUEST_LIST');
    if (guestLists.length > 0) {
      target = { id: g.id, name: g.name, members, guestLists, projectId: d.data?.projectId ?? null };
      break;
    }
  }
  ok('找到含 GUEST_LIST 成员的分组', !!target, target ? `${target.id} (${target.name})` : '未找到');
  if (!target) {
    console.log(`\n结果：${pass} 过 / ${fail} 败（无目标分组，预检用例跳过）`);
    process.exit(fail ? 1 : 0);
  }
  console.log(`  目标分组 ${target.id}「${target.name}」：${target.members.length} 成员，其中 GUEST_LIST ${target.guestLists.length}；projectId=${target.projectId}`);

  // ── 3. precheck（前端同款 body）──
  if (tplCandidates.length) {
    let done = false;
    for (const tpl of tplCandidates) {
      const r = await req('POST', `/marketing-groups/${target.id}/precheck`, {
        token,
        body: { templateId: tpl.id, ownerType: 'ORG' },
      });
      if (r.status === 200) {
        done = true;
        console.log(`  precheck 200（templateId=${tpl.id}「${tpl.title ?? ''}」）：`);
        console.log('  ' + JSON.stringify(r.data).slice(0, 900));
        const errs = checkPrecheckShape(r.data ?? {});
        ok('precheck 200 且形状逐字段匹配 PrecheckGroupResult', errs.length === 0, errs.join('; '));
        break;
      }
      if (r.status === 400 && r.data?.code === 'TEMPLATE_CHANGED') {
        console.log(`  模板 ${tpl.id} → TEMPLATE_CHANGED（分组已绑定其他模板），换下一个候选`);
        continue;
      }
      console.log(`  模板 ${tpl.id} → ${r.status} ${JSON.stringify(r.data)}，换下一个候选`);
    }
    ok('至少一个模板命中 precheck 200', done);
  }

  // ── 4. 错误分支（只读）──
  if (tplCandidates.length) {
    const bogus = await req('POST', `/marketing-groups/${target.id}/precheck`, {
      token,
      body: { templateId: 'no_such_template_zzz_999', ownerType: 'ORG' },
    });
    ok('伪造 templateId → 400 TEMPLATE_INVALID（前端红字分支的数据基础）',
      bogus.status === 400 && bogus.data?.code === 'TEMPLATE_INVALID',
      `${bogus.status} ${JSON.stringify(bogus.data)}`);
  }
  for (const g of groups) {
    const d = await req('GET', `/marketing-groups/${g.id}`, { token });
    const members = Array.isArray(d.data?.members) ? d.data.members : [];
    if (members.length === 0 && tplCandidates.length) {
      const r = await req('POST', `/marketing-groups/${g.id}/precheck`, {
        token,
        body: { templateId: tplCandidates[0].id, ownerType: 'ORG' },
      });
      ok('空分组 precheck → 400 EMPTY_GROUP（人话 message）',
        r.status === 400 && r.data?.code === 'EMPTY_GROUP' && typeof r.data?.message === 'string',
        `${r.status} ${JSON.stringify(r.data)}`);
      break;
    }
  }

  console.log(`\n结果：${pass} 过 / ${fail} 败`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常：', e); process.exit(2); });
