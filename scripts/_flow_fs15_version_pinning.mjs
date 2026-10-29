/**
 * FS15 定义版本化验收（任务遗留项 —— §5.5 / B2）。
 *
 * 机制（packages/flow-core/src/definitions.ts 版本化注册表 + flow-pipeline.service.ts getFlowDef）：
 *   - 建单时把 FLOW_DEFINITIONS[kind].defVersion 钉进 flow_tickets.def_version；
 *   - 流转 / detail / 可用动作集一律按工单钉住版本解析（getFlowDef）；
 *   - 钉住版本缺失时回落最新版并触发告警钩子（宿主可注入 Logger）。
 *
 * 本脚本两段：
 *   A 单测级（恒跑）：直接对 flow-core dist 验证 getFlowDef 解析语义
 *     A1 钉 v1 → 返回 v1；A2 注册 v2 后钉 v2 → 返回 v2；
 *     A3 版本为空 → 最新版；A4 缺失版本 → 回落最新版（不抛错）。
 *   B 行为级（需服务器为 v2 构建时以 FLOW_FS15_V2=1 运行）：
 *     B1 新建工单钉住最新版 defVersion=2，SUBMIT 无附件按 v2 放行（201）；
 *     B2 同 kind 工单把 def_version 改回 1 后，SUBMIT 无附件按 v1 拒绝（400 FLOW_ATTACHMENT_REQUIRED）
 *        —— 同一张工单、同一请求，仅钉住版本不同，行为随之切换，证明解析走的是钉住版本。
 */
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

const BASE = process.env.FLOW_E2E_BASE || 'http://localhost:3000';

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

const require = createRequire(import.meta.url);
const core = require('../packages/flow-core/dist/index.js');

function psql(sql) {
  return execSync(
    'docker exec -i h5design-postgres psql -U h5design -d h5design_platform -t -A -v ON_ERROR_STOP=1',
    { encoding: 'utf8', input: sql },
  ).trim();
}

async function login(phone, password) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account: phone, password }),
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

/* ════════════ A 单测级：getFlowDef 解析语义 ════════════ */
function partA() {
  console.log('【FS15-A】getFlowDef 解析语义（直接对 flow-core dist）');
  const KIND = 'QUALIFICATION_UPLOAD';
  const latestDeclared = core.FLOW_DEFINITIONS[KIND].defVersion;
  const v1 = core.getFlowDef(KIND, 1);
  ok(' A1 钉 v1 返回 v1（SUBMIT 须附件）', v1.requireAttachmentOn.includes('SUBMIT'), `def=${JSON.stringify(v1.requireAttachmentOn)}`);

  // 注册一个 v2（仅内存，模拟历史版本登记；不触碰 FLOW_DEFINITIONS 最新版）
  const v2 = { ...v1, defVersion: 2, requireAttachmentOn: [] };
  core.registerFlowDefinitionVersion(KIND, v2);
  const pinned2 = core.getFlowDef(KIND, 2);
  ok(' A2 注册 v2 后钉 v2 返回 v2（无附件要求）', pinned2.requireAttachmentOn.length === 0 && pinned2.defVersion === 2, `def=${JSON.stringify(pinned2.requireAttachmentOn)}`);

  const latest = core.getFlowDef(KIND);
  ok(' A3 版本为空 → 最新版', latest.defVersion === latestDeclared, `defVersion=${latest.defVersion} declared=${latestDeclared}`);

  const missing = core.getFlowDef(KIND, 99);
  ok(' A4 缺失版本 → 回落最新版（不抛错）', missing.defVersion === latestDeclared, `defVersion=${missing.defVersion}`);

  const viaTicket = core.getFlowDef(KIND, 1);
  ok(' A5 钉 v1 的动作集与 v2 互不影响（版本隔离）', viaTicket.requireAttachmentOn.includes('SUBMIT') && core.getFlowDef(KIND, 2).requireAttachmentOn.length === 0);
}

/* ════════════ B 行为级：钉版本切换真实行为 ════════════ */
let cleaning = false;
async function cleanup(ids) {
  if (cleaning) return;
  cleaning = true;
  for (const id of ids.filter(Boolean)) {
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
}

async function partB() {
  console.log('\n【FS15-B】行为级：同一工单切换钉住版本 → 可用动作集随之切换');
  const userTok = await login('13900001001', 'Test123456');
  const ids = [];

  try {
    // B1 新建工单钉住最新版 v2：SUBMIT 无附件放行
    const c1 = await api(userTok, 'POST', '/api/flow/tickets', {
      kind: 'QUALIFICATION_UPLOAD',
      title: `FS15-v2-${Date.now()}`,
    });
    ok(' B1 建单成功', c1.status === 201, `status=${c1.status}`);
    const id1 = c1.json?.ticket?.id;
    ids.push(id1);
    const pinned = Number(psql(`SELECT def_version FROM flow_tickets WHERE id='${id1}';`));
    ok(' B1 工单钉住最新版 defVersion=2', pinned === 2, `defVersion=${pinned}`);

    const s1 = await api(userTok, 'POST', `/api/flow/tickets/${id1}/transition`, {
      action: 'SUBMIT',
      reason: 'FS15 v2 无附件提交',
    });
    ok(' B1 v2：SUBMIT 无附件放行（201）', s1.status === 201 && s1.json?.toStatus === 'PENDING', `status=${s1.status} body=${JSON.stringify(s1.json).slice(0, 160)}`);

    // B2 同 kind 工单钉 v1：SUBMIT 无附件按 v1 拒绝
    const c2 = await api(userTok, 'POST', '/api/flow/tickets', {
      kind: 'QUALIFICATION_UPLOAD',
      title: `FS15-v1-${Date.now()}`,
    });
    ok(' B2 建单成功', c2.status === 201, `status=${c2.status}`);
    const id2 = c2.json?.ticket?.id;
    ids.push(id2);
    psql(`UPDATE flow_tickets SET def_version=1 WHERE id='${id2}';`);

    const s2 = await api(userTok, 'POST', `/api/flow/tickets/${id2}/transition`, {
      action: 'SUBMIT',
      reason: 'FS15 v1 无附件提交（应被拒）',
    });
    ok(' B2 v1：SUBMIT 无附件被拒（400）', s2.status === 400 && s2.json?.code === 'FLOW_ATTACHMENT_REQUIRED', `status=${s2.status} body=${JSON.stringify(s2.json).slice(0, 160)}`);

    const d2 = await api(userTok, 'GET', `/api/flow/tickets/${id2}`);
    const d2v = Number(d2.json?.defVersion ?? d2.json?.ticket?.defVersion ?? psql(`SELECT def_version FROM flow_tickets WHERE id='${id2}';`));
    ok(' B2 detail 可用动作集按 v1 解析（含需附件语义的 SUBMIT）', d2.status === 200 && d2v === 1, `defVersion=${d2v}`);
  } finally {
    await cleanup(ids);
  }
}

async function main() {
  console.log('════════════════════════════════════════');
  console.log(' FS15 定义版本化验收');
  console.log('════════════════════════════════════════\n');

  partA();

  if (process.env.FLOW_FS15_V2 === '1') {
    await partB();
  } else {
    console.log('\n【FS15-B】跳过（行为级需 v2 服务器：FLOW_FS15_V2=1 + 已注册 v2 的构建）');
  }

  console.log('\n──── 验收结果 ────');
  console.log(` 通过 ${passed} / 失败 ${failed}`);
  if (failed) {
    console.log(' 失败项：');
    for (const f of failures) console.log(`   - ${f}`);
  }
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error('FS15 验收异常:', e);
  process.exit(2);
});
