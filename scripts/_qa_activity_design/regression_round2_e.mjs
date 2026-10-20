/**
 * QA 回归轮 · E 组：清理本轮回归产生的 QA 测试社交圈 + 数据完整性核对
 * 清理对象（本轮 A/B/C/D 组新建，共 7 个）：
 *   cmvfh0dso00047lyr51u6g1aa  C2 合法创建圈（API）
 *   cmvfh3re400077lyr13r2hly2  A 组 web 提交圈
 *   cmvfh3zb6000a7lyrx5g5wyn5  A 组 admin 提交圈（ADMIN 名下）
 *   cmvfh9zzc000d7lyrz2m707l2  B 组超级管理员模式提交圈（subject 模式）
 *   cmvfhcd3e000g7lyr11xg09jm  D 组空白创建圈
 *   cmvfhcd4s000j7lyra69me28u  D 组既有圈重组圈
 *   cmvfhcd5a000m7lyri1s2b208  D 组名单导入圈
 * 运行：node scripts/_qa_activity_design/regression_round2_e.mjs
 */
const BASE = 'http://localhost:3000';

const results = [];
function rec(id, pass, observed) {
  results.push({ id, pass, observed });
  console.log(`${pass ? 'PASS' : 'FAIL'} [${id}] ${observed}`);
}

async function login(phone, password) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account: phone, password }),
  });
  if (!r.ok) throw new Error(`login ${phone} failed ${r.status}`);
  const j = await r.json();
  return j.accessToken;
}

async function listCircles(token, subject) {
  const url = subject ? `${BASE}/api/social-circles?subject=${encodeURIComponent(subject)}` : `${BASE}/api/social-circles`;
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const j = await r.json();
  return [...(Array.isArray(j?.created) ? j.created : []), ...(Array.isArray(j?.joined) ? j.joined : [])];
}

