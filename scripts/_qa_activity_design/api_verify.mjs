/**
 * QA 独立验收 · C 组：服务端可靠性（清单 12-13）
 * 不信任前端，直接用 curl 级请求验证 sanitizeCollectFieldDefs 的行为。
 * 运行：node scripts/_qa_activity_design/api_verify.mjs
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

const VALID = [
  { key: 'guest_name', label: '姓名', type: 'text', kind: 'text', required: true },
  { key: 'gender', label: '性别', type: 'text', kind: 'radio', required: false, values: ['M', 'F', 'U'] },
];

async function postCircle(token, body) {
  const r = await fetch(`${BASE}/api/social-circles`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, body: j };
}

async function listCount(token) {
  const r = await fetch(`${BASE}/api/social-circles`, { headers: { Authorization: `Bearer ${token}` } });
  const j = await r.json();
  const created = Array.isArray(j?.created) ? j.created : [];
  const joined = Array.isArray(j?.joined) ? j.joined : [];
  return { created: created.length, joined: joined.length, names: [...created, ...joined].map((c) => c.name) };
}

(async () => {
  const token = await login('13900001001', 'Test123456');
  console.log('== 登录成功，开始 C 组服务端验证 ==\n');

  // ── 清单 12：脏 collectFieldDefs 必须 400 INVALID_PARAMS 且不创建 ──
  const before = await listCount(token);
  console.log(`基线：created=${before.created} joined=${before.joined}`);

  const dirtyCases = [
    {
      tag: '12a kind:slider 非法控件类型',
      defs: [...VALID, { key: 'unit', label: '单位', type: 'text', kind: 'slider', required: false }],
    },
    {
      tag: '12b key:"姓名" 非 ASCII key',
      defs: [{ key: '姓名', label: '姓名', type: 'text', kind: 'text', required: true }],
    },
    {
      tag: '12c kind:auto 缺 autoFrom',
      defs: [{ key: 'guest_title', label: '称谓', type: 'text', kind: 'auto', required: false }],
    },
    {
      tag: '12d 超过 30 项',
      defs: Array.from({ length: 31 }, (_, i) => ({ key: `f${i}`, label: `字段${i}`, type: 'text', kind: 'text', required: false })),
    },
    {
      tag: '12e 重复 key',
      defs: [{ key: 'guest_name', label: '姓名', type: 'text', kind: 'text', required: true }, { key: 'guest_name', label: '姓名2', type: 'text', kind: 'text', required: false }],
    },
  ];

  for (const c of dirtyCases) {
    const r = await postCircle(token, {
      name: `QA脏数据探测-${c.tag.slice(0, 12)}-${Date.now()}`,
      type: 'OTHER',
      visibility: 'PRIVATE',
      collectFieldDefs: c.defs,
    });
    const codeOk = r.status === 400 && (r.body?.code === 'INVALID_PARAMS' || r.body?.message?.code === 'INVALID_PARAMS' || JSON.stringify(r.body).includes('INVALID_PARAMS'));
    rec(c.tag, codeOk, `HTTP ${r.status} body=${JSON.stringify(r.body).slice(0, 160)}`);
  }

  const after = await listCount(token);
  const noLeak = after.created === before.created && after.joined === before.joined && !after.names.some((n) => n.includes('QA脏数据探测'));
  rec('12f 脏数据未创建出任何社交圈', noLeak, `created ${before.created}→${after.created}, joined ${before.joined}→${after.joined}, 含探测名=${after.names.some((n) => n.includes('QA脏数据探测'))}`);

  // 合法数据能建（对照组）
  const okCreate = await postCircle(token, {
    name: `QA合法创建-${Date.now()}`,
    type: 'OTHER',
    visibility: 'PRIVATE',
    collectFieldDefs: VALID,
  });
  const created = (okCreate.status === 200 || okCreate.status === 201) && okCreate.body?.id;
  rec('12g 合法 collectFieldDefs 可创建（对照组）', !!created, `HTTP ${okCreate.status} id=${okCreate.body?.id}`);
  const circleId = okCreate.body?.id;

  // ── 清单 13：GET 返回 collectFieldDefs；PATCH 可改 ──
  if (circleId) {
    const g = await fetch(`${BASE}/api/social-circles/${circleId}`, { headers: { Authorization: `Bearer ${token}` } });
    const gj = await g.json();
    const defs = gj?.circle?.collectFieldDefs ?? gj?.collectFieldDefs;
    const getOk = g.status === 200 && Array.isArray(defs) && defs.length === 2 && defs.some((d) => d.key === 'gender' && d.kind === 'radio');
    rec('13a GET 详情返回 collectFieldDefs', getOk, `HTTP ${g.status} collectFieldDefs=${JSON.stringify(defs).slice(0, 200)}`);

    const newDefs = [{ key: 'guest_name', label: '姓名', type: 'text', kind: 'text', required: true }, { key: 'address', label: '地址', type: 'address', kind: 'textarea', required: false }];
    const p = await fetch(`${BASE}/api/social-circles/${circleId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ collectFieldDefs: newDefs }),
    });
    const pj = await p.json().catch(() => ({}));
    const g2 = await fetch(`${BASE}/api/social-circles/${circleId}`, { headers: { Authorization: `Bearer ${token}` } });
    const gj2 = await g2.json();
    const defs2 = gj2?.circle?.collectFieldDefs ?? gj2?.collectFieldDefs;
    const patchOk = p.status === 200 && Array.isArray(defs2) && defs2.length === 2 && defs2.some((d) => d.key === 'address' && d.kind === 'textarea');
    rec('13b PATCH 可修改 collectFieldDefs', patchOk, `PATCH HTTP ${p.status} 回读=${JSON.stringify(defs2).slice(0, 200)}`);

    // PATCH 脏数据也要拒绝
    const pBad = await fetch(`${BASE}/api/social-circles/${circleId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({}),
    });
    const pBad2 = await fetch(`${BASE}/api/social-circles/${circleId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ collectFieldDefs: [{ key: 'x', label: 'x', type: 'text', kind: 'slider', required: false }] }),
    });
    const pBad2j = await pBad2.json().catch(() => ({}));
    rec('13c PATCH 脏 collectFieldDefs 也被拒', pBad2.status === 400 && JSON.stringify(pBad2j).includes('INVALID_PARAMS'), `PATCH HTTP ${pBad2.status} body=${JSON.stringify(pBad2j).slice(0, 160)}`);
  }

  const fail = results.filter((r) => !r.pass).length;
  console.log(`\n== C 组结果：${results.length - fail}/${results.length} 通过 ==`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常：', e); process.exit(1); });
