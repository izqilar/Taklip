/**
 * FS14 常态化：辖区覆盖兜底「重扫」验收（遗留项）。
 *
 * 背景：建单时若受理方含 AGENT 但辖区无覆盖会当场升级 ADMIN（FS14 已验收）。
 * 但「建单时有覆盖、之后代理商被停用 / 辖区重划」的工单会悬在 counterpartRole=AGENT
 * 却永远无人可认领。本脚本验收新增的定时重扫（flow-timeout.service.ts:rescanCoverage +
 * POST /api/flow/admin/rescan-coverage）：
 *
 *   P1 未带旗标且已无覆盖的 AGENT 受理工单 → 升级 ADMIN + 打 NO_AGENT_COVERAGE
 *   P2 已带 NO_AGENT_COVERAGE 旗标的工单 → 幂等跳过（不重复动作）
 *   P3 指标 agent_coverage_escalated_total 增量正确
 *
 * 验证方式：直接落盘两条 fixture 工单（counterpartRole=AGENT, regionPath=99/9999 无覆盖），
 * 跑 rescan 端点，断言状态变化与指标增量，最后清理。
 */
import { execSync } from 'node:child_process';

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

function psql(sql) {
  return execSync(
    'docker exec -i h5design-postgres psql -U h5design -d h5design_platform -t -A -v ON_ERROR_STOP=1',
    { input: sql, encoding: 'utf8' },
  );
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

const ID_A = `fs14b_a_${Date.now()}`;
const ID_B = `fs14b_b_${Date.now()}`;
const CODE_A = `FL-TEST-FS14B-A-${Date.now()}`;
const CODE_B = `FL-TEST-FS14B-B-${Date.now()}`;

async function main() {
  console.log('══════════════════════════════════════════════');
  console.log(' FS14 常态化：辖区覆盖兜底重扫验收');
  console.log('══════════════════════════════════════════════\n');

  const adminTok = await login('13800000002');

  try {
    /* ── 落盘两条 fixture 工单（counterpartRole=AGENT, regionPath 无覆盖）── */
    console.log('【准备】直接落盘两条 counterpartRole=AGENT 的 fixture 工单');
    psql(`INSERT INTO flow_tickets
      (id, code, kind, status, def_version, version, title, initiator_id, initiator_role, counterpart_role, region_path, risk_flags, stage_entered_at, created_at, updated_at)
      VALUES
      ('${ID_A}', '${CODE_A}', 'AGREEMENT_SUPPLEMENT', 'PENDING', 1, 1, 'FS14B-A 无覆盖未打标', 'usr_fs14b_seed', 'ADMIN', 'AGENT', '99/9999', '{}', now(), now(), now()),
      ('${ID_B}', '${CODE_B}', 'AGREEMENT_SUPPLEMENT', 'PENDING', 1, 1, 'FS14B-B 已打标', 'usr_fs14b_seed', 'ADMIN', 'AGENT', '99/9999', '{"NO_AGENT_COVERAGE"}', now(), now(), now());`);
    console.log('  ✅ fixture 落盘完成');

    // 断言初始状态
    const beforeA = await api(adminTok, 'GET', `/api/flow/tickets/${ID_A}`);
    ok(' P0-A 初始 counterpartRole=AGENT', beforeA.json?.counterpartRole === 'AGENT', `role=${beforeA.json?.counterpartRole}`);
    ok(' P0-A 初始无旗标', (beforeA.json?.riskFlags ?? []).length === 0, `flags=${JSON.stringify(beforeA.json?.riskFlags)}`);

    const beforeB = await api(adminTok, 'GET', `/api/flow/tickets/${ID_B}`);
    ok(' P0-B 初始已带 NO_AGENT_COVERAGE', (beforeB.json?.riskFlags ?? []).includes('NO_AGENT_COVERAGE'), `flags=${JSON.stringify(beforeB.json?.riskFlags)}`);

    /* ── 读取重扫前指标 ── */
    const mBefore = await api(adminTok, 'GET', '/api/flow/admin/flow-metrics');
    const escalatedBefore = mBefore.json?.agentCoverageEscalatedTotal ?? 0;

    /* ── P1：触发重扫 ── */
    console.log('\n【FS14b】调用 POST /api/flow/admin/rescan-coverage');
    const rescan = await api(adminTok, 'POST', '/api/flow/admin/rescan-coverage');
    ok(' 重扫端点返回 201', rescan.status === 201, `status=${rescan.status}`);
    ok(' 重扫升级计数 escalated>=1', (rescan.json?.escalated ?? 0) >= 1, `escalated=${rescan.json?.escalated}`);

    /* ── P1 断言：A 被升级 + 打标 ── */
    const afterA = await api(adminTok, 'GET', `/api/flow/tickets/${ID_A}`);
    ok(' P1-A 升级为 ADMIN', afterA.json?.counterpartRole === 'ADMIN', `role=${afterA.json?.counterpartRole}`);
    ok(' P1-A 打 NO_AGENT_COVERAGE', (afterA.json?.riskFlags ?? []).includes('NO_AGENT_COVERAGE'), `flags=${JSON.stringify(afterA.json?.riskFlags)}`);

    /* ── P2 断言：B 幂等跳过（仍 AGENT + 旗标不变）── */
    const afterB = await api(adminTok, 'GET', `/api/flow/tickets/${ID_B}`);
    ok(' P2-B 仍 AGENT（未被二次升级）', afterB.json?.counterpartRole === 'AGENT', `role=${afterB.json?.counterpartRole}`);
    ok(' P2-B 旗标保持', (afterB.json?.riskFlags ?? []).includes('NO_AGENT_COVERAGE'), `flags=${JSON.stringify(afterB.json?.riskFlags)}`);

    /* ── P3 指标增量 ── */
    const mAfter = await api(adminTok, 'GET', '/api/flow/admin/flow-metrics');
    const escalatedAfter = mAfter.json?.agentCoverageEscalatedTotal ?? 0;
    ok(' P3 指标 agent_coverage_escalated_total 增量=1', escalatedAfter - escalatedBefore === 1, `before=${escalatedBefore} after=${escalatedAfter}`);

    /* ── P4 幂等：再次重扫不应重复升级 A（已带旗标跳过）── */
    console.log('\n【FS14b-P4】二次重扫幂等');
    const rescan2 = await api(adminTok, 'POST', '/api/flow/admin/rescan-coverage');
    const escalated2 = rescan2.json?.escalated ?? 0;
    ok(' P4 二次重扫 escalated=0（全部已带旗标跳过）', escalated2 === 0, `escalated=${escalated2}`);
  } finally {
    console.log('\n──── 清理 fixture ────');
    try {
      psql(`DELETE FROM flow_tickets WHERE id IN ('${ID_A}', '${ID_B}');`);
      console.log('  ✅ fixture 已清理');
    } catch (e) {
      console.log(`  ⚠️ 清理失败（请手动删除 ${ID_A}/${ID_B}）: ${e.message}`);
    }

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
  console.error('FS14b 验收异常:', e);
  process.exit(2);
});
