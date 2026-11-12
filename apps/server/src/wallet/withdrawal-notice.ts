/**
 * 提现「待办标题 / 终审回执」文案的唯一构造出口（Phase 5 遗留项收口）。
 *
 * 为什么集中：同一笔提现此前有三个 titleHint 出点（wallet.service 服务商提现、agent-console 代理商
 * 自有提现、agent-console 代理一审），其中代理一审那处**漏了身份后缀**，同一笔钱在不同入口显示不同
 * 标题；终审环节则完全没有回执投递。本文件把措辞收敛为单一实现，任何新增提现入口必须调用它，
 * 不得再自行拼接字符串。
 *
 * 纯函数、零依赖、无 IO：镜像服务 / 控制器 / 定时任务 / E2E 脚本均可直接引用并断言。
 */

/** 提现归属方身份（PROVIDER = 服务商自有提现；AGENT = 代理商自有提现） */
export type WithdrawalOwnerType = 'PROVIDER' | 'AGENT';

/** 分 → 元（两位小数），全平台提现文案统一精度 */
export const yuan = (cents: number): string => (cents / 100).toFixed(2);

/** 归属方中文称谓：未知值一律按服务商展示（与历史行为一致，避免空括号） */
const ownerLabel = (ownerType?: string | null): string => (ownerType === 'AGENT' ? '代理商' : '服务商');

/**
 * 镜像工单 / 待办标题：`提现审核 100.00 元（服务商）`。
 * 身份后缀**必须**存在——否则同额提现在服务商与代理商两个视角下无法区分。
 */
export function composeWithdrawalTodoTitle(input: { amount: number; ownerType?: string | null }): string {
  return `提现审核 ${yuan(input.amount)} 元（${ownerLabel(input.ownerType)}）`;
}

/** 提现单号（对外展示）：取 UUID 后 6 位大写，与资质回执同一风格 */
export function withdrawalCode(id: string): string {
  return (id || '').replace(/-/g, '').slice(-6).toUpperCase();
}

export interface WithdrawalReceiptInput {
  /** Withdrawal.id（用于派生单号与 bizId） */
  id: string;
  /** 提现金额（分） */
  amount: number;
  /** 终审结论：PAID = 已打款；REJECTED = 驳回并退回余额 */
  result: 'PAID' | 'REJECTED';
  /** 驳回原因（仅 REJECTED 使用，写入回执正文） */
  reason?: string | null;
}

/**
 * 终审回执文案（投递通道：MessageService.sendSystemNotice → scope=USER 定向个人通知）。
 * 已到账 / 未通过两类文案只在此处定义，禁止各调用点自造措辞。
 */
export function composeWithdrawalReceipt(input: WithdrawalReceiptInput): { title: string; content: string } {
  const code = withdrawalCode(input.id);
  const amount = `${yuan(input.amount)} 元`;
  if (input.result === 'PAID') {
    return {
      title: `提现已到账（${code}）`,
      content: `您的提现申请 ${amount} 已完成打款，可在「我的钱包」查看流水。`,
    };
  }
  const reason = (input.reason ?? '').trim();
  return {
    title: `提现未通过（${code}）`,
    content: `您的提现申请 ${amount} 未通过终审${reason ? `，原因：${reason}` : ''}，金额已退回可提现余额。`,
  };
}
