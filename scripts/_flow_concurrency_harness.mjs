/**
 * 流转状态机 · 并发测试 harness（任务 T29 —— 对应文档 §15.3，验收 FS9 / FS10）。
 *
 * 设计要点（与 §15.3 一致）：
 *   - 并发两条相同 / 竞争请求 → 断言「恰一真正推进 + 只留一条流转载荷」；
 *   - 复用 E2E 起手式（CONTRACT_SIGNING，避免资质 kind 的附件前置）；
 *   - 失败即非零退出，可接 CI。
 *
 * 运行：node scripts/_flow_concurrency_harness.mjs   （需 :3000 已启动且 DB 可用）
 */
const BASE = process.env.API_BASE || 'http://localhost:3000';
const MB = { 'Content-Type': 'application/json' };
const createdIds = [];

async function login(phone, pwd = 'dev123456') {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: MB,
    body: JSON.stringify({ type: 'phone', account: phone, password: pwd }),
  });
  if (!r.ok) throw new Error(`login ${phone} failed: ${r.status}`);
  return (await r.json()).accessToken;
}

async function call(token, method, path, body) {
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...MB, Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await r.json(); } catch { /* noop */ }
  return { status: r.status, json };
}

async function trans(token, id, body) {
  return call(token, 'POST', `/api/flow/tickets/${id}/transition`, body);
}
async function detail(token, id) {
  const r = await call(token, 'GET', `/api/flow/tickets/${id}`);
  if (r.status !== 200) throw new Error(`detail ${id} failed: ${r.status}`);
  return r.json;
}

function assert(cond, msg) {
  if (!cond) {
    console.error(`  ✗ FAIL: ${msg}`);
    process.exitCode = 1;
    throw new Error(msg);
  }
  console.log(`  ✓ ${msg}`);
}
/** 流转类 POST 端点统一返回 201（Nest 默认），视为成功 */
const OK = (s) => s === 200 || s === 201;

/** 最小化上传一个合法 PDF 到 flow 私有区（两阶段上传阶段①） */
async function uploadAsset(token, category = 'FILE') {
  const form = new FormData();
  form.append(
    'file',
    new Blob([Buffer.from('%PDF-1.4 fake-pdf-for-harness')], { type: 'application/pdf' }),
    'harness.pdf',
  );
  const r = await fetch(`${BASE}/api/flow/assets/upload?category=${category}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}

async function main() {
  const spTok = await login('13800000001');
  const adminTok = await login('13800000002');

  const up = await uploadAsset(adminTok, 'FILE');
  assert(up.status === 201, `上传附件成功 (${up.status})`);
  const assetId = up.json?.assetId;

  const created = await call(spTok, 'POST', '/api/flow/tickets', {
    kind: 'CONTRACT_SIGNING',
    title: `并发Harness ${Date.now()}`,
    counterpartId: 'dev_admin_001',
    counterpartRole: 'ADMIN',
  });
  assert(created.status === 201, `建单成功 (${created.status})`);
  const id = created.json.ticket.id;
  createdIds.push(id);

  const sub = await trans(spTok, id, { action: 'SUBMIT' });
  assert(OK(sub.status) && sub.json.toStatus === 'PENDING', `SUBMIT → PENDING (${sub.status})`);
  // 捕获并发操作前的流转载荷基数（建单 + SUBMIT 已写入 N 条），FS9/FS10 一律用「相对增量」断言，
  // 避免对「建单是否落初始 transition」等实现细节耦合（见 FS10 的 beforeN 写法）。
  const before9 = (await detail(adminTok, id)).transitions.length;

  console.log(`\n[FS9] 并发认领（相同 ADMIN 并发 CLAIM） ticket=${id}`);
  const [a, b] = await Promise.allSettled([
    trans(adminTok, id, { action: 'CLAIM' }),
    trans(adminTok, id, { action: 'CLAIM' }),
  ]);
  const ra = a.status === 'fulfilled' ? a.value : { status: 0, json: null };
  const rb = b.status === 'fulfilled' ? b.value : { status: 0, json: null };
  const httpOk = [ra, rb].filter((r) => OK(r.status)).length;
  const httpFail = 2 - httpOk;
  // 并发竞争下：通常「恰一成功 + 一次被拒（状态已推进或幂等命中）」。
  // 真正不变量是「只留一条【新增】流转载荷、状态恰推进一次」，两条都成功（极端竞态幂等）亦可接受。
  assert(httpOk >= 1, `至少一次认领成功（${httpOk} 成功 / ${httpFail} 被拒或幂等）`);
  const d9 = await detail(adminTok, id);
  assert(d9.transitions.length === before9 + 1, `仅新增一条流转载荷（${before9}→${d9.transitions.length}）`);
  assert(d9.status === 'IN_REVIEW', `状态恰推进到 IN_REVIEW，实得 ${d9.status}`);

  console.log(`\n[FS10] 并发签署（相同当前签署方 SP 并发 SIGN）`);
  await trans(adminTok, id, { action: 'APPROVE', reason: '条款核验通过' });
  const ss = await trans(adminTok, id, {
    action: 'START_SIGNING',
    attachments: [{ assetId, category: 'FILE', label: '合同终稿' }],
    signers: [
      { userId: 'dev_provider_001', role: 'SERVICE_PROVIDER', signOrder: 1 },
      { userId: 'dev_admin_001', role: 'ADMIN', signOrder: 2 },
    ],
  });
  assert(OK(ss.status) && ss.json.toStatus === 'SIGNING', `START_SIGNING → SIGNING (${ss.status})`);
  const before = await detail(adminTok, id);
  const beforeN = before.transitions.length;

  const [c, e] = await Promise.allSettled([
    trans(spTok, id, { action: 'SIGN' }),
    trans(spTok, id, { action: 'SIGN' }),
  ]);
  const rc = c.status === 'fulfilled' ? c.value : { status: 0, json: null };
  const re = e.status === 'fulfilled' ? e.value : { status: 0, json: null };
  const advanced = [rc, re].filter((r) => OK(r.status) && r.json && r.json.toStatus === 'SIGNING').length;
  assert(advanced === 1, `恰一次当前位签署成功（仍在 SIGNING），实得 ${advanced}`);
  const d10 = await detail(adminTok, id);
  assert(d10.transitions.length === beforeN + 1, `仅新增一条流转载荷（${beforeN}→${d10.transitions.length}）`);
  const rejected = [rc, re].filter((r) => r.status === 409).length;
  assert(rejected >= 1, `重复签署被拒（409），实得 ${rejected}`);

  console.log(`\n并发 harness 通过`);
}

main()
  .catch((e) => {
    console.error(`\nharness 异常终止: ${e.message}`);
    process.exit(1);
  })
  .finally(async () => {
    // 清理测试单据，避免污染
    try {
      const adminTok = await login('13800000002');
      for (const tid of createdIds) {
        await call(adminTok, 'POST', `/api/flow/tickets/${tid}/transition`, { action: 'CLOSE', closedReason: 'TEST_CLEANUP' })
          .catch(() => {});
      }
    } catch { /* noop */ }
  });
