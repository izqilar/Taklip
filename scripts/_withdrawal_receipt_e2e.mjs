/**
 * Phase 5 验证：提现「待办标题统一 / 终审回执 Message / provider-console 入口镜像覆盖」。
 *
 * 覆盖三条断言链：
 *  A. 服务商提现（/api/wallet/withdraw）→ 总台通过 → 回执 Message 文案一致 + 镜像单 APPROVED；
 *  B. 服务商提现（/api/provider-console/withdrawals，此前漏投影的第二个入口）→ 建镜像单 + withdrawn 正确累计；
 *  C. 同一笔 B 经总台驳回（带原因）→ 回执含原因 + 余额与累计可提现双双复原 + 镜像单 REJECTED。
 *
 * 安全：先记资金快照，finally 内幂等清理（Message → FlowTransition/Participant → FlowTicket → Withdrawal）
 * 并逐分复原 wallet，任何断言失败都不留脏数据。process.exit 一律在 try/finally 之外调用。
 */
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\//, '')), '..');
const { PrismaClient } = require(path.resolve(ROOT, 'apps/server/prisma/prisma-client'));

const prisma = new PrismaClient();
const BASE = 'http://127.0.0.1:3000';
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? ' — ' + detail : ''}`);
};

async function api(url, { token, method = 'GET', body } = {}) {
  const res = await fetch(BASE + url, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* 无 body */
  }
  return { status: res.status, body: json };
}

async function login(account, password) {
  const r = await api('/api/auth/login', {
    method: 'POST',
    body: { type: 'phone', account, password },
  });
  if (r.status !== 201 && r.status !== 200) throw new Error(`登录失败 ${account}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.accessToken;
}

/** 本次运行的资金基线（main 一开始就读，cleanup 逐分复原，避免按净额推算的误差） */
let SNAPSHOT = null;
/** 本次创建的 Withdrawal id（清理范围严格收敛） */
const CREATED = [];

/** 幂等清理：先删消息/工单，再删提现，最后把钱包按键复原到基线 */
async function cleanup() {
  for (const id of CREATED) {
    const w = await prisma.withdrawal.findUnique({ where: { id } }).catch(() => null);
    if (w?.flowTicketId) {
      await prisma.flowParticipant.deleteMany({ where: { ticketId: w.flowTicketId } }).catch(() => {});
      await prisma.flowTransition.deleteMany({ where: { ticketId: w.flowTicketId } }).catch(() => {});
      await prisma.flowTicket.deleteMany({ where: { id: w.flowTicketId } }).catch(() => {});
    }
    await prisma.message.deleteMany({ where: { bizType: 'WITHDRAWAL', bizId: id } }).catch(() => {});
    await prisma.withdrawal.deleteMany({ where: { id } }).catch(() => {});
  }
  if (SNAPSHOT) {
    await prisma.providerWallet
      .update({
        where: { providerId: SNAPSHOT.providerId },
        data: { balance: SNAPSHOT.balance, withdrawn: SNAPSHOT.withdrawn },
      })
      .catch(() => {});
  }
}

