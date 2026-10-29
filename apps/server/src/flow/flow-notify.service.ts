/**
 * 流转通知与回执（任务 T23 —— 对应文档 §11，场景 FS8）。
 *
 * 三条约束：
 *   ① **投递失败不阻断主流程**：通知是「让人知道」的旁路，不是业务事实。
 *      若因 Message 表异常导致已提交的流转回滚，用户会看到「点了没反应」却不知道单据其实没变，
 *      比收不到通知严重得多。因此失败只写 `notifyStatus='FAILED'`，
 *      除非 §12 的 `FLOW_NOTIFY_STRICT=1`（调试 / 验收时才建议打开）。
 *   ② **文案来自共享内核**：`composeFlowNotice()` 返回 null 表示该动作不发回执 ——
 *      此时**不写 FAILED**（否则会产生大量伪失败噪声），留空即可。
 *   ③ **已读统一入口**：收敛既有散落在各控制器的 `MessageRead.upsert`，
 *      按 `bizId=ticketId` 批量标记，避免各端各自 decoupling 导致「PC 端读了移动端还红点」。
 */
import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '../../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import type { JwtUser } from '../common/types/jwt-user';
import { composeFlowNotice, deriveResultActionForTicket } from '@h5design/flow-core';
import type { FlowAction, FlowKind, FlowStatus } from '@h5design/flow-core';
import { flowConfig } from './flow.config';

export interface NotifyTicketView {
  id: string;
  code: string;
  kind: FlowKind;
  status: FlowStatus;
  initiatorId: string;
  handlerId: string | null;
  signCursor: number;
  participants: Array<{ userId: string; seat: string; signOrder: number | null }>;
}

@Injectable()
export class FlowNotifyService {
  private readonly logger = new Logger('FlowNotify');

  constructor(private readonly prisma: PrismaService) {}

  /**
   * 投递一次流转通知。
   * @returns 投递结果；`sent=0` 且 `skipped=true` 表示该动作本身不发回执
   */
  async deliver(
    actor: JwtUser,
    ticket: NotifyTicketView,
    action: FlowAction,
    opts: { reasonCode?: string | null; note?: string | null; transitionId?: string } = {},
  ): Promise<{ sent: number; skipped: boolean; failed: boolean }> {
    const notice = composeFlowNotice(
      ticket.kind,
      action,
      opts.reasonCode,
      opts.note,
      ticket.code,
    );
    if (!notice) return { sent: 0, skipped: true, failed: false };

    const recipients = this.recipientsFor(action, ticket);
    let sent = 0;
    let failed = false;
    try {
      for (const rid of recipients) {
        await this.prisma.message.create({
          data: {
            type: 'NOTICE',
            scope: 'USER',
            status: 'PUBLISHED',
            title: notice.title,
            content: notice.content,
            authorId: actor.id,
            authorRole: actor.role,
            recipientId: rid,
            bizType: notice.bizType,
            bizId: ticket.id,
          },
        });
        sent += 1;
      }
      if (opts.transitionId) {
        await this.prisma.flowTransition.update({
          where: { id: opts.transitionId },
          data: { notifyStatus: 'SENT' },
        });
      }
    } catch (e) {
      failed = true;
      this.logger.error(
        `通知投递失败 ticket=${ticket.id} action=${action}: ${(e as Error).message}`,
      );
      if (opts.transitionId) {
        // 更新 notifyStatus 失败也不该抛出：那是②的旁路，失败只落日志
        await this.prisma.flowTransition
          .update({ where: { id: opts.transitionId }, data: { notifyStatus: 'FAILED' } })
          .catch(() => void 0);
      }
      if (flowConfig.notifyStrict) throw e;
    }
    return { sent, skipped: false, failed };
  }

