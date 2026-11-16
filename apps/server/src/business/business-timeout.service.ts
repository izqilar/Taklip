import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BusinessPipelineService } from './business-pipeline.service';

/**
 * 业务申请到期扫描 —— 独立实现，不复用 qualification-timeout（后者硬编码了
 * qualificationApplication 与 TIMEOUT_ESCALATE 动作）。
 *
 * 每 SCAN_INTERVAL 扫描：
 *   ① status=APPROVED 且 validUntil < now → EXPIRE（授权同步置 EXPIRED）；
 *   ② status=APPROVED 且 validUntil 在未来 RENEW_REMIND_DAYS 天内 → 发续期提醒（每日一次，靠 Message 幂等标记）。
 */
@Injectable()
export class BusinessTimeoutService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BusinessTimeoutService.name);
  private timer?: NodeJS.Timeout;
  private readonly SCAN_INTERVAL = 60 * 60 * 1000; // 每小时
  private readonly RENEW_REMIND_DAYS = 30;

  constructor(
    private readonly prisma: PrismaService,
    private readonly pipeline: BusinessPipelineService,
  ) {}

  onModuleInit() {
    // 启动后延迟 10s 首扫，避免与启动高峰争用 DB
    this.timer = setTimeout(() => {
      this.scan().catch((e) => this.logger.warn(`首扫失败: ${e?.message}`));
      this.timer = setInterval(() => {
        this.scan().catch((e) => this.logger.warn(`扫描失败: ${e?.message}`));
      }, this.SCAN_INTERVAL);
    }, 10_000);
  }

  onModuleDestroy() {
    if (this.timer) clearTimeout(this.timer);
  }

  async scan(): Promise<{ expired: number; reminded: number }> {
    const now = new Date();
    let expired = 0;
    let reminded = 0;

    // ① 到期失效
    const due = await this.prisma.businessApplication.findMany({
      where: { status: 'APPROVED', validUntil: { lt: now } },
      select: { id: true, businessName: true, applicantId: true, code: true },
    });
    const systemActor = { id: 'system', role: 'ADMIN', name: '系统' } as any;
    for (const app of due) {
      try {
        await this.pipeline.transition({ applicationId: app.id, action: 'EXPIRE', actor: systemActor, reason: '业务许可到期自动失效' });
        await this.prisma.message.create({
          data: {
            type: 'NOTICE', scope: 'USER', recipientId: app.applicantId, authorRole: 'ADMIN',
            title: `业务许可已到期 · ${app.businessName}`,
            content: `您的业务申请 ${app.code ?? app.id} 已到期，相关能力已自动收回。如需继续开展，请以原申请「复制新建」发起续期。`,
            status: 'PUBLISHED', bizType: 'BUSINESS_APPLICATION', bizId: app.id,
          } as never,
        });
        expired++;
      } catch (e: any) {
        this.logger.warn(`到期失效失败 ${app.id}: ${e?.message}`);
      }
    }

    // ② 续期提醒（到期前 N 天）
    const remindBefore = new Date(now.getTime() + this.RENEW_REMIND_DAYS * 24 * 60 * 60 * 1000);
    const soon = await this.prisma.businessApplication.findMany({
      where: {
        status: 'APPROVED',
        validUntil: { gte: now, lt: remindBefore },
      },
      select: { id: true, businessName: true, applicantId: true, code: true, validUntil: true },
    });
    const today = now.toISOString().slice(0, 10);
    for (const app of soon) {
      // 幂等：同一天同一申请只提醒一次（靠 bizId + 标题含日期查重）
      const dup = await this.prisma.message.findFirst({
        where: {
          bizType: 'BUSINESS_RENEW_REMIND', bizId: app.id,
          title: { contains: today },
        },
        select: { id: true },
      });
      if (dup) continue;
      try {
        await this.prisma.message.create({
          data: {
            type: 'NOTICE', scope: 'USER', recipientId: app.applicantId, authorRole: 'ADMIN',
            title: `业务许可续期提醒 · ${app.businessName}（${today}）`,
            content: `您的业务申请 ${app.code ?? app.id} 将于 ${String(app.validUntil).slice(0, 10)} 到期，请提前以原申请「复制新建」发起续期。`,
            status: 'PUBLISHED', bizType: 'BUSINESS_RENEW_REMIND', bizId: app.id,
          } as never,
        });
        reminded++;
      } catch (e: any) {
        this.logger.warn(`续期提醒失败 ${app.id}: ${e?.message}`);
      }
    }

    if (expired || reminded) {
      this.logger.log(`业务到期扫描完成：失效 ${expired}，提醒 ${reminded}`);
    }
    return { expired, reminded };
  }
}
