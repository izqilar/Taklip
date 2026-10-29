/**
 * FS16 领域双写一致性真实夹具验收（任务遗留项）。
 *
 * 机制（apps/server/src/flow/flow-domain-sync.service.ts + flow-pipeline.service.ts domainSync 回调）：
 *   - 双写铁律：领域态更新与工单状态更新在同一事务（transition 内回调）。
 *   - 对账（§17.3）：reconcile() 只告警不自动修复。
 *   - 修复：ADMIN 手工触发 resync-domain，按工单态单向幂等回写。
 *
 * 本脚本通过真实 Template 夹具端到端验证五条路径：
 *   P1 同事务双写：SUBMIT → 工单 PENDING 且 Template.status 同步为 PENDING
 *   P2 审批同步：APPROVE → Template.status = APPROVED
 *   P3 漂移检测：注入漂移（直改 DB）→ domain-mismatches 检出 expected/actual
 *   P4 幂等重放：resync-domain 按工单态单向回写，漂移清零
 *   P5 防误伤：无双写映射的 kind（QUALIFICATION_UPLOAD）resync 显式 skipped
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
const trans = (token, id, body) => api(token, 'POST', `/api/flow/tickets/${id}/transition`, body);

async function uploadAsset(token, category = 'FILE') {
  const form = new FormData();
  form.append(
    'file',
    new Blob([Buffer.from('%PDF-1.4 fs16-domain-sync-fake-pdf')], { type: 'application/pdf' }),
    'fs16.pdf',
  );
  const r = await fetch(`${BASE}/api/flow/assets/upload?category=${category}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const j = await r.json().catch(() => null);
  return { status: r.status, assetId: j?.assetId };
}

/** 通过 stdin 传 SQL，规避 shell 双引号与大写表名冲突；多语句用分号分隔 */
function psql(sql) {
  return execSync(
    'docker exec -i h5design-postgres psql -U h5design -d h5design_platform -t -A -v ON_ERROR_STOP=1',
    { encoding: 'utf8', input: sql },
  ).trim();
}

const tplStatus = (id) => psql(`SELECT status FROM "Template" WHERE id='${id}';`);

let cleaning = false;
async function cleanup(ticketIds, tplId) {
  if (cleaning) return;
  cleaning = true;
  for (const id of ticketIds.filter(Boolean)) {
    try {
      psql(`DELETE FROM flow_transitions WHERE ticket_id='${id}';
DELETE FROM flow_participants WHERE ticket_id='${id}';
DELETE FROM flow_attachments WHERE ticket_id='${id}';
DELETE FROM flow_sign_records WHERE ticket_id='${id}';
DELETE FROM flow_tickets WHERE id='${id}';`);
    } catch (e) {
      console.error(`  [cleanup] 工单 ${id} 清理失败: ${String(e).slice(0, 120)}`);
    }
  }
  if (tplId) {
    try {
      psql(`DELETE FROM "Template" WHERE id='${tplId}';`);
    } catch (e) {
      console.error(`  [cleanup] Template ${tplId} 清理失败: ${String(e).slice(0, 120)}`);
    }
  }
}

