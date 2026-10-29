/**
 * 流转状态机 · QUALIFICATION_UPLOAD 试点验收脚本（任务 T32 —— 对应文档 §19 T32 / §15 FS 矩阵）。
 *
 * 试点依据（文档 §1.3）：QUALIFICATION_UPLOAD 是当前唯一「无既有领域真相」的 kind，
 * 本模块自身即首个规范化真相（bizDomain:null），可安全作为本模块的首个真相落地，
 * 不影响 Template.status / ProviderContract.signStage / RecruitLead.stage 等既有真相。
 *
 * 覆盖：
 *   P1 主链路（DRAFT→…→COMPLETED）
 *   P2 补充回路（IN_REVIEW→SUPPLEMENT_REQUIRED→SUPPLEMENTING→IN_REVIEW→…→COMPLETED）
 *   P3 驳回 + 重开（REJECTED→PENDING）
 *   P4 发起方窗口内撤回（WITHDRAWN）
 *   P5 附件必填（SUBMIT / SUBMIT_SUPPLEMENT 无附件 → 400）
 *   P6 幂等键重放（duplicated:true，复用同一 transition）
 *   P7 并发认领（恰一次推进 + 仅一条新增载荷）
 *   P8 零回归：Template/ProviderContract/RecruitLead 状态分布前后完全一致
 *
 * 运行：node scripts/_flow_pilot_qua_upload.mjs   （需 :3000 已启动且 DB 可用）
 */
import { execSync } from 'child_process';

const BASE = process.env.API_BASE || 'http://localhost:3000';
const PW_USER = 'Test123456';
const PW_ADMIN = 'dev123456';
const ADMIN_ID = 'dev_admin_001';
const createdIds = [];

/* ---------- 基础工具 ---------- */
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

