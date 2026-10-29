/**
 * 分账数值回归：验证「默认开关关闭 + agentRate=0」与旧硬编码 10% 逐订单数值完全一致。
 *
 * 这是 P1 的核心不变量（立项方案 R1 / G4 / G5）：未开启 FEATURE_AGENT_SPLIT 时，
 * 代理商分账额恒为 0，服务商实得 = 金额 - 平台抽成(round(10%))，与旧逻辑逐分一致。
 *
 * 纯函数复刻，不依赖 DB / Nest，可独立运行：
 *   node scripts/_split_regression.mjs
 */
function legacySplit(amount) {
  // 旧硬编码逻辑：平台抽 10%，服务商拿 remainder
  const platformFee = Math.round((amount * 10) / 100);
  const designerIncome = amount - platformFee;
  return { platformFee, designerIncome, agentIncome: 0 };
}

function newSplit(amount, { splitEnabled, platformRate, agentRate }) {
  const platformFee = Math.round((amount * platformRate) / 100);
  const agentIncome =
    splitEnabled ? Math.round((amount * agentRate) / 100) : 0;
  const providerIncome = amount - platformFee - agentIncome;
  return { platformFee, providerIncome, agentIncome };
}

let failures = 0;
const check = (cond, msg) => {
  if (!cond) {
    failures += 1;
    console.error('  ✗ FAIL:', msg);
  }
};

// 默认配置（兜底）：platformRate=10, agentRate=0，开关关
const DEFAULT_CFG = { platformRate: 10, agentRate: 0, splitEnabled: false };

console.log('[1] 默认配置（开关关 / agentRate=0）逐单等效旧 10% 硬编码');
const edgeAmounts = [1, 9, 10, 11, 19, 20, 33, 99, 100, 199, 299, 999, 1000, 1999, 1234, 5678, 9999];
for (const amount of edgeAmounts) {
  const legacy = legacySplit(amount);
  const next = newSplit(amount, DEFAULT_CFG);
  check(next.agentIncome === 0, `amount=${amount} agentIncome 应为 0`);
  check(next.providerIncome === legacy.designerIncome, `amount=${amount} 服务商实得不一致`);
  check(next.platformFee === legacy.platformFee, `amount=${amount} 平台抽成不一致`);
}

console.log('[2] 批量扫描 1..10000 整数金额，断言 providerIncome === legacy designerIncome');
let scanned = 0;
for (let amount = 1; amount <= 10000; amount += 1) {
  const legacy = legacySplit(amount);
  const next = newSplit(amount, DEFAULT_CFG);
  check(next.providerIncome === legacy.designerIncome, `amount=${amount} 不一致`);
  scanned += 1;
}
console.log(`    扫描 ${scanned} 个金额样本，失败 ${failures}`);

console.log('[3] 反例自检：开关开 + agentRate=5 时分账确实发生（保证脚本真在测分账）');
const on = newSplit(1000, { platformRate: 10, agentRate: 5, splitEnabled: true });
check(on.agentIncome === 50, 'agentRate=5 时 agentIncome 应为 50');
check(on.providerIncome === 850, 'agentRate=5 时 providerIncome 应为 850 (1000-100-50)');
check(on.platformFee === 100, 'platformFee 仍为 100');

if (failures === 0) {
  console.log('\n✅ 分账数值回归全部通过：默认配置与旧硬编码 10% 逐分一致（R1 兼容成立）');
  process.exit(0);
} else {
  console.error(`\n❌ 回归失败：${failures} 项断言不通过`);
  process.exit(1);
}