async function main() {
  console.log('════════════════════════════════════════');
  console.log(' FS16 领域双写一致性真实夹具验收');
  console.log('════════════════════════════════════════\n');

  const adminTok = await login('13800000002');
  const spTok = await login('13800000001');
  const ticketIds = [];
  let tplId = null;

  process.on('SIGINT', () => {
    cleanup(ticketIds, tplId);
    process.exit(130);
  });
  process.on('SIGTERM', () => {
    cleanup(ticketIds, tplId);
    process.exit(143);
  });

  try {
    /* ── 夹具：真实 Template（DRAFT 起步） ── */
    tplId = `fs16_tpl_${Date.now()}`;
    psql(`INSERT INTO "Template" (id, name, category, schema, status, "createdAt", "updatedAt") VALUES ('${tplId}', 'FS16 双写夹具', 'test', '{}'::jsonb, 'DRAFT', now(), now());`);
    const st0 = tplStatus(tplId);
    ok(' 夹具就绪（Template.status=DRAFT）', st0 === 'DRAFT', `status=${st0}`);

    /* ── P1：SUBMIT 同事务双写 ── */
    console.log('【FS16-P1】SUBMIT → 工单 PENDING 且 Template.status 双写同步');
    const c1 = await create(spTok, {
      kind: 'TEMPLATE_APPROVAL',
      title: `FS16-双写-${Date.now()}`,
      bizDomain: 'template',
      bizId: tplId,
    });
    ok(' P1 建单成功（SP 发起 + bizId）', c1.status === 201, `status=${c1.status}`);
    const tid = c1.json?.ticket?.id;
    ticketIds.push(tid);

    // TEMPLATE_APPROVAL 的 SUBMIT 附件策略为 REQUIRED，先上传再携带
    const up1 = await uploadAsset(spTok, 'FILE');
    ok(' P1 附件上传成功', up1.status === 201 && !!up1.assetId, `status=${up1.status}`);

    const s1 = await trans(spTok, tid, {
      action: 'SUBMIT',
      reason: 'FS16 双写验收提交',
      attachments: [{ assetId: up1.assetId, category: 'FILE', label: 'FS16 验收材料' }],
    });
    ok(' P1 SUBMIT → PENDING', s1.status === 201 && s1.json?.toStatus === 'PENDING', `status=${s1.status} to=${s1.json?.toStatus}`);
    const st1 = tplStatus(tplId);
    ok(' P1 同事务双写 Template.status=PENDING', st1 === 'PENDING', `status=${st1}`);

    /* ── P2：APPROVE 同步领域态（先 CLAIM 进入 IN_REVIEW） ── */
    console.log('\n【FS16-P2】ADMIN CLAIM→APPROVE → Template.status=APPROVED');
    const cl = await trans(adminTok, tid, { action: 'CLAIM' });
    ok(' P2 CLAIM → IN_REVIEW', cl.status === 201 && cl.json?.toStatus === 'IN_REVIEW', `status=${cl.status} to=${cl.json?.toStatus}`);
    const a1 = await trans(adminTok, tid, { action: 'APPROVE', reason: 'FS16 审批通过' });
    ok(' P2 APPROVE → APPROVED', a1.status === 201 && a1.json?.toStatus === 'APPROVED', `status=${a1.status} to=${a1.json?.toStatus}`);
    const st2 = tplStatus(tplId);
    ok(' P2 双写 Template.status=APPROVED', st2 === 'APPROVED', `status=${st2}`);

    // 双写留痕：transition 明细应携带 domainSync 结果（bizDomain=template）
    const d2 = await detail(adminTok, tid);
    const lastTr = Array.isArray(d2.json?.transitions) ? d2.json.transitions[d2.json.transitions.length - 1] : null;
    const syncInfo = lastTr && JSON.stringify(lastTr).includes('template');
    ok(' P2 双写留痕含领域域标识', syncInfo === true, `lastTr=${JSON.stringify(lastTr).slice(0, 200)}`);

    /* ── P3：注入漂移 → 对账检出（只告警不修复） ── */
    console.log('\n【FS16-P3】注入漂移（直改 DB）→ domain-mismatches 检出');
    psql(`UPDATE "Template" SET status='REJECTED' WHERE id='${tplId}';`);
    const rec = await api(adminTok, 'GET', '/api/flow/admin/domain-mismatches');
    ok(' P3 对账端点 200', rec.status === 200, `status=${rec.status}`);
    const hit = (rec.json?.mismatches ?? []).find((m) => m.ticketId === tid);
    ok(' P3 检出本工单漂移', !!hit, `mismatches=${JSON.stringify(rec.json?.mismatches).slice(0, 300)}`);
    ok(' P3 expected/actual 正确', hit?.expected === 'APPROVED' && hit?.actual === 'REJECTED', `expected=${hit?.expected} actual=${hit?.actual}`);
    // 只告警不修复：对账后领域态保持被注入的漂移值
    const st3 = tplStatus(tplId);
    ok(' P3 对账不自动修复（REJECTED 保留）', st3 === 'REJECTED', `status=${st3}`);

    /* ── P4：resync-domain 幂等重放修复 ── */
    console.log('\n【FS16-P4】ADMIN resync-domain 按工单态单向回写');
    const rs = await api(adminTok, 'POST', `/api/flow/admin/tickets/${tid}/resync-domain`);
    ok(' P4 重放端点成功', rs.status === 201 || rs.status === 200, `status=${rs.status} body=${JSON.stringify(rs.json)}`);
    ok(' P4 重放结果 toState=APPROVED', rs.json?.toState === 'APPROVED', `json=${JSON.stringify(rs.json)}`);
    const st4 = tplStatus(tplId);
    ok(' P4 漂移已修复（APPROVED）', st4 === 'APPROVED', `status=${st4}`);
    const rec2 = await api(adminTok, 'GET', '/api/flow/admin/domain-mismatches');
    const hit2 = (rec2.json?.mismatches ?? []).find((m) => m.ticketId === tid);
    ok(' P4 对账复查漂移清零', !hit2, `hit=${JSON.stringify(hit2)}`);

    /* ── P5：防误伤——无双写映射的 kind 显式 skipped ── */
    console.log('\n【FS16-P5】QUALIFICATION_UPLOAD（本模块为真相）resync 显式 skipped');
    const c5 = await create(spTok, {
      kind: 'QUALIFICATION_UPLOAD',
      title: `FS16-防误伤-${Date.now()}`,
    });
    ok(' P5 建单成功', c5.status === 201, `status=${c5.status}`);
    const tid5 = c5.json?.ticket?.id;
    ticketIds.push(tid5);
    const rs5 = await api(adminTok, 'POST', `/api/flow/admin/tickets/${tid5}/resync-domain`);
    const skipped =
      rs5.json?.skipped === true ||
      (rs5.json && rs5.json.skipped === undefined && rs5.json.reason) ||
      rs5.status === 400;
    ok(' P5 显式 skipped（不猜映射）', skipped === true, `status=${rs5.status} body=${JSON.stringify(rs5.json)}`);
  } finally {
    await cleanup(ticketIds, tplId);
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
  console.error('FS16 验收异常:', e);
  process.exit(2);
});
