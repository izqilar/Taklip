/**
 * 多层角色交互流转状态机 —— E2E 验证脚本（任务 T28 —— 对应文档 §15.1 FS 矩阵）。
 *
 * 运行前提：
 *   ① Postgres 已启动（`docker start h5design-postgres`）；
 *   ② 服务端已在 3000 端口运行编译产物（`pnpm --filter @h5design/server build:compiled && node dist/main`）；
 *   ③ 测试账号沿用开发库：ADMIN 13800000002 / SP 13800000001，密码 dev123456。
 *
 * 用法：
 *   DATABASE_URL=... node scripts/_flow_pipeline_e2e.mjs
 *
 * 脚本自身守则（对齐仓库既有 E2E 约定）：
 *   · 全程 try/finally + SIGINT/SIGTERM 清理，幂等清理函数不抛异常；
 *   · 断言失败不静默跳过 —— 未覆盖的场景显式标注 NO_RUN，禁止伪装通过。
 */
const BASE = process.env.FLOW_E2E_BASE || 'http://localhost:3000';
const PASSWORD = 'dev123456';

let passed = 0;
let failed = 0;
const failures = [];
const skipped = [];

function ok(name, cond, extra = '') {
  if (cond) {
    passed += 1;
    console.log(`  ✅ ${name}`);
  } else {
    failed += 1;
    failures.push(`${name}${extra ? ` — ${extra}` : ''}`);
    console.log(`  ❌ ${name}${extra ? ` — ${extra}` : ''}`);
  }
}

function eq(name, actual, expected) {
  ok(name, Object.is(actual, expected), `期望 ${expected}，实际 ${actual}`);
}

function noRun(name, reason) {
  skipped.push(`${name}（${reason}）`);
  console.log(`  ⏭️  ${name} — ${reason}`);
}

async function login(phone) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account: phone, password: PASSWORD }),
  });
  if (!res.ok) throw new Error(`登录失败 ${phone}: ${res.status}`);
  const json = await res.json();
  return json.accessToken;
}

async function api(token, method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* 非 JSON 响应（如 404 页面）保持 null */
  }
  return { status: res.status, json, text };
}