async function del(token, id, subject) {
  const url = subject ? `${BASE}/api/social-circles/${id}?subject=${encodeURIComponent(subject)}` : `${BASE}/api/social-circles/${id}`;
  const r = await fetch(url, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

(async () => {
  const userToken = await login('13900001001', 'Test123456');
  const adminToken = await login('13800000002', 'dev123456');

  // ── 基线快照（删除前） ──
  const before = await listCircles(userToken);
  const beforeAdmin = await listCircles(adminToken);
  console.log(`[基线] USER 13900001001 可见圈 ${before.length} 个；ADMIN 可见圈 ${beforeAdmin.length} 个`);
  const userReal = before.filter((c) => !/QA|E2E|回归/.test(c.name));
  console.log(`[基线] 其中非 QA（用户既有）圈 ${userReal.length} 个：${userReal.map((c) => `${c.name}(${c.id})`).join(' / ') || '无'}`);

  // ── 软删（USER 名下 6 个 + ADMIN 名下 1 个） ──
  const targets = [
    { id: 'cmvfh0dso00047lyr51u6g1aa', token: userToken, tag: 'C2 合法创建圈' },
    { id: 'cmvfh3re400077lyr13r2hly2', token: userToken, tag: 'A 组 web 提交圈' },
    { id: 'cmvfh9zzc000d7lyrz2m707l2', token: userToken, subject: 'test_user_alice', tag: 'B 组 supermode 提交圈（subject 模式）' },
    { id: 'cmvfhcd3e000g7lyr11xg09jm', token: userToken, tag: 'D 组空白创建圈' },
    { id: 'cmvfhcd4s000j7lyra69me28u', token: userToken, tag: 'D 组重组圈' },
    { id: 'cmvfhcd5a000m7lyri1s2b208', token: userToken, tag: 'D 组导入圈' },
    { id: 'cmvfh3zb6000a7lyrx5g5wyn5', token: adminToken, tag: 'A 组 admin 提交圈（ADMIN 名下）' },
  ];

  const cleaned = [];
  for (const t of targets) {
    const r = await del(t.token, t.id, t.subject);
    const ok = r.status === 200 || r.status === 204;
    rec(`E-删 ${t.tag} ${t.id}`, ok, `HTTP ${r.status} body=${JSON.stringify(r.body).slice(0, 120)}`);
    if (ok) cleaned.push(t.id);
  }

  // ── 删后验证 1：USER 列表回到基线（差的正好是这 6 个） ──
  const after = await listCircles(userToken);
  const beforeIds = new Set(before.map((c) => c.id));
  const afterIds = new Set(after.map((c) => c.id));
  const userTargetIds = targets.filter((t) => t.token === userToken).map((t) => t.id);
  const disappeared = userTargetIds.filter((id) => beforeIds.has(id) && !afterIds.has(id));
  const unexpectedGone = [...beforeIds].filter((id) => !afterIds.has(id) && !userTargetIds.includes(id));
  const unexpectedNew = [...afterIds].filter((id) => !beforeIds.has(id));
  rec(
    'E1 USER 列表差集 = 本轮 6 个 QA 圈（无多删无漏删）',
    disappeared.length === userTargetIds.length && unexpectedGone.length === 0 && unexpectedNew.length === 0,
    `删除前 ${before.length} → 删除后 ${after.length}；消失=${JSON.stringify(disappeared)}；意外消失=${JSON.stringify(unexpectedGone)}；意外新增=${JSON.stringify(unexpectedNew)}`,
  );

  // ── 删后验证 2：ADMIN 名下圈也清掉 ──
  const afterAdmin = await listCircles(adminToken);
  const adminGone = !afterAdmin.some((c) => c.id === 'cmvfh3zb6000a7lyrx5g5wyn5');
  rec('E2 ADMIN 名下 QA 圈已清除', adminGone, `ADMIN 可见圈 ${beforeAdmin.length} → ${afterAdmin.length}`);

  // ── 删后验证 3：软删后 GET 不再返回（404/410/400） ──
  let goneCount = 0;
  for (const t of targets) {
    const g = await fetch(`${BASE}/api/social-circles/${t.id}`, { headers: { Authorization: `Bearer ${t.token}` } });
    if (g.status === 404 || g.status === 410 || g.status === 400) goneCount++;
    else console.log(`  [注意] ${t.id} GET 返回 ${g.status}`);
  }
  rec('E3 软删后详情接口均不可见', goneCount === targets.length, `${goneCount}/${targets.length} 个返回 404/410/400`);

  // ── 删后验证 4：用户既有圈逐个可访问且内容未变 ──
  const userRealAfter = after.filter((c) => !/QA|E2E|回归/.test(c.name));
  const sameNames = userReal.length === userRealAfter.length && userReal.every((c) => userRealAfter.some((a) => a.id === c.id && a.name === c.name));
  rec('E4 用户既有圈数量与名称逐一一致（未被触碰）', sameNames, `既有圈 ${userReal.length} → ${userRealAfter.length}：${userRealAfter.map((c) => c.name).join(' / ') || '无'}`);

  // ── 删后验证 5：本轮新建圈名称全部消失 ──
  const leftover = after.filter((c) => /QA回归R2|QA回归-BUG|QA回归-C2/.test(c.name));
  rec('E5 无本轮 QA 圈残留', leftover.length === 0, `残留=${JSON.stringify(leftover.map((c) => c.name))}`);

  console.log(`\n[清理清单] 本轮共软删 ${cleaned.length} 个圈：`);
  for (const t of targets) console.log(`  - ${t.id}  ${t.tag}`);
  console.log('[完整性] 删除前 USER 非 QA 圈 %d 个 → 删除后 %d 个；名单/项目/渲染记录未做任何删除或修改。', userReal.length, userRealAfter.length);

  const fail = results.filter((r) => !r.pass).length;
  console.log(`\n== E 组清理结果：${results.length - fail}/${results.length} 通过 ==`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常：', e); process.exit(1); });