async function main() {
  const provider = await prisma.user.findFirst({
    where: { phone: '13800000001' },
    select: { id: true, role: true },
  });
  if (!provider) throw new Error('未找到服务商夹具 13800000001');
  const wallet = await prisma.providerWallet.findUnique({ where: { providerId: provider.id } });
  if (!wallet) throw new Error('服务商钱包不存在');
  SNAPSHOT = { providerId: provider.id, balance: wallet.balance, withdrawn: wallet.withdrawn };

  const providerToken = await login('13800000001', 'dev123456');
  const adminToken = await login('13800000002', 'dev123456');

  // ── A：/api/wallet/withdraw → 通过 ──
  console.log('\n[A] 服务商提现（wallet/withdraw）→ 总台通过');
  const wdA = await api('/api/wallet/withdraw', { token: providerToken, method: 'POST', body: { amount: 100 } });
  check('提现受理 201/200', wdA.status === 201 || wdA.status === 200, `status=${wdA.status}`);
  const idA = wdA.body?.id;
  if (idA) CREATED.push(idA);
  const rowA = idA ? await prisma.withdrawal.findUnique({ where: { id: idA } }) : null;
  const ticketA = rowA?.flowTicketId
    ? await prisma.flowTicket.findUnique({ where: { id: rowA.flowTicketId } })
    : null;
  check('生成提现镜像工单', !!ticketA && ticketA.kind === 'WITHDRAWAL_REVIEW', ticketA ? `${ticketA.kind}/${ticketA.status}` : 'none');
  check(
    '待办标题统一口径（含身份后缀）',
    ticketA?.title === '提现审核 1.00 元（服务商）',
    `title=${ticketA?.title}`,
  );

  const okA = await api(`/api/admin/withdrawals/${idA}/approve`, { token: adminToken, method: 'POST', body: {} });
  check('总台通过 201/200', okA.status === 201 || okA.status === 200, `status=${okA.status}`);
  const afterA = await prisma.withdrawal.findUnique({ where: { id: idA } });
  check('资金状态 paid', afterA?.status === 'paid', `status=${afterA?.status}`);
  const msgA = await prisma.message.findFirst({ where: { bizType: 'WITHDRAWAL', bizId: idA } });
  check('终审回执已投递', !!msgA, msgA ? msgA.title : 'none');
  check(
    '回执文案=已到账（统一措辞）',
    !!msgA && /^提现已到账（[A-Z0-9]{6}）$/.test(msgA.title) && msgA.content.includes('1.00 元') && msgA.content.includes('已完成打款'),
    msgA ? `${msgA.title} | ${msgA.content}` : '',
  );
  check('回执定向投递给申请人', msgA?.recipientId === provider.id, `recipient=${msgA?.recipientId}`);
  const ticketAfterA = rowA?.flowTicketId
    ? await prisma.flowTicket.findUnique({ where: { id: rowA.flowTicketId } })
    : null;
  check('镜像单投影为 APPROVED', ticketAfterA?.status === 'APPROVED', `status=${ticketAfterA?.status}`);

  // ── B：/api/provider-console/withdrawals（此前漏投影的入口）──
  console.log('\n[B] 服务商提现（provider-console/withdrawals）→ 镜像 + 累计可提现');
  const beforeB = await prisma.providerWallet.findUnique({ where: { providerId: provider.id } });
  const wdB = await api('/api/provider/withdrawals', {
    token: providerToken,
    method: 'POST',
    body: { amount: 200 },
  });
  check('提现受理 201/200', wdB.status === 201 || wdB.status === 200, `status=${wdB.status}`);
  const idB = wdB.body?.id;
  if (idB) CREATED.push(idB);
  const rowB = idB ? await prisma.withdrawal.findUnique({ where: { id: idB } }) : null;
  const ticketB = rowB?.flowTicketId
    ? await prisma.flowTicket.findUnique({ where: { id: rowB.flowTicketId } })
    : null;
  check('本入口同样生成镜像工单', !!ticketB && ticketB.kind === 'WITHDRAWAL_REVIEW', ticketB ? ticketB.status : 'none');
  check('待办标题口径一致', ticketB?.title === '提现审核 2.00 元（服务商）', `title=${ticketB?.title}`);
  const afterB = await prisma.providerWallet.findUnique({ where: { providerId: provider.id } });
  check('balance 扣减 200 分', afterB.balance === beforeB.balance - 200, `${beforeB.balance} → ${afterB.balance}`);
  check(
    'withdrawn 累计 200 分（修正负数回退隐患）',
    afterB.withdrawn === beforeB.withdrawn + 200,
    `${beforeB.withdrawn} → ${afterB.withdrawn}`,
  );

  if (!idB) throw new Error('B 场景未拿到提现 id，无法继续 C 场景');

  // ── C：驳回（带原因）→ 回执 + 资金复原 ──
  console.log('\n[C] 总台驳回（带原因）→ 回执含原因 + 资金复原');
  const rej = await api(`/api/admin/withdrawals/${idB}/reject`, {
    token: adminToken,
    method: 'POST',
    body: { reason: '收款信息不完整' },
  });
  check('驳回 201/200', rej.status === 201 || rej.status === 200, `status=${rej.status}`);
  const afterC = await prisma.withdrawal.findUnique({ where: { id: idB } });
  check('资金状态 failed', afterC?.status === 'failed', `status=${afterC?.status}`);
  const walletC = await prisma.providerWallet.findUnique({ where: { providerId: provider.id } });
  check('余额退回 200 分', walletC.balance === beforeB.balance, `${afterB.balance} → ${walletC.balance}`);
  check('累计可提现回退 200 分', walletC.withdrawn === beforeB.withdrawn, `${afterB.withdrawn} → ${walletC.withdrawn}`);
  const msgC = await prisma.message.findFirst({ where: { bizType: 'WITHDRAWAL', bizId: idB } });
  check(
    '回执文案=未通过 + 原因 + 退回说明',
    !!msgC && /^提现未通过（[A-Z0-9]{6}）$/.test(msgC.title) && msgC.content.includes('收款信息不完整') && msgC.content.includes('已退回可提现余额'),
    msgC ? `${msgC.title} | ${msgC.content}` : '',
  );
  const ticketAfterC = rowB?.flowTicketId
    ? await prisma.flowTicket.findUnique({ where: { id: rowB.flowTicketId } })
    : null;
  check('镜像单投影为 REJECTED', ticketAfterC?.status === 'REJECTED', `status=${ticketAfterC?.status}`);

  return results;
}

let failed = 0;
try {
  const res = await main();
  failed = res.filter((r) => !r.ok).length;
} catch (e) {
  console.error('E2E 异常：', e?.message ?? e);
  failed = 1;
} finally {
  try {
    await cleanup();
  } catch (e) {
    console.error('清理失败：', e?.message ?? e);
  }
  await prisma.$disconnect();
  console.log(`
结果：${results.length - failed}/${results.length} 通过`);
  process.exitCode = failed === 0 ? 0 : 1;
}