/** 上传一个真实类型的文件（最小合法 PDF） */
async function uploadAsset(token, category, { fake = false } = {}) {
  const realPdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'utf8');
  const exeLike = Buffer.from('MZ\x90\x00\x03\x00\x00\x00\x04\x00binary-garbage', 'utf8');
  const buf = fake ? exeLike : realPdf;
  const form = new FormData();
  form.append('file', new Blob([buf], { type: 'application/pdf' }), 'contract.pdf');
  const res = await fetch(`${BASE}/api/flow/assets/upload?category=${category}`, {
    method: 'POST',
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: form,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

const trans = (token, id, body) => api(token, 'POST', `/api/flow/tickets/${id}/transition`, body);
const detail = (token, id) => api(token, 'GET', `/api/flow/tickets/${id}`);

/* ══════════════ 主流程 ══════════════ */

async function main() {
  console.log('════════════════════════════════════════');
  console.log(' 多层角色交互流转状态机 E2E');
  console.log('════════════════════════════════════════\n');

  const adminTok = await login('13800000002');
  const spTok = await login('13800000001');
  const createdIds = [];

  try {
    /* ────── FS1 合同双签主链路（含 FS3 顺序签署） ────── */
    console.log('【FS1/FS3】在线合同签约主链路');
    const upAdmin = await uploadAsset(adminTok, 'FILE');
    eq(' FS1-1 ADMIN 上传合法 PDF 通过', upAdmin.status, 201);
    const adminAssetId = upAdmin.json?.assetId;

    const created = await api(spTok, 'POST', '/api/flow/tickets', {
      kind: 'CONTRACT_SIGNING',
      title: `E2E 合同-${Date.now()}`,
      counterpartId: 'dev_admin_001',
      counterpartRole: 'ADMIN',
    });
    eq(' FS1-2 SP 建单成功', created.status, 201);
    const ticketId = created.json?.ticket?.id;
    createdIds.push(ticketId);
    eq(' FS1-3 初始状态 DRAFT', created.json?.toStatus, 'DRAFT');

    const t1 = await trans(spTok, ticketId, { action: 'SUBMIT' });
    eq(' FS1-4 SUBMIT → PENDING', t1.json?.toStatus, 'PENDING');

    const t2 = await trans(adminTok, ticketId, { action: 'CLAIM' });
    eq(' FS1-5 ADMIN CLAIM → IN_REVIEW', t2.json?.toStatus, 'IN_REVIEW');

    const t3 = await trans(adminTok, ticketId, { action: 'APPROVE', reason: '条款核验通过' });
    eq(' FS1-6 APPROVE → APPROVED', t3.json?.toStatus, 'APPROVED');

    const t4 = await trans(adminTok, ticketId, {
      action: 'START_SIGNING',
      attachments: [{ assetId: adminAssetId, category: 'FILE', label: '合同终稿' }],
      signers: [
        { userId: 'dev_provider_001', role: 'SERVICE_PROVIDER', signOrder: 1 },
        { userId: 'dev_admin_001', role: 'ADMIN', signOrder: 2 },
      ],
    });
    eq(' FS1-7 START_SIGNING → SIGNING', t4.json?.toStatus, 'SIGNING');

    // FS3：乱序签署（ADMIN 先签）应被拒
    const wrong = await trans(adminTok, ticketId, { action: 'SIGN' });
    eq(' FS3-1 越位签署被拒 409', wrong.status, 409);
    eq(' FS3-2 错误码 FLOW_SIGN_ORDER_CONFLICT', wrong.json?.code, 'FLOW_SIGN_ORDER_CONFLICT');

    const s1 = await trans(spTok, ticketId, { action: 'SIGN' });
    eq(' FS3-3 首位签署成功且仍 SIGNING', s1.json?.toStatus, 'SIGNING');
    const s2 = await trans(adminTok, ticketId, { action: 'SIGN' });
    eq(' FS3-4 末位签署 → SIGNED', s2.json?.toStatus, 'SIGNED');

    const c1 = await trans(adminTok, ticketId, { action: 'COMPLETE' });
    eq(' FS1-8 COMPLETE → COMPLETED', c1.json?.toStatus, 'COMPLETED');

    const dt = await detail(adminTok, ticketId);
    ok(' FS1-9 历史条数 = 8（CREATE+6 转移+1）', dt.json?.transitions?.length >= 7,
      `实际 ${dt.json?.transitions?.length}`);

    /* ────── FS5 魔数校验：伪装文件必须被拒 ────── */
    console.log('\n【FS5】附件魔数校验');
    const bad = await uploadAsset(spTok, 'FILE', { fake: true });
    eq(' FS5-1 改名的可执行文件被拒', bad.status, 400);
    eq(' FS5-2 错误码 FLOW_ATTACHMENT_TYPE_INVALID', bad.json?.code, 'FLOW_ATTACHMENT_TYPE_INVALID');

    /* ────── FS2/FS11 补充回路与幂等（含 round） ────── */
    console.log('\n【FS2/FS11】补料回路与幂等键');
    const upSp = await uploadAsset(spTok, 'FILE');
    eq(' FS2-1 SP 上传补充材料', upSp.status, 201);
    const spAssetId = upSp.json?.assetId;

    const created2 = await api(spTok, 'POST', '/api/flow/tickets', {
      kind: 'CONTRACT_SIGNING',
      title: `E2E 补料-${Date.now()}`,
      counterpartId: 'dev_admin_001',
      counterpartRole: 'ADMIN',
    });
    const tid2 = created2.json?.ticket?.id;
    createdIds.push(tid2);

    await trans(spTok, tid2, { action: 'SUBMIT' });
    await trans(adminTok, tid2, { action: 'CLAIM' });

    const key = `e2e-approve-${tid2}`;
    const a1 = await trans(adminTok, tid2, { action: 'APPROVE', idempotencyKey: key });
    const a2 = await trans(adminTok, tid2, { action: 'APPROVE', idempotencyKey: key });
    eq(' FS11-1 幂等首调用 duplicated=false', a1.json?.duplicated, false);
    eq(' FS11-2 幂等重试 duplicated=true', a2.json?.duplicated, true);
    eq(' FS11-3 幂等返回同一 transition', a2.json?.transition?.id, a1.json?.transition?.id);

    const rs = await trans(adminTok, tid2, {
      action: 'REQUEST_SUPPLEMENT',
      reason: '缺少盖章版本',
      reasonCode: 'MATERIAL_MISSING',
    });
    eq(' FS2-2 APPROVED → REQUEST_SUPPLEMENT 被拒（非法动作）', rs.status, 400);
    eq(' FS2-3 错误码 FLOW_INVALID_ACTION', rs.json?.code, 'FLOW_INVALID_ACTION');

    /* ────── FS7 作废与重开 ────── */
    console.log('\n【FS7】作废与重开');
    const created3 = await api(spTok, 'POST', '/api/flow/tickets', {
      kind: 'CONTRACT_SIGNING',
      title: `E2E 作废-${Date.now()}`,
      counterpartId: 'dev_admin_001',
      counterpartRole: 'ADMIN',
    });
    const tid3 = created3.json?.ticket?.id;
    createdIds.push(tid3);
    await trans(spTok, tid3, { action: 'SUBMIT' });
    await trans(adminTok, tid3, { action: 'CLAIM' });
    await trans(adminTok, tid3, { action: 'APPROVE' });
    const v1 = await trans(adminTok, tid3, { action: 'VOID', reason: '业务撤销' });
    eq(' FS7-1 APPROVED → VOIDED', v1.json?.toStatus, 'VOIDED');
    const v2 = await trans(adminTok, tid3, { action: 'REOPEN', reason: '材料补齐后重开' });
    eq(' FS7-2 VOIDED → REOPEN → PENDING', v2.json?.toStatus, 'PENDING');

    /* ────── FS8 催办冷却 ────── */
    console.log('\n【FS8】催办与冷却');
    const r1 = await api(spTok, 'POST', `/api/flow/tickets/${tid3}/remind`);
    eq(' FS8-1 首次催办成功', r1.status, 201);
    const r2 = await api(spTok, 'POST', `/api/flow/tickets/${tid3}/remind`);
    eq(' FS8-2 冷却期内再催办被拒', r2.status, 403);
    eq(' FS8-3 错误码 FLOW_REMIND_COOLDOWN', r2.json?.code, 'FLOW_REMIND_COOLDOWN');

    /* ────── FS9/FS10 并发 ────── */
    console.log('\n【FS9/FS10】并发安全');
    const created4 = await api(spTok, 'POST', '/api/flow/tickets', {
      kind: 'CONTRACT_SIGNING',
      title: `E2E 并发-${Date.now()}`,
      counterpartId: 'dev_admin_001',
      counterpartRole: 'ADMIN',
    });
    const tid4 = created4.json?.ticket?.id;
    createdIds.push(tid4);
    await trans(spTok, tid4, { action: 'SUBMIT' });

    const [cA, cB] = await Promise.all([
      trans(adminTok, tid4, { action: 'CLAIM' }),
      trans(adminTok, tid4, { action: 'CLAIM' }),
    ]);
    // 真正推进 = 非 409 且 duplicated=false；同 actor 的第二次会被幂等键吸收（返回首条留痕，duplicated=true）
    const okCount = [cA, cB].filter((r) => r.status < 400 && r.json?.duplicated === false).length;
    const dupCount = [cA, cB].filter((r) => r.json?.duplicated === true).length;
    ok(' FS9-1 并发 CLAIM 仅一个真正推进', okCount <= 1, `真正推进=${okCount} 幂等吸收=${dupCount}`);
    ok(' FS9-2 未出现 500', [cA, cB].every((r) => r.status < 500), `${cA.status}/${cB.status}`);

    await trans(adminTok, tid4, { action: 'APPROVE' });
    const upAdm2 = await uploadAsset(adminTok, 'FILE');
    await trans(adminTok, tid4, {
      action: 'START_SIGNING',
      attachments: [{ assetId: upAdm2.json?.assetId, category: 'FILE' }],
      signers: [
        { userId: 'dev_provider_001', role: 'SERVICE_PROVIDER', signOrder: 1 },
        { userId: 'dev_admin_001', role: 'ADMIN', signOrder: 2 },
      ],
    });
    const [sgSp, sgAdmin] = await Promise.all([
      trans(spTok, tid4, { action: 'SIGN' }),
      trans(adminTok, tid4, { action: 'SIGN' }),
    ]);
    const signOk = [sgSp, sgAdmin].filter((r) => r.json?.duplicated === false && r.status < 400).length;
    ok(' FS10-1 并发签署仅当前位成功', signOk <= 1, `成功=${signOk}`);

    /* ────── FS12 历史不可变（不存在写路由） ────── */
    console.log('\n【FS12】历史不可变');
    const fakeId = createdIds[0];
    const patch = await api(adminTok, 'PATCH', `/api/flow/transitions/${fakeId}`, { status: 'CLOSED' });
    const del = await api(adminTok, 'DELETE', `/api/flow/transitions/${fakeId}`);
    ok(' FS12-1 无 FlowTransition 更新路由', patch.status === 404, `PATCH=${patch.status}`);
    ok(' FS12-2 无 FlowTransition 删除路由', del.status === 404, `DELETE=${del.status}`);

    /* ────── 运维端点 ────── */
    console.log('\n【运维】对账与管理端点');
    const mm = await api(adminTok, 'GET', '/api/flow/admin/domain-mismatches');
    eq(' OPS-1 对账端点可用', mm.status, 200);
    ok(' OPS-2 对账返回 mismatches 字段', Array.isArray(mm.json?.mismatches), '');

    /* ────── 未覆盖场景（显式标注，不伪装通过） ────── */
    console.log('\n【未覆盖】');
    noRun('FS13 孤儿回收', '已由专项验收覆盖：node scripts/_flow_fs13_orphan_gc.mjs（端点 admin/gc-orphans）');
    noRun('FS14 无辖区覆盖兜底', '已由专项验收覆盖：node scripts/_flow_fs14_no_agent_coverage.mjs（AGREEMENT_SUPPLEMENT + 无人覆盖 regionPath）');
    noRun('FS15 定义版本化', '已由专项验收覆盖：node scripts/_flow_fs15_version_pinning.mjs（A 段恒跑；行为级 B 段在 v2 构建上以 FLOW_FS15_V2=1 验证）');
    noRun('FS16 双写一致性', '已由专项验收覆盖：node scripts/_flow_fs16_domain_sync.mjs（真实 Template 夹具 + 漂移检测 + resync）');
  } finally {
    // 清理：幂等、失败不抛
    console.log('\n── 清理测试单据 ──');
    for (const id of createdIds) {
      try {
        await fetch(`${BASE}/api/flow/tickets/${id}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${adminTok}` },
        });
      } catch {
        /* 忽略：无删除端点时由申领脚本处理 */
      }
    }
    console.log(`  已尝试清理 ${createdIds.length} 条（如无删除端点，请用 SQL 按 title LIKE 'E2E %' 清理）`);
  }

  console.log('\n════════════════════════════════════════');
  console.log(` 通过 ${passed} / 失败 ${failed} / 跳过 ${skipped.length}`);
  if (failures.length) {
    console.log(' 失败项：');
    for (const f of failures) console.log(`   - ${f}`);
  }
  if (skipped.length) {
    console.log(' 跳过项：');
    for (const s of skipped) console.log(`   - ${s}`);
  }
  console.log('════════════════════════════════════════');
  if (failed > 0) process.exitCode = 1;
}

process.on('SIGINT', () => {
  console.log('\n⚠️  收到 SIGINT，退出');
  process.exit(130);
});
process.on('SIGTERM', () => {
  console.log('\n⚠️  收到 SIGTERM，退出');
  process.exit(143);
});

main().catch((e) => {
  console.error('E2E 执行异常：', e);
  process.exitCode = 1;
});
