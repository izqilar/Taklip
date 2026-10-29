/**
 * 流转富媒体服务（任务 T20 两阶段上传 / T21 孤儿回收 —— 对应文档 §7.4、场景 FS13）。
 *
 * **为什么必须两阶段**：文件是非事务资源，而流转是事务性的。
 * 若直接在 `transition` 里接收 multipart 文件，一旦事务回滚（例如领域双写失败），
 * 已落盘的文件就成了没有归属的垃圾 —— 日积月累吃光磁盘。
 * 因此拆成：
 *   ① 预上传（本文件 `stageUpload`）：校验魔数 / 体积，落盘 + 建 Asset(status='uploading')；
 *   ② 绑定（由 `FlowPipelineService` 在同事务内调用 `assertBindable` 后写 FlowAttachment）。
 *
 * **孤儿回收不是可选项**：② 之前进程崩溃会留下 uploading 且无引用的 Asset。
 * 没有 GC 的话，磁盘泄漏会一直持续且无人察觉，因此本任务列为必须交付项。
 */
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createHash } from 'crypto';
import { readFileSync, existsSync, unlinkSync } from 'fs';
import { extname, relative } from 'path';
import type { Prisma } from '../../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import type { JwtUser } from '../common/types/jwt-user';
import type { FlowAttachmentCategory } from '@h5design/flow-core';
import { CATEGORY_RULES, extAllowed, verifyMagic } from './attachment-policy';
import { flowConfig } from './flow.config';
import { FlowMetricsService } from './flow-metrics.service';
import * as E from './flow-errors';

export interface StagedUpload {
  assetId: string;
  size: number;
  mime: string | null;
  category: FlowAttachmentCategory;
  name: string;
}

/** 绑定校验所需的附件描述（与 pipeline 的 FlowAttachmentInput 同形） */
export interface BindableItem {
  assetId: string;
  category: FlowAttachmentCategory;
}

