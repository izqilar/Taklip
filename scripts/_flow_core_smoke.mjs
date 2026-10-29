/**
 * flow-core 共享内核 —— 不变量 CI 门禁（§15.4，对应任务 T04）。
 *
 * 验收点：
 *   1) server 端 CJS 可 require 到已编译 dist（T01 验收标准）；
 *   2) I-1~I-4 不变量零违规（§5.1）；
 *   3) 附录 B 出口动作数逐项一致（防止改动作表时静默漂移）；
 *   4) A1 死状态修复验证：SUPPLEMENTING 必须「有进项 + 有出项」；
 *   5) 各 kind 在每个启用状态下均有可用动作，且目标状态不越界；
 *   6) 非法 (状态, 动作) 组合一律被拒绝（为 §15.4 自动生成用例提供基线）。
 *
 * 用法：node scripts/_flow_core_smoke.mjs
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// 走 dist（CommonJS 产物），同时验证 T01 的「服务端可 require」约束
const CORE_PATHS = ['../packages/flow-core/dist/index.js', '@h5design/flow-core'];
let core = null;
let usedPath = null;
for (const p of CORE_PATHS) {
  try {
    core = require(p);
    usedPath = p;
    break;
  } catch {
    /* 尝试下一个入口 */
  }
}
if (!core) {
  console.error(
    '[flow-core] 无法加载 dist/index.js。请先执行：cd packages/flow-core && npm run build',
  );
  process.exit(1);
}

const {
  FLOW_STATUSES,
  FLOW_ACTIONS,
  FLOW_KINDS,
  STATUS_META,
  FLOW_DEFINITIONS,
  checkInvariants,
  exitActionCount,
  availableActions,
  resolveTargetStatus,
  actionMeta,
  attachmentPolicyFor,
  isTerminalStatus,
} = core;

let pass = 0;
let fail = 0;
const failures = [];

function ok(cond, label) {
  if (cond) {
    pass += 1;
  } else {
    fail += 1;
    failures.push(label);
    // 打印一百二十个左右字符，便于定位
    console.error(`   ✗ ${label}`);
  }
}
function eq(a, b, label) {
  ok(a === b, `${label}（期望 ${b}，实际 ${a}）`);
}

console.log(`\n[flow-core] 加载成功：${usedPath}`);

// —— 1. 规模：13 状态 / 19 动作 / 6 kind ——
console.log('\n① 注册表规模');
eq(FLOW_STATUSES.length, 13, '状态数 = 13');
eq(FLOW_ACTIONS.length, 19, '动作数 = 19');
eq(FLOW_KINDS.length, 6, 'kind 数 = 6');
eq(Object.keys(STATUS_META).length, 13, 'STATUS_META 覆盖 13 态');

// —— 2. I-1~I-4 不变量 ——
console.log('\n② 不变量 I-1~I-4');
const violations = checkInvariants();
for (const v of violations) console.error(`   ✗ [${v.code}] ${v.message}`);
eq(violations.length, 0, '不变量零违规');

// —— 3. 附录 B 出口动作数 ——
console.log('\n③ 附录 B 出口动作数');
// 以 §5.2 完整转移矩阵为权威推导（含 EXPIRE/CLOSE「任一非终态」、REOPEN「任一终态」通配符）。
// ⚠️ 下列数值与附录 B 原表有 5 处冲突，已按 §5.2 校正，详见 _flow_core_smoke 说明与文档修订。
const EXIT_COUNT = {
  DRAFT: 5,                 // EDIT / SUBMIT / WITHDRAW / EXPIRE / CLOSE
  PENDING: 5,               // CLAIM / REASSIGN / WITHDRAW / EXPIRE / CLOSE
  IN_REVIEW: 7,
  SUPPLEMENT_REQUIRED: 4,
  SUPPLEMENTING: 4,
  APPROVED: 5,              // START_SIGNING / COMPLETE / VOID / EXPIRE / CLOSE（不含 WITHDRAW）
  REJECTED: 1,
  SIGNING: 5,               // SIGN / DECLINE_SIGN / VOID / EXPIRE / CLOSE（不含 WITHDRAW）
  SIGNED: 4,                // COMPLETE / VOID / EXPIRE / CLOSE
  COMPLETED: 2,             // VOID / REOPEN（非签署 kind 依赖 REOPEN 保证 I-1）
  WITHDRAWN: 1,
  VOIDED: 1,
  CLOSED: 1,
};
for (const s of Object.keys(EXIT_COUNT)) {
  eq(exitActionCount(s), EXIT_COUNT[s], `${s} 出口动作数`);
}

