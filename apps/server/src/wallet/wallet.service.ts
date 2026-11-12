import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ContributionService } from '../contribution/contribution.service';
import { MessageService } from '../message/message.service';
import { WithdrawalFlowMirrorService } from './withdrawal-flow-mirror.service';
import { composeWithdrawalReceipt, composeWithdrawalTodoTitle } from './withdrawal-notice';

/** 提现状态 */
type WithdrawalStatus = 'pending' | 'paid' | 'failed';

/** 镜像留痕操作人（可选：缺省时由服务内部合成系统操作人） */
type MirrorOperatorInput = {
  id: string;
  role: string;
  name?: string | null;
  regionPath?: string | null;
};

@Injectable()
export class WalletService {
  private readonly logger = new Logger(WalletService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly contribution: ContributionService,
    // 只读投影依赖：镜像服务不注入 WalletService，结构上无法触碰资金（资金闸门零触碰铁律）
    private readonly withdrawalMirror: WithdrawalFlowMirrorService,
    // 终审回执投递（仅发消息，不参与资金计算）
    private readonly messages: MessageService,
  ) {}

  /**
   * 终审回执投递（Phase 5 统一文案）：已到账 / 已驳回两类措辞只在 composeWithdrawalReceipt 定义。
   *
   * 失败隔离：消息通道异常绝不回滚已完成的资金裁定，只记 warn——
   * 资金真相永远以 Withdrawal.status 为准，回执仅为告知。
   */
  private async notifyWithdrawalReceipt(
    w: { id: string; amount: number; ownerType: string; providerId: string | null; agentId: string | null },
    result: 'PAID' | 'REJECTED',
    reason?: string | null,
  ): Promise<void> {
    const recipientId = w.ownerType === 'AGENT' ? w.agentId : w.providerId;
    if (!recipientId) return;
    const { title, content } = composeWithdrawalReceipt({ id: w.id, amount: w.amount, result, reason });
    try {
      await this.messages.sendSystemNotice(recipientId, {
        title,
        content,
        bizType: 'WITHDRAWAL',
        bizId: w.id,
      });
    } catch (e: any) {
      this.logger.warn(`提现终审回执投递失败 withdrawal=${w.id}: ${e?.message ?? e}`);
    }
  }

  /** 解析提现归属方的辖区（PROVIDER → 服务商；AGENT → 该代理商），用于镜像工单可见性路由 */
  private async regionPathOf(w: {
    ownerType: string;
    providerId: string | null;
    agentId: string | null;
  }): Promise<string | null> {
    const uid = w.ownerType === 'AGENT' ? w.agentId : w.providerId;
    if (!uid) return null;
    const u = await this.prisma.user.findUnique({
      where: { id: uid },
      select: { regionPath: true },
    });
    return u?.regionPath ?? null;
  }

  /** 构造提现镜像快照（纯读快照，绝不写资金） */
  private mirrorSnapshot(
    w: {
      id: string;
      ownerType: string;
      providerId: string | null;
      agentId: string | null;
      amount: number;
      status: string;
      reviewStage: string;
    },
    regionPath: string | null,
  ) {
    const isAgent = w.ownerType === 'AGENT';
    return {
      id: w.id,
      ownerType: w.ownerType,
      providerId: w.providerId,
      agentId: w.agentId,
      amount: w.amount,
      status: w.status,
      reviewStage: w.reviewStage,
      regionPath,
      initiatorId: isAgent ? (w.agentId ?? w.id) : (w.providerId ?? w.id),
      initiatorRole: (isAgent ? 'AGENT' : 'SERVICE_PROVIDER') as 'AGENT' | 'SERVICE_PROVIDER',
      titleHint: composeWithdrawalTodoTitle({ amount: w.amount, ownerType: w.ownerType }),
    };
  }

  /** 服务商：获取自己的钱包余额 */
  async getMyWallet(userId: string) {
    const wallet = await this.prisma.providerWallet.findUnique({
      where: { providerId: userId },
    });
    if (!wallet) {
      throw new NotFoundException('钱包不存在，请先成为服务商');
    }
    return wallet;
  }

  /** 管理员：获取某个服务商的 wallet */
  async getWalletByProvider(providerId: string) {
    const wallet = await this.prisma.providerWallet.findUnique({
      where: { providerId },
      include: {
        provider: {
          select: { id: true, nickname: true, avatar: true, phone: true },
        },
      },
    });
    if (!wallet) {
      throw new NotFoundException('该服务商不存在或暂无钱包');
    }
    return wallet;
  }

  /** 服务商：申请提现 */
  async withdraw(userId: string, amount: number, operator?: MirrorOperatorInput) {
    if (amount <= 0) {
      throw new BadRequestException('提现金额必须大于 0');
    }

    const wallet = await this.prisma.providerWallet.findUnique({
      where: { providerId: userId },
    });
    if (!wallet) {
      throw new NotFoundException('钱包不存在，请先成为服务商');
    }

    // 金额以分为单位，转为元比较
    if (wallet.balance < amount) {
      throw new BadRequestException('可提现余额不足');
    }

    // 使用事务：扣减余额 + 记录提现 + 同事务镜像投影（资金零触碰：镜像只投影状态，绝不再动余额）
    return this.prisma.$transaction(async (tx) => {
      await tx.providerWallet.update({
        where: { providerId: userId },
        data: {
          balance: { decrement: amount },
          withdrawn: { increment: amount },
        },
      });

      const wd = await tx.withdrawal.create({
        data: {
          providerId: userId,
          walletId: wallet.id,
          amount,
          currency: 'CNY',
          status: 'pending',
        },
      });

      const provider = await tx.user.findUnique({
        where: { id: userId },
        select: { regionPath: true },
      });
      await this.withdrawalMirror.mirror(
        tx,
        this.mirrorSnapshot(wd, provider?.regionPath ?? null),
        operator ?? {
          id: userId,
          role: 'SERVICE_PROVIDER',
          regionPath: provider?.regionPath ?? null,
        },
      );

      return wd;
    });
  }