  /**
   * §11.3 补发回执：按**当前状态**推导应重发的动作（对齐既有 SETTLE 的 deriveResultAction 范式），
   * 文案与首次投递同源 —— 补发出来的内容必须与当时一致，否则用户会以为结果变了。
   */
  async resendNotice(
    ticketId: string,
    actor: JwtUser,
  ): Promise<{ resent: boolean; reason?: string; action?: string }> {
    const t = await this.prisma.flowTicket.findUnique({
      where: { id: ticketId },
      include: {
        transitions: { orderBy: { seq: 'desc' }, take: 10, select: { reason: true, reasonCode: true } },
        participants: { select: { userId: true, seat: true, signOrder: true } },
      },
    });
    if (!t) return { resent: false, reason: '工单不存在' };
    const action = deriveResultActionForTicket(t.status);
    if (!action) return { resent: false, reason: 'no-result-to-resend' };
    const last = t.transitions.find((x) => x.reason) ?? null;
    const view: NotifyTicketView = {
      id: t.id,
      code: t.code,
      kind: t.kind,
      status: t.status,
      initiatorId: t.initiatorId,
      handlerId: t.handlerId,
      signCursor: t.signCursor,
      participants: t.participants,
    };
    const r = await this.deliver(actor, view, action, {
      reasonCode: last?.reasonCode ?? null,
      note: last?.reason ?? null,
    });
    this.logger.log(`补发回执 ticket=${ticketId} action=${action} 投递=${r.sent}`);
    return { resent: r.sent > 0, action, ...(r.skipped ? { reason: 'no-notice-template' } : {}) };
  }

  /** §11.3 统一已读：按 bizId 批量标记本工单发给我的全部消息 */
  async markRead(ticketId: string, userId: string): Promise<{ updated: number }> {
    const rows = await this.prisma.messageRead.findMany({
      where: { userId },
      select: { messageId: true },
      take: 1000,
    });
    const already = new Set(rows.map((r) => r.messageId));
    const msgs = await this.prisma.message.findMany({
      where: { bizId: ticketId, OR: [{ recipientId: userId }, { recipientId: null }] },
      select: { id: true },
      take: 200,
    });
    const targets = msgs.filter((m) => !already.has(m.id));
    if (targets.length) {
      await this.prisma.messageRead.createMany({
        data: targets.map((m) => ({ messageId: m.id, userId })),
      });
    }
    return { updated: targets.length };
  }

  /** §11.2 投递范围：不同动作的接收者口径差异很大，集中在此处以免散落 */
  private recipientsFor(action: FlowAction, ticket: NotifyTicketView): string[] {
    const uniq = (ids: Array<string | null | undefined>) =>
      [...new Set(ids.filter((x): x is string => !!x))];
    const seatOf = (seat: string) => ticket.participants.filter((p) => p.seat === seat).map((p) => p.userId);

    switch (action) {
      case 'SUBMIT':
        return uniq([ticket.handlerId, ...seatOf('COUNTERPART')]);
      case 'REQUEST_SUPPLEMENT':
        return uniq([ticket.initiatorId]);
      case 'SUBMIT_SUPPLEMENT':
        return uniq([ticket.handlerId, ...seatOf('COUNTERPART')]);
      case 'APPROVE':
      case 'REJECT':
      case 'DECLINE_SIGN':
        return uniq([ticket.initiatorId]);
      case 'START_SIGNING':
      case 'SIGN': {
        const cur = ticket.participants.find((p) => p.signOrder === ticket.signCursor + 1);
        return uniq([cur?.userId]);
      }
      case 'COMPLETE':
      case 'VOID':
      case 'CLOSE':
      case 'EXPIRE':
        return uniq([ticket.initiatorId, ticket.handlerId, ...seatOf('COUNTERPART'), ...seatOf('SIGNATORY'), ...seatOf('OBSERVER')]);
      default:
        return [];
    }
  }

  /** 事务内更新通知状态（供单入口在提交前回调，Prisma client 由调用方决定） */
  async markStatus(db: Prisma.TransactionClient, transitionId: string, status: 'SENT' | 'FAILED' | 'PENDING') {
    await db.flowTransition.update({ where: { id: transitionId }, data: { notifyStatus: status } });
  }
}