@Injectable()
export class FlowAssetService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('FlowAsset');
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly metrics: FlowMetricsService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.gcOrphans()
        .then((r) => (r.reclaimed ? this.logger.log(`定时孤儿回收 ${r.reclaimed} 个`) : undefined))
        .catch((e) => this.logger.error(`孤儿回收异常: ${String(e)}`));
    }, flowConfig.orphanScanIntervalMs);
    this.timer.unref();
    this.logger.log(`孤儿回收扫描已启用，周期 ${flowConfig.orphanScanIntervalMs}ms`);
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * 阶段①：预上传。文件已由 multer 落盘（`file.path`），此处做内容校验并登记为 uploading。
   *
   * 注意：**不在此处把 status 置为 ready** —— ready 意味着「已被某个流转接受」，
   * 由绑定阶段在同一事务里推进，二者不可倒置，否则 GC 会把正在绑定的文件删掉。
   */
  async stageUpload(
    file: Express.Multer.File,
    actor: JwtUser,
    category: FlowAttachmentCategory,
  ): Promise<StagedUpload> {
    this.assertCategory(category);

    let buf: Buffer;
    try {
      buf = readFileSync(file.path);
    } catch {
      this.safeUnlink(file.path);
      throw E.attachmentTypeInvalid('读取上传文件失败');
    }

    // ① 魔数（真实类型）—— 扩展名与 Content-Type 只作提示，不参与判定
    const magic = verifyMagic(buf, category);
    if (!magic.ok) {
      this.safeUnlink(file.path);
      throw E.attachmentTypeInvalid(magic.detail ?? '类型不符');
    }

    // ② 体积上限按类别分别判定（§7.2 表）
    const limit = flowConfig.sizeLimits[category];
    if (buf.length > limit) {
      this.safeUnlink(file.path);
      throw E.attachmentTooLarge(Math.floor(limit / 1024 / 1024));
    }

    // ③ 扩展名白名单（弱校验：只是提示，真实类型已由魔数裁定）
    const ext = extname(file.originalname || '').replace(/^\./, '').toLowerCase();
    if (ext && !extAllowed(category, ext)) {
      this.safeUnlink(file.path);
      throw E.attachmentTypeInvalid(`扩展名 .${ext} 不在 ${category} 白名单内`);
    }

    const storageKey = relative(process.cwd(), file.path).replace(/\\/g, '/');
    const sha256 = createHash('sha256').update(buf).digest('hex');
    const asset = await this.prisma.asset.create({
      data: {
        userId: actor.id,
        url: storageKey,
        name: file.originalname || `flow-${Date.now()}`,
        type: 'file',
        mime: magic.mime ?? 'application/octet-stream',
        size: buf.length,
        storageKey,
        sha256,
        compressed: false,
        status: 'uploading',
        origin: 'flow',
      },
    });
    this.logger.log(`附件预上传 asset=${asset.id} category=${category} size=${buf.length} by=${actor.id}`);
    return {
      assetId: asset.id,
      size: buf.length,
      mime: magic.mime,
      category,
      name: asset.name ?? '',
    };
  }

  /**
   * 阶段②前置校验：资产必须属于本人、尚未被任何工单绑定、且类别与申报一致。
   * 由 `FlowPipelineService` 在**同一事务内**调用（必须传 tx，否则看不到未提交的绑定）。
   */
  async assertBindable(db: Prisma.TransactionClient, actor: JwtUser, items: BindableItem[]): Promise<void> {
    if (!items.length) return;
    for (const it of items) this.assertCategory(it.category);

    const ids = items.map((i) => i.assetId);
    const rows = await db.asset.findMany({
      where: { id: { in: ids } },
      select: { id: true, userId: true, size: true, deletedAt: true },
    });
    if (rows.length !== new Set(ids).size) throw E.attachmentNotOwned();

    for (const row of rows) {
      if (row.userId !== actor.id) throw E.attachmentNotOwned();
      if (row.deletedAt) throw E.attachmentNotOwned();
    }
    const bound = await db.flowAttachment.findMany({
      where: { assetId: { in: ids } },
      select: { assetId: true },
    });
    if (bound.length) throw E.attachmentNotOwned();

    // 体积按类别上限再核一次（stageUpload 已校验过，此处防止跨类别复用同一 Asset）
    for (const it of items) {
      const row = rows.find((r) => r.id === it.assetId);
      if (!row) throw E.attachmentNotOwned();
      const limit = flowConfig.sizeLimits[it.category];
      if (row.size > limit) throw E.attachmentTooLarge(Math.floor(limit / 1024 / 1024));
    }
  }

  /**
   * 孤儿回收（§16.3 / FS13）：清理 `origin='flow'` + `status='uploading'` +
   * 无任何 FlowAttachment 引用 + 超过 TTL 的 Asset，并删除落盘文件。
   */
  async gcOrphans(ttlHours: number = flowConfig.orphanTtlHours): Promise<{ reclaimed: number; bytes: number }> {
    const deadline = new Date(Date.now() - ttlHours * 3600_000);
    const orphans = await this.prisma.asset.findMany({
      where: {
        origin: 'flow',
        status: 'uploading',
        createdAt: { lt: deadline },
        flowAttachments: { none: {} },
      },
      select: { id: true, storageKey: true, url: true, size: true },
      take: 500,
    });
    let bytes = 0;
    for (const o of orphans) {
      const key = o.storageKey ?? o.url;
      if (key) this.safeUnlink(key);
      bytes += o.size;
    }
    if (orphans.length) {
      await this.prisma.asset.deleteMany({ where: { id: { in: orphans.map((o) => o.id) } } });
      this.metrics.incOrphanReclaimed(orphans.length);
      this.logger.log(`孤儿回收 ${orphans.length} 个，释放 ${Math.round(bytes / 1024)}KB`);
    }
    return { reclaimed: orphans.length, bytes };
  }

  private assertCategory(category: FlowAttachmentCategory): void {
    if (!CATEGORY_RULES[category]) throw E.attachmentTypeInvalid(`未知附件类别 ${category}`);
  }

  /** 删除落盘文件（相对路径按 cwd 解析）；失败只记日志 —— 清理失败不该让主流程 500 */
  private safeUnlink(keyOrPath: string): void {
    try {
      const p = keyOrPath.startsWith('/') || /^[a-zA-Z]:/.test(keyOrPath)
        ? keyOrPath
        : `${process.cwd()}/${keyOrPath}`;
      if (existsSync(p)) unlinkSync(p);
    } catch (e) {
      this.logger.warn(`删除文件失败 ${keyOrPath}: ${(e as Error).message}`);
    }
  }
}