  /** 服务商：提现记录列表 */
  async listWithdrawals(userId: string) {
    return this.prisma.withdrawal.findMany({
      where: { providerId: userId },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * 管理员：获取所有钱包列表（分页）。
   * 返回 { items, total }，与前端 dataProvider 的分页契约一致（此前返回裸数组导致 total 失真）。
   * 嵌套 provider 字段（id/nickname/avatar/phone）与前端 wallets 页 WalletRow 对齐。
   */
  async listAllWallets(skip = 0, take = 20) {
    const [items, total] = await this.prisma.$transaction([
      this.prisma.providerWallet.findMany({
        skip,
        take,
        orderBy: { updatedAt: 'desc' },
        include: {
          provider: {
            select: { id: true, nickname: true, avatar: true, phone: true },
          },
        },
      }),
      this.prisma.providerWallet.count(),
    ]);
    return { items, total };
  }

  /**
   * 管理员：批准提现 — 仅将状态置为 paid。
   * 余额已在申请时（withdraw）扣除，此处无需再动账。
   */
  async approveWithdrawal(withdrawalId: string, operator?: MirrorOperatorInput) {
    const w = await this.prisma.withdrawal.findUnique({ where: { id: withdrawalId } });
    if (!w) throw new NotFoundException('提现记录不存在');
    if (w.status !== 'pending') {
      throw new BadRequestException(`该提现已处理（当前状态：${w.status}）`);
    }
    const regionPath = await this.regionPathOf(w);
    const op = operator ?? { id: w.agentId ?? w.providerId ?? w.id, role: 'ADMIN', regionPath };
    // 代理商自有提现（ownerType=AGENT）：申请时已扣减余额并冻结，终审通过把冻结转为已提现
    if (w.ownerType === 'AGENT') {
      const row = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.withdrawal.update({
          where: { id: withdrawalId },
          data: { status: 'paid' },
        });
        await tx.agentWallet.update({
          where: { id: w.walletId },
          data: { frozen: { decrement: w.amount }, withdrawn: { increment: w.amount } },
        });
        await this.withdrawalMirror.mirror(tx, this.mirrorSnapshot(updated, regionPath), op);
        return updated;
      });
      if (w.agentId) this.contribution.recomputeAgent(w.agentId).catch(() => {});
      await this.notifyWithdrawalReceipt(w, 'PAID');
      return { id: row.id, status: row.status };
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.withdrawal.update({
        where: { id: withdrawalId },
        data: { status: 'paid' },
      });
      await this.withdrawalMirror.mirror(tx, this.mirrorSnapshot(row, regionPath), op);
      return row;
    });
    // 贡献等级重算（fire-and-forget，异常吞掉，绝不阻断提现审批主流程）
    if (w.providerId) this.contribution.recomputeProvider(w.providerId).catch(() => {});
    await this.notifyWithdrawalReceipt(w, 'PAID');
    return updated;
  }

  /**
   * 管理员：驳回提现 — 状态置为 failed，并把申请时已扣减的余额退回钱包
   * （balance 加回 amount，withdrawn 相应减少）。
   */
  async rejectWithdrawal(withdrawalId: string, operator?: MirrorOperatorInput, reason?: string | null) {
    const w = await this.prisma.withdrawal.findUnique({ where: { id: withdrawalId } });
    if (!w) throw new NotFoundException('提现记录不存在');
    if (w.status !== 'pending') {
      throw new BadRequestException(`该提现已处理（当前状态：${w.status}）`);
    }
    const regionPath = await this.regionPathOf(w);
    const op = operator ?? { id: w.agentId ?? w.providerId ?? w.id, role: 'ADMIN', regionPath };
    // 代理商自有提现：驳回后退回冻结额度（balance += amount, frozen -= amount）
    if (w.ownerType === 'AGENT') {
      const row = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.withdrawal.update({
          where: { id: withdrawalId },
          data: { status: 'failed' },
        });
        await tx.agentWallet.update({
          where: { id: w.walletId },
          data: { balance: { increment: w.amount }, frozen: { decrement: w.amount } },
        });
        await this.withdrawalMirror.mirror(tx, this.mirrorSnapshot(updated, regionPath), op);
        return updated;
      });
      await this.notifyWithdrawalReceipt(w, 'REJECTED', reason);
      return { id: row.id, status: row.status };
    }
    const rejected = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.withdrawal.update({
        where: { id: withdrawalId },
        data: { status: 'failed' },
      });
      await tx.providerWallet.update({
        where: { id: w.walletId },
        data: {
          balance: { increment: w.amount },
          withdrawn: { decrement: w.amount },
        },
      });
      await this.withdrawalMirror.mirror(tx, this.mirrorSnapshot(updated, regionPath), op);
      return updated;
    });
    await this.notifyWithdrawalReceipt(w, 'REJECTED', reason);
    return rejected;
  }
}