// —— 4. A1：SUPPLEMENTING 不再是不可达死状态 ——
console.log('\n④ A1 死状态修复（SUPPLEMENTING 通路）');
eq(
  resolveTargetStatus('SUBMIT_SUPPLEMENT', 'SUPPLEMENT_REQUIRED'),
  'SUPPLEMENTING',
  'SUBMIT_SUPPLEMENT: SUPPLEMENT_REQUIRED → SUPPLEMENTING',
);
eq(
  resolveTargetStatus('RESUME_REVIEW', 'SUPPLEMENTING'),
  'IN_REVIEW',
  'RESUME_REVIEW: SUPPLEMENTING → IN_REVIEW',
);
ok(exitActionCount('SUPPLEMENTING') > 0, 'SUPPLEMENTING 有出项（非死状态）');

// —— 5. 关键动作的目标状态与席位 ——
console.log('\n⑤ 关键动作语义');
eq(resolveTargetStatus('SIGN', 'SIGNING'), 'SIGNING', 'SIGN 非末位自环');
eq(
  resolveTargetStatus('SIGN', 'SIGNING', { isLastSignatory: true }),
  'SIGNED',
  'SIGN 末位置 SIGNED',
);
eq(resolveTargetStatus('REASSIGN', 'IN_REVIEW'), 'IN_REVIEW', 'REASSIGN 自环保持状态');
ok(actionMeta('REQUEST_SUPPLEMENT').reasonRequired, 'REQUEST_SUPPLEMENT 原因必填');
ok(actionMeta('REJECT').reasonRequired, 'REJECT 原因必填');
ok(actionMeta('DECLINE_SIGN').reasonRequired, 'DECLINE_SIGN 原因必填');
ok(actionMeta('CLOSE').reasonRequired, 'CLOSE 原因必填');
ok(actionMeta('VOID').reasonRequired, 'VOID 原因必填');
ok(actionMeta('REOPEN').reasonRequired, 'REOPEN 原因必填');
ok(!actionMeta('APPROVE').reasonRequired, 'APPROVE 原因可选');
ok(actionMeta('EXPIRE').systemOnly === true, 'EXPIRE 仅系统触发');

// —— 6. 各 kind：启用状态均有可用动作，目标不越界 ——
console.log('\n⑥ 各 kind 可达性与可用性');
for (const kind of FLOW_KINDS) {
  const def = FLOW_DEFINITIONS[kind];
  for (const s of def.states) {
    if (isTerminalStatus(s)) continue;
    ok(
      availableActions(def, s).length > 0,
      `${kind}:${s} 至少 1 个可用动作`,
    );
  }
  // 签署域一致性
  if (def.signing) {
    ok(def.states.includes('SIGNING'), `${kind}: 签署态 SIGNING 已启用`);
    ok(def.states.includes('SIGNED'), `${kind}: 签署态 SIGNED 已启用`);
    ok(def.states.includes('VOIDED'), `${kind}: 作废态 VOIDED 已启用`);
    ok(def.actions.includes('START_SIGNING'), `${kind}: 含 START_SIGNING`);
  } else {
    ok(!def.states.includes('SIGNING'), `${kind}: 非签署 kind 不启用 SIGNING`);
  }
  // 非签署 kind 的 COMPLETED 必须可 REOPEN（否则终态无出口 → I-1 违规）
  ok(availableActions(def, 'COMPLETED').includes('REOPEN'), `${kind}: COMPLETED 可 REOPEN`);
}

// —— 7. 附件策略 ——
console.log('\n⑦ 附件策略（requireAttachmentOn）');
eq(
  attachmentPolicyFor(FLOW_DEFINITIONS.QUALIFICATION_UPLOAD, 'SUBMIT_SUPPLEMENT'),
  'REQUIRED',
  'QUALIFICATION_UPLOAD: SUBMIT_SUPPLEMENT 必须带附件',
);
eq(
  attachmentPolicyFor(FLOW_DEFINITIONS.CONTRACT_SIGNING, 'START_SIGNING'),
  'REQUIRED',
  'CONTRACT_SIGNING: START_SIGNING 必须带合同终稿',
);

// —— 8. 非法组合基线：CREATE 不可在非 null 状态触发；APPROVE 不可在 DRAFT 触发 ——
console.log('\n⑧ 非法组合拒绝');
ok(!actionMeta('CREATE').from, 'CREATE 无源状态');
ok(!availableActions(FLOW_DEFINITIONS.TEMPLATE_APPROVAL, 'DRAFT').includes('APPROVE'),
  'DRAFT 不可 APPROVE');
ok(!availableActions(FLOW_DEFINITIONS.TEMPLATE_APPROVAL, 'DRAFT').includes('SIGN'),
  '非签署 kind 无 SIGN');

// —— 结果 ——
console.log(`\n${'='.repeat(64)}`);
if (fail === 0) {
  console.log(`✅ flow-core CI 门禁全绿：${pass} 项断言通过，0 失败`);
} else {
  console.log(`❌ flow-core CI 门禁失败：${pass} 通过 / ${fail} 失败`);
  for (const f of failures) console.log(`   - ${f}`);
}
console.log('='.repeat(64));

process.exitCode = fail === 0 ? 0 : 1;
