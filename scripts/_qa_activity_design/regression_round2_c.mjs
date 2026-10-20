/**
 * QA 回归轮 · C 组：服务端清洗回归（BUG-1/BUG-2 修复后）
 * 目的：确认修复没有为绕开 400 而放宽服务端校验；双问号 URL 现在显式 400。
 * 运行：node scripts/_qa_activity_design/regression_round2_c.mjs
 */
const BASE = 'http://localhost:3000';

async function login(phone, password) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account: phone, password }),
  });
  if (!r.ok) throw new Error(`login ${phone} failed: ${r.status} ${await r.text()}`);
  const j = await r.json();
  return j.accessToken || j.access_token || j.token;
}

const results = [];
function rec(id, pass, observed) {
  results.push({ id, pass, observed });
  console.log(`${pass ? 'PASS' : 'FAIL'} [${id}] ${observed}`);
}

async function postCircle(token, body) {
  const r = await fetch(`${BASE}/api/social-circles`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, body: j };
}

(async () => {
  const token = await login('13900001001', 'Test123456');
  console.log('== 回归轮 C 组：登录成功 ==\n');

  // ── C1: kind:auto 缺 autoFrom 必须仍 400（防放宽校验）──
  const c1 = await postCircle(token, {
    name: `QA回归-C1-${Date.now()}`,
    type: 'OTHER',
    visibility: 'PRIVATE',
    collectFieldDefs: [{ key: 'guest_title', label: '称谓', type: 'text', kind: 'auto', required: false }],
  });
  rec(
    'C1 auto 缺 autoFrom 仍 400',
    c1.status === 400 && JSON.stringify(c1.body).includes('INVALID_PARAMS'),
    `HTTP ${c1.status} body=${JSON.stringify(c1.body).slice(0, 200)}`,
  );

  // ── C2: auto + autoFrom:'gender' 必须 200（BUG-1 修复闭环的服务端侧）──
  const c2 = await postCircle(token, {
    name: `QA回归-C2-${Date.now()}`,
    type: 'OTHER',
    visibility: 'PRIVATE',
    collectFieldDefs: [
      { key: 'guest_name', label: '姓名', type: 'text', kind: 'text', required: true },
      { key: 'guest_title', label: '称谓', type: 'text', kind: 'auto', required: false, autoFrom: 'gender' },
    ],
  });
  const c2Ok = (c2.status === 200 || c2.status === 201) && !!c2.body?.id;
  rec('C2 auto+autoFrom 可创建 200', c2Ok, `HTTP ${c2.status} id=${c2.body?.id}`);

  // 回读确认 autoFrom 落库
  if (c2.body?.id) {
    const g = await fetch(`${BASE}/api/social-circles/${c2.body.id}`, { headers: { Authorization: `Bearer ${token}` } });
    const gj = await g.json();
    const defs = gj?.circle?.collectFieldDefs ?? gj?.collectFieldDefs;
    const t = Array.isArray(defs) && defs.find((d) => d.key === 'guest_title');
    rec(
      'C2b 回读 autoFrom=gender 落库',
      g.status === 200 && t && t.kind === 'auto' && t.autoFrom === 'gender',
      `guest_title=${JSON.stringify(t)}`,
    );
  }

  // ── C3: 其余脏数据用例回归（防放宽）──
  const dirty = [
    {
      tag: 'C3a kind:slider 非法控件',
      defs: [{ key: 'guest_name', label: '姓名', type: 'text', kind: 'text', required: true }, { key: 'unit', label: '单位', type: 'text', kind: 'slider', required: false }],
    },
    { tag: 'C3b key:"姓名" 非 ASCII', defs: [{ key: '姓名', label: '姓名', type: 'text', kind: 'text', required: true }] },
    {
      tag: 'C3c 超过 30 项',
      defs: Array.from({ length: 31 }, (_, i) => ({ key: `f${i}`, label: `字段${i}`, type: 'text', kind: 'text', required: false })),
    },
    {
      tag: 'C3d 重复 key',
      defs: [{ key: 'guest_name', label: '姓名', type: 'text', kind: 'text', required: true }, { key: 'guest_name', label: '姓名2', type: 'text', kind: 'text', required: false }],
    },
    { tag: 'C3e autoFrom 非法值(非 key 格式)', defs: [{ key: 'guest_title', label: '称谓', type: 'text', kind: 'auto', required: false, autoFrom: '姓名!' }] },
  ];
  for (const c of dirty) {
    const r = await postCircle(token, {
      name: `QA回归-${c.tag.slice(0, 6)}-${Date.now()}`,
      type: 'OTHER',
      visibility: 'PRIVATE',
      collectFieldDefs: c.defs,
    });
    const ok = r.status === 400 && JSON.stringify(r.body).includes('INVALID_PARAMS');
    rec(c.tag + ' 仍 400', ok, `HTTP ${r.status} body=${JSON.stringify(r.body).slice(0, 160)}`);
  }

  // ── C4: placeholders 双问号必须 400（BUG-2 服务端治理）──
  const c4 = await fetch(`${BASE}/api/console/placeholders?scope=record?subject=13900001001`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const c4j = await c4.json().catch(() => ({}));
  rec(
    'C4 双问号 ?scope=record?subject=x 必须 400',
    c4.status === 400 && JSON.stringify(c4j).includes('INVALID_PARAMS'),
    `HTTP ${c4.status} body=${JSON.stringify(c4j).slice(0, 200)}`,
  );

  // ── C5: 正确拼法必须 200 + 12 项 ──
  const c5 = await fetch(`${BASE}/api/console/placeholders?scope=record&subject=13900001001`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const c5j = await c5.json().catch(() => ({}));
  const items = Array.isArray(c5j?.items) ? c5j.items : [];
  const rec12 = items.filter((i) => i.scope === 'record' && i.status === 'visible').length;
  rec(
    'C5 ?scope=record&subject=x 必须 200 + 12 项',
    c5.status === 200 && items.length === 12 && rec12 === 12,
    `HTTP ${c5.status} items=${items.length} (record+visible=${rec12}) keys=${items.map((i) => i.key).join(',')}`,
  );

  // ── C6: type 非法值同样 400 ──
  const c6 = await fetch(`${BASE}/api/console/placeholders?scope=record&type=slider`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const c6j = await c6.json().catch(() => ({}));
  rec('C6 type=slider 必须 400', c6.status === 400 && JSON.stringify(c6j).includes('INVALID_PARAMS'), `HTTP ${c6.status} body=${JSON.stringify(c6j).slice(0, 160)}`);

  // ── C7: 脏数据未泄漏创建 ──
  const l = await fetch(`${BASE}/api/social-circles`, { headers: { Authorization: `Bearer ${token}` } });
  const lj = await l.json();
  const all = [...(Array.isArray(lj?.created) ? lj.created : []), ...(Array.isArray(lj?.joined) ? lj.joined : [])];
  const leak = all.filter((c) => c.name.includes('QA回归-C3') || c.name.includes('QA回归-C1'));
  rec('C7 脏数据未创建出社交圈', leak.length === 0, `泄漏=${leak.length}（注：C2 合法圈需在 E 组清理，id=${c2.body?.id}）`);

  const fail = results.filter((r) => !r.pass).length;
  console.log(`\n== C 组回归结果：${results.length - fail}/${results.length} 通过 ==`);
  console.log(`QA_CLEANUP_ID=${c2.body?.id || ''}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常：', e); process.exit(1); });