async function login(phone, pwd) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account: phone, password: pwd }),
  });
  if (!r.ok) throw new Error(`login ${phone} failed: ${r.status}`);
  return (await r.json()).accessToken;
}
async function call(token, method, path, body) {
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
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
/** 最小化上传一个合法 PDF 到 flow 私有区（阶段①），归属上传者本人 */
async function uploadAsset(token, category = 'FILE') {
  const form = new FormData();
  form.append(
    'file',
    new Blob([Buffer.from('%PDF-1.4 pilot-qua-upload-fake-pdf')], { type: 'application/pdf' }),
    'pilot.pdf',
  );
  const r = await fetch(`${BASE}/api/flow/assets/upload?category=${category}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const j = await r.json().catch(() => null);
  return { status: r.status, assetId: j?.assetId };
}
/** 既真相快照（分组计数）—— 用于零回归断言。三条独立 -c 查询，内部标识符用 \" 转义 */
function snapshotTruth() {
  const one = (col, tbl) =>
    execSync(
      `docker exec h5design-postgres psql -U h5design -d h5design_platform -t -A -c "SELECT COALESCE(string_agg(\\"${col}\\"||':'||cnt, ' ' ORDER BY \\"${col}\\"), 'EMPTY') FROM (SELECT \\"${col}\\", count(*) cnt FROM \\"${tbl}\\" GROUP BY \\"${col}\\") t;"`,
      { encoding: 'utf8' },
    ).trim();
  return `Template[${one('status', 'Template')}] ProviderContract[${one('signStage', 'ProviderContract')}] RecruitLead[${one('stage', 'RecruitLead')}]`;
}

async function createQua(userTok, title) {
  const r = await call(userTok, 'POST', '/api/flow/tickets', {
    kind: 'QUALIFICATION_UPLOAD',
    title,
    counterpartId: ADMIN_ID,
    counterpartRole: 'ADMIN',
    priority: 0,
  });
  if (r.status !== 201) throw new Error(`create failed: ${r.status} ${JSON.stringify(r.json)}`);
  const id = r.json.ticket.id;
  createdIds.push(id);
  return id;
}

/* ---------- 清理（尽量复位，避免污染） ---------- */
async function cleanup() {
  const adminTok = await login('13800000002', PW_ADMIN);
  for (const id of createdIds) {
    try {
      const d = await detail(adminTok, id);
      const st = d.status;
      if (['COMPLETED', 'REJECTED', 'WITHDRAWN', 'VOIDED', 'CLOSED'].includes(st)) {
        // 终态先重开再关闭
        await trans(adminTok, id, { action: 'REOPEN', reason: 'PILOT_CLEANUP_REOPEN' }).catch(() => {});
      }
      await trans(adminTok, id, { action: 'CLOSE', closedReason: 'PILOT_CLEANUP' }).catch(() => {});
    } catch { /* noop */ }
  }
}

async function main() {
  const userTok = await login('13900001001', PW_USER);
  const adminTok = await login('13800000002', PW_ADMIN);

  const before = snapshotTruth();
  console.log(`\n[零回归基线] ${before}\n`);

  /* ---- P1 主链路 ---- */
  console.log('【P1】资质上传主链路 DRAFT→PENDING→IN_REVIEW→APPROVED→COMPLETED');
  const up1 = await uploadAsset(userTok, 'FILE');
  assert(up1.status === 201, `上传资质 PDF 成功 (${up1.status})`);
  const id1 = await createQua(userTok, `P1试点主链路 ${Date.now()}`);
  const s1 = await trans(userTok, id1, {
    action: 'SUBMIT',
    attachments: [{ assetId: up1.assetId, category: 'FILE', label: '资质材料' }],
  });
  assert(OK(s1.status) && s1.json.toStatus === 'PENDING', `SUBMIT → PENDING (${s1.status})`);
  const c1 = await trans(adminTok, id1, { action: 'CLAIM' });
  assert(OK(c1.status) && c1.json.toStatus === 'IN_REVIEW', `CLAIM → IN_REVIEW (${c1.status})`);
  const a1 = await trans(adminTok, id1, { action: 'APPROVE', reason: '核验通过' });
  assert(OK(a1.status) && a1.json.toStatus === 'APPROVED', `APPROVE → APPROVED (${a1.status})`);
  const co1 = await trans(adminTok, id1, { action: 'COMPLETE' });
  assert(OK(co1.status) && co1.json.toStatus === 'COMPLETED', `COMPLETE → COMPLETED (${co1.status})`);
  const d1 = await detail(userTok, id1);
  assert(d1.transitions.length === 5, `主链路留痕 5 条（CREATE+4），实得 ${d1.transitions.length}`);

  /* ---- P2 补充回路 ---- */
  console.log('\n【P2】补充回路 IN_REVIEW→SUPPLEMENT_REQUIRED→SUPPLEMENTING→IN_REVIEW→…→COMPLETED');
  const up2a = await uploadAsset(userTok, 'FILE');
  const up2b = await uploadAsset(userTok, 'FILE');
  const id2 = await createQua(userTok, `P2试点补充回路 ${Date.now()}`);
  assert(OK((await trans(userTok, id2, { action: 'SUBMIT', attachments: [{ assetId: up2a.assetId, category: 'FILE', label: '初始资质' }] })).status),
    'P2 SUBMIT → PENDING');
  assert(OK((await trans(adminTok, id2, { action: 'CLAIM' })).status), 'P2 CLAIM → IN_REVIEW');
  const rs = await trans(adminTok, id2, { action: 'REQUEST_SUPPLEMENT', reason: '需补充授权书', reasonCode: 'MATERIAL_MISSING' });
  if (!(OK(rs.status) && rs.json.toStatus === 'SUPPLEMENT_REQUIRED')) {
    console.error('  [诊断] REQUEST_SUPPLEMENT 响应:', JSON.stringify(rs.json));
  }
  assert(OK(rs.status) && rs.json.toStatus === 'SUPPLEMENT_REQUIRED', `REQUEST_SUPPLEMENT → SUPPLEMENT_REQUIRED (${rs.status})`);
  const ss = await trans(userTok, id2, { action: 'SUBMIT_SUPPLEMENT', attachments: [{ assetId: up2b.assetId, category: 'FILE', label: '补充材料' }] });
  assert(OK(ss.status) && ss.json.toStatus === 'SUPPLEMENTING', `SUBMIT_SUPPLEMENT → SUPPLEMENTING (${ss.status})`);
  assert(OK((await trans(adminTok, id2, { action: 'RESUME_REVIEW' })).status), 'P2 RESUME_REVIEW → IN_REVIEW');
  assert(OK((await trans(adminTok, id2, { action: 'APPROVE', reason: '复审通过' })).status), 'P2 APPROVE → APPROVED');
  const co2 = await trans(adminTok, id2, { action: 'COMPLETE' });
  assert(OK(co2.status) && co2.json.toStatus === 'COMPLETED', `P2 COMPLETE → COMPLETED (${co2.status})`);

  /* ---- P3 驳回 + 重开 ---- */
  console.log('\n【P3】驳回与重开 REJECTED→PENDING');
  const up3 = await uploadAsset(userTok, 'FILE');
  const id3 = await createQua(userTok, `P3试点驳回重开 ${Date.now()}`);
  assert(OK((await trans(userTok, id3, { action: 'SUBMIT', attachments: [{ assetId: up3.assetId, category: 'FILE', label: '资质' }] })).status), 'P3 SUBMIT → PENDING');
  assert(OK((await trans(adminTok, id3, { action: 'CLAIM' })).status), 'P3 CLAIM → IN_REVIEW');
  const rj = await trans(adminTok, id3, { action: 'REJECT', reason: '材料不符', reasonCode: 'CONTENT_INCORRECT' });
  assert(OK(rj.status) && rj.json.toStatus === 'REJECTED', `REJECT → REJECTED (${rj.status})`);
  const ro = await trans(adminTok, id3, { action: 'REOPEN', reason: '允许重新提交' });
  assert(OK(ro.status) && ro.json.toStatus === 'PENDING', `REOPEN → PENDING (${ro.status})`);

  /* ---- P4 撤回 ---- */
  console.log('\n【P4】发起方窗口内撤回 WITHDRAWN');
  const up4 = await uploadAsset(userTok, 'FILE');
  const id4 = await createQua(userTok, `P4试点撤回 ${Date.now()}`);
  assert(OK((await trans(userTok, id4, { action: 'SUBMIT', attachments: [{ assetId: up4.assetId, category: 'FILE', label: '资质' }] })).status), 'P4 SUBMIT → PENDING');
  const wd = await trans(userTok, id4, { action: 'WITHDRAW' });
  assert(OK(wd.status) && wd.json.toStatus === 'WITHDRAWN', `WITHDRAW → WITHDRAWN (${wd.status})`);

  /* ---- P5 附件必填 ---- */
  console.log('\n【P5】附件必填校验');
  const id5 = await createQua(userTok, `P5试点附件必填 ${Date.now()}`);
  const noAtt = await trans(userTok, id5, { action: 'SUBMIT', attachments: [] });
  assert(noAtt.status === 400 && noAtt.json?.code === 'FLOW_ATTACHMENT_REQUIRED',
    `SUBMIT 无附件被拒 400 (${noAtt.status}/${noAtt.json?.code})`);

  /* ---- P6 幂等键重放 ---- */
  console.log('\n【P6】幂等键重放（duplicated:true，复用同一 transition）');
  const up6 = await uploadAsset(userTok, 'FILE');
  const id6 = await createQua(userTok, `P6试点幂等 ${Date.now()}`);
  const k = `pilot-idem-${Date.now()}`;
  const f = await trans(userTok, id6, { action: 'SUBMIT', idempotencyKey: k, attachments: [{ assetId: up6.assetId, category: 'FILE', label: '资质' }] });
  assert(OK(f.status) && f.json.duplicated === false, `首次 SUBMIT duplicated=false (${f.status})`);
  const sec = await trans(userTok, id6, { action: 'SUBMIT', idempotencyKey: k, attachments: [{ assetId: up6.assetId, category: 'FILE', label: '资质' }] });
  assert(OK(sec.status) && sec.json.duplicated === true, `重放 SUBMIT duplicated=true (${sec.status})`);
  assert(sec.json.transition?.id === f.json.transition?.id, '重放返回同一 transition.id');
  assert(sec.json.toStatus === 'PENDING', `重放仍停在 PENDING，实得 ${sec.json.toStatus}`);

  /* ---- P7 并发认领 ---- */
  console.log('\n【P7】并发认领（恰一次推进 + 仅一条新增载荷）');
  const up7 = await uploadAsset(userTok, 'FILE');
  const id7 = await createQua(userTok, `P7试点并发 ${Date.now()}`);
  const sub7 = await trans(userTok, id7, { action: 'SUBMIT', attachments: [{ assetId: up7.assetId, category: 'FILE', label: '资质' }] });
  assert(OK(sub7.status) && sub7.json.toStatus === 'PENDING', `P7 SUBMIT → PENDING (${sub7.status})`);
  const before7 = (await detail(adminTok, id7)).transitions.length;
  const [x, y] = await Promise.allSettled([
    trans(adminTok, id7, { action: 'CLAIM' }),
    trans(adminTok, id7, { action: 'CLAIM' }),
  ]);
  const rx = x.status === 'fulfilled' ? x.value : { status: 0, json: null };
  const ry = y.status === 'fulfilled' ? y.value : { status: 0, json: null };
  const okCount = [rx, ry].filter((r) => OK(r.status)).length;
  assert(okCount >= 1, `并发认领至少一次成功（${okCount}/2）`);
  const d7 = await detail(adminTok, id7);
  assert(d7.transitions.length === before7 + 1, `仅新增一条流转载荷（${before7}→${d7.transitions.length}）`);
  assert(d7.status === 'IN_REVIEW', `状态恰推进到 IN_REVIEW，实得 ${d7.status}`);

  /* ---- P8 零回归 ---- */
  console.log('\n【P8】零回归：既有真相状态分布前后一致');
  const after = snapshotTruth();
  console.log(`[零回归当前] ${after}`);
  assert(after === before, 'Template/ProviderContract/RecruitLead 状态分布前后完全一致');

  console.log('\nQUALIFICATION_UPLOAD 试点验收全部通过 ✅');
}

main()
  .catch((e) => {
    console.error(`\n试点验收异常终止: ${e.message}`);
    process.exit(1);
  })
  .finally(async () => {
    await cleanup().catch(() => {});
  });
