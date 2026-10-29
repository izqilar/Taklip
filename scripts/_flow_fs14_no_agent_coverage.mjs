/**
 * FS14 无辖区覆盖兜底验收（任务遗留项）。
 *
 * 机制（apps/server/src/flow/flow-pipeline.service.ts:174 + region-guard.ts:48）：
 *   建单时若 kind 的 counterpartRole 含 AGENT，且该 regionPath 无在册 ACTIVE 代理商覆盖，
 *   则受理方角色升级为 ADMIN，并打 riskFlags=['NO_AGENT_COVERAGE']。
 *
 * 本脚本通过 HTTP 端到端验证三条路径：
 *   P1 无覆盖：AGREEMENT_SUPPLEMENT（counterpartRole 含 AGENT） + 无人覆盖 regionPath → 升级 ADMIN + 打旗标
 *   P2 有覆盖：同 kind + 命中 test_agent_x(65/6501) 辖区 → 不升级 + 无旗标
 *   P3 对照：QUALIFICATION_UPLOAD（counterpartRole 不含 AGENT）→ 即使不设 regionPath 也不误打旗标
 */
const BASE = process.env.FLOW_E2E_BASE || 'http://localhost:3000';
const PASSWORD = 'dev123456';

let passed = 0;
let failed = 0;
const failures = [];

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

async function login(phone) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account: phone, password: PASSWORD }),
  });
  if (!res.ok) throw new Error(`登录失败 ${phone}: ${res.status}`);
  return (await res.json()).accessToken;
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
    /* ignore */
  }
  return { status: res.status, json, text };
}

const create = (token, body) => api(token, 'POST', '/api/flow/tickets', body);
const detail = (token, id) => api(token, 'GET', `/api/flow/tickets/${id}`);

async function main() {
  console.log('════════════════════════════════════════');
  console.log(' FS14 无辖区覆盖兜底验收');
  console.log('════════════════════════════════════════\n');

  const adminTok = await login('13800000002');
  const spTok = await login('13800000001');
  const created = [];

  try {
    /* ── P1：无覆盖 → 升级 ADMIN + 打旗标 ── */
    console.log('【FS14-P1】AGREEMENT_SUPPLEMENT + 无人覆盖 regionPath');
    const c1 = await create(adminTok, {
      kind: 'AGREEMENT_SUPPLEMENT',
      title: `FS14-无覆盖-${Date.now()}`,
      regionPath: '99/9999',
    });
    ok(' P1 建单成功', c1.status === 201, `status=${c1.status}`);
    const id1 = c1.json?.ticket?.id;
    created.push(id1);
    const d1 = await detail(adminTok, id1);
    const t1 = d1.json;
    ok(' P1 受理方升级为 ADMIN', t1?.counterpartRole === 'ADMIN', `role=${t1?.counterpartRole}`);
    ok(
      ' P1 打 NO_AGENT_COVERAGE 旗标',
      Array.isArray(t1?.riskFlags) && t1.riskFlags.includes('NO_AGENT_COVERAGE'),
      `flags=${JSON.stringify(t1?.riskFlags)}`,
    );

    /* ── P2：有覆盖 → 不升级 + 无旗标 ── */
    console.log('\n【FS14-P2】AGREEMENT_SUPPLEMENT + 命中 65/6501 辖区');
    const c2 = await create(adminTok, {
      kind: 'AGREEMENT_SUPPLEMENT',
      title: `FS14-有覆盖-${Date.now()}`,
      regionPath: '65/6501',
    });
    ok(' P2 建单成功', c2.status === 201, `status=${c2.status}`);
    const id2 = c2.json?.ticket?.id;
    created.push(id2);
    const d2 = await detail(adminTok, id2);
    const t2 = d2.json;
    ok(
      ' P2 受理方未升级（非 ADMIN 兜底）',
      t2?.counterpartRole !== 'ADMIN',
      `role=${t2?.counterpartRole}`,
    );
    ok(
      ' P2 无风险旗标',
      Array.isArray(t2?.riskFlags) && t2.riskFlags.length === 0,
      `flags=${JSON.stringify(t2?.riskFlags)}`,
    );

    /* ── P3：对照 kind（counterpartRole 不含 AGENT，由 SP 发起）→ 误打旗标防护 ── */
    console.log('\n【FS14-P3】TEMPLATE_APPROVAL（受理方纯 ADMIN，SP 发起）对照');
    const c3 = await create(spTok, {
      kind: 'TEMPLATE_APPROVAL',
      title: `FS14-对照-${Date.now()}`,
    });
    ok(' P3 建单成功', c3.status === 201, `status=${c3.status}`);
    const id3 = c3.json?.ticket?.id;
    created.push(id3);
    const d3 = await detail(spTok, id3);
    const t3 = d3.json;
    ok(' P3 受理方为 ADMIN', t3?.counterpartRole === 'ADMIN', `role=${t3?.counterpartRole}`);
    ok(
      ' P3 不误打 NO_AGENT_COVERAGE',
      Array.isArray(t3?.riskFlags) && !t3.riskFlags.includes('NO_AGENT_COVERAGE'),
      `flags=${JSON.stringify(t3?.riskFlags)}`,
    );
  } finally {
    console.log('\n──── 验收结果 ────');
    console.log(` 通过 ${passed} / 失败 ${failed}`);
    if (failed) {
      console.log(' 失败项：');
      for (const f of failures) console.log(`   - ${f}`);
    }
  }

  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error('FS14 验收异常:', e);
  process.exit(2);
});
