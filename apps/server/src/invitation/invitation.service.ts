import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  HttpException,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { FieldFormatService } from '../common/field-format.service';
import { ExportService } from '../export/export.service';
import { GuestListService, type OwnerScope } from '../guest-list/guest-list.service';
import { personalizeSchema, collectBindingKeys, collectBindings, deriveColumnsFromRecords, applyElementBindings, type GuestData, type GuestFieldDef, type ElementBindings } from '@h5design/core';
import type { Project } from '@h5design/core';
import { buildFontCatalog } from '../console/font-catalog';
import { UYGHUR_SPECIFIC } from '../console/cmap';

/** 维吾尔文特定码位集合（供字体覆盖体检区分「设计预期的整段回退」与「真实缺字不一致」） */
const UYGHUR_SPECIFIC_SET = new Set<number>(UYGHUR_SPECIFIC);
import { mkdir, writeFile, readFile, unlink } from 'fs/promises';
import { join, relative, basename } from 'path';
import { createHash } from 'crypto';
import { zipStore } from '../common/minimal-zip';
import { recordRecycleItem, clearRecycleItem } from '../recycle/recycle-writer';

/**
 * 批量请柬 · 配额/锁定/渲染服务（规范 §5 / §8 / FR-1~FR-5）
 *
 * 配额唯一口径（C1，收费-only）：
 *   totalRenderable = purchasedHeadcount (N) // 单一收费模式：无免费赠样层
 *   alreadyRendered <= totalRenderable       // 硬约束
 *
 * 重渲规则（保持不变）：每条记录重渲染满 RERENDER_LIMIT(5) 次后，再次重渲需消耗
 * 1 个全局剩余额度（paidRendered += 1）并将该记录计数重置为新周期第 1 次。
 *
 * 并发一致性（E4/B8）：所有「校验额度 + 扣减 + 落快照」都在事务内先取
 * `pg_advisory_xact_lock(hashtext(projectId))`，事务级锁随提交/回滚自动释放。
 */

/** 每条记录重渲染次数上限（用户诉求：在不更换模板、不大改名单前提下，至少支持每条记录重渲染 5 次） */
export const RERENDER_LIMIT = 5;

/**
 * 已生成（已锁定）记录的移除闸门提示（增删分离口径）：
 * `setSelection` 对「快照 recordIds 中的 id 被移除」一律 409 `RENDERED_RECORD_IMMUTABLE`，
 * 不看数量；新增与「移除未渲染记录」不限量。此处不再保留 MINOR_EDIT 对称差常量。
 */
export const SELECTION_LOCK_CODE = 'RENDERED_RECORD_IMMUTABLE';

/**
 * 批量生成期冻结统一错误码（名单/人员/项目复用，409）：
 * 项目 `state !== 'DRAFT'` 即视为进入批量生成期 —— 绑定名单不可拆解/替换、
 * 人员信息不可改已出图部分、已锁定任务不可复用（人员信息变化须在初次生成前改，
 * 或做新名单作为新周期）。
 */
export const PROJECT_FROZEN_CODE = 'PROJECT_FROZEN';

/**
 * 渲染模式。
 * 注意：'FREE_SAMPLE' 仅为兼容读取历史 job 数据而保留的字面量 —— 收费-only 改造后
 * 不再产生新的 FREE_SAMPLE 任务（batchGenerate 默认 PAID），存量 FREE_SAMPLE job
 * 仅在续跑/回收等历史路径被读取，并一律按 PAID 口径扣费。
 */
export type RenderMode = 'FREE_SAMPLE' | 'PAID' | 'RERENDER';

/** 私有资产根目录（与图库一致：uploads/ 之外，不被公开静态服务暴露） */
const PRIVATE_ROOT = join(process.cwd(), 'private-assets');

/** 单批渲染并发度（限流，防 puppeteer 打爆）；可用环境变量 RENDER_CONCURRENCY 覆盖（T7） */
const RENDER_CONCURRENCY = Math.max(1, Number(process.env.RENDER_CONCURRENCY ?? 4));

/**
 * 全局渲染信号量上限（跨所有 job 的并发 puppeteer 渲染数，T7）。
 * 默认 8，可用环境变量 GLOBAL_RENDER_LIMIT 覆盖；单批并发上限 RENDER_CONCURRENCY
 * 与全局上限独立——前者限制「单 job 内」worker 数，后者限制「全站」同时渲染数。
 */
const GLOBAL_RENDER_LIMIT = Math.max(1, Number(process.env.GLOBAL_RENDER_LIMIT ?? 8));

/**
 * 全局渲染信号量：跨所有 job 限制同时进行的 puppeteer 渲染数，
 * 避免多用户/多 job 并发叠满把机器打爆（T7）。
 */
class RenderSemaphore {
  private available: number;
  private queue: Array<() => void> = [];
  constructor(limit: number) {
    this.available = Math.max(1, limit);
  }
  acquire(): Promise<void> {
    if (this.available > 0) {
      this.available -= 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => this.queue.push(resolve));
  }
  release(): void {
    const next = this.queue.shift();
    if (next) next();
    else this.available += 1;
  }
}
const renderSemaphore = new RenderSemaphore(GLOBAL_RENDER_LIMIT);

/**
 * 单张渲染超时（毫秒）。
 * 规范 E3：渲染超时 / puppeteer 异常必须标记 FAILED 并**释放配额**，
 * 没有这道闸门的话，渲染页不可达（如 web dev server 未启动）会让任务永久停在 RUNNING，
 * 额度被占死、用户无法重试。
 */
const RENDER_PER_ITEM_TIMEOUT_MS = 90_000;

function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${msg}（超时 ${ms}ms）`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

const err404 = () => new NotFoundException({ code: 'NOT_FOUND', message: '资源不存在' });
const err400 = (code: string, message: string) => new BadRequestException({ code, message });

@Injectable()
export class InvitationService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly exportService: ExportService,
    private readonly guestLists: GuestListService,
    private readonly fieldFormat: FieldFormatService,
  ) {}

  /** 生命周期：服务启动后回收运行超时的僵尸任务（详情见 recoverZombieJobs，T6） */
  async onModuleInit() {
    try {
      const r = await this.recoverZombieJobs();
      if (r.recovered > 0) {
        // 仅作轻量日志占位（避免引入未配置的 logger 依赖）
        // eslint-disable-next-line no-console
        console.warn(`[invitation] 启动回收：已将 ${r.recovered} 个超时 RUNNING 任务置为 FAILED`);
      }
    } catch {
      /* 启动回收失败不应阻断服务启动 */
    }
  }

  /* ────────── 项目 ────────── */

  /** 归属解析委托给名单模块（单一真值源），保证两模块角色判定不分叉 */
  resolveScope(
    user: Parameters<GuestListService['resolveScope']>[0],
    ownerType?: string,
    clientId?: string,
    subject?: string,
  ) {
    return this.guestLists.resolveScope(user, ownerType, clientId, subject);
  }

  /**
   * 按作用域构造项目查询条件（隔离唯一入口）。
   * deleted 参数控制软删过滤（2026-10-23 配对记录删除改造）：
   *  - 'null'（默认）：常规可见面，排除已软删（入回收站）的项目；
   *  - 'notNull'：回收站恢复专用，只找已软删项目；
   *  - 'any'：回收站彻底删除专用，软删态判定交给调用方。
   */
  private projectWhere(scope: OwnerScope, deleted: 'null' | 'notNull' | 'any' = 'null'): Record<string, unknown> {
    const base: Record<string, unknown> =
      deleted === 'null' ? { deletedAt: null } : deleted === 'notNull' ? { deletedAt: { not: null } } : {};
    if (scope.ownerType === 'SELF') return { ...base, ownerId: scope.userId, ownerType: 'SELF' };
    return {
      ...base,
      ownerType: scope.ownerType,
      orgId: scope.orgId,
      ...(scope.ownerType === 'CLIENT' ? { clientId: scope.clientId } : { clientId: null }),
    };
  }

  /** 渲染并发闸门键（T7）：SELF 按用户、ORG/CLIENT 按组织，保证「每账户 1 RUNNING」串行化 */
  private renderGateKey(scope: OwnerScope): string {
    return scope.ownerType === 'SELF' ? scope.userId : (scope.orgId ?? scope.userId);
  }

  /**
   * 名单可见性查询条件（与名单模块 `GuestListService.listWhere` 同口径，§13 隔离纪律）。
   * 用于「跨名单勾选 / 跨名单渲染」时按记录所属名单反查归属（B3/B4），
   * 防止把他人名单的宾客记录塞进自己的批量项目。
   */
  private visibleListWhere(scope: OwnerScope): Record<string, unknown> {
    const base: Record<string, unknown> = { deletedAt: null };
    if (scope.ownerType === 'SELF') return { ...base, ownerId: scope.userId, ownerType: 'SELF' };
    return {
      ...base,
      ownerType: scope.ownerType,
      orgId: scope.orgId,
      ...(scope.ownerType === 'CLIENT' ? { clientId: scope.clientId } : { clientId: null }),
    };
  }

  /**
   * 宾客记录归属校验（B3/B4 跨名单累加的唯一安全闸门）。
   *
   * 与旧的「`where:{listId}` 一刀切」不同：只要记录所属名单在**当前作用域可见**，
   * 就允许其进入本批量项目 —— 这是「换名单追加宾客」得以成立的前提；
   * 但不存在 / 已软删 / 属于他作用域名单的记录一律 422（不暴露存在性细节）。
   *
   * 说明：只读校验，不随事务写锁；渲染事务内调用走独立连接，不与
   * `pg_advisory_xact_lock` 争用（guestRecord / guestList 在该事务中不被修改）。
   */
  private async assertRecordsOwned(scope: OwnerScope, ids: string[]): Promise<void> {
    if (!ids.length) return;
    const rows = await this.prisma.guestRecord.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: { id: true, listId: true },
    });
    if (rows.length !== ids.length) {
      throw new HttpException(
        { code: 'INVALID_SELECTION', message: '勾选含不存在或已删除的宾客记录' },
        422,
      );
    }
    const listIds = [...new Set(rows.map((r) => r.listId))];
    const visible = await this.prisma.guestList.findMany({
      where: { id: { in: listIds }, ...this.visibleListWhere(scope) },
      select: { id: true },
    });
    if (visible.length !== listIds.length) {
      throw new HttpException(
        { code: 'INVALID_SELECTION', message: '勾选含无权访问的宾客记录' },
        422,
      );
    }
  }

  /**
   * 项目「有效人员集合」（B3 多名单累加的唯一真值推导）：
   * `快照锁定 ids（有序在前，永不丢失）` ∪ `勾选子集中的新增 ids（按其顺序追加）`。
   *
   * 不变量：快照 ids 恒在结果中 —— 已渲染的名单记录永久保留在任务列表，
   * 新名单的宾客作为新增记录追加（不会被替换、也不会挤掉旧记录）。
   * 快照本身保持不可变（FR-3），累加结果由「快照 + 勾选子集」推导，无需新增字段。
   */
  private mergeLockedRecordIds(snapshotIds: string[], selectedIds: string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const id of [...snapshotIds, ...selectedIds]) {
      const k = String(id);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(k);
    }
    return out;
  }

  /**
   * 解析 BatchRenderProject.editedRecordIds（JSON 数组），缺省/非法时回落空数组。
   * 用于「修改上限 = 总记录数 × 10%」闸门判定（projectResults / editGuestRecordForProject 共用）。
   */
  private parseEditedRecordIds(raw: unknown): string[] {
    const arr = (raw as unknown as string[] | null | undefined) ?? [];
    return Array.isArray(arr) ? arr.map((x) => String(x)).filter(Boolean) : [];
  }

  /**
   * 将 Date 格式化为「cmv」前缀 + 紧凑时间戳串：'cmv' + YYYYMMDDHHmmss
   * （年4 + 月2 + 日2 + 时2 + 分2 + 秒2，各段 padStart(2, '0')）。
   * 用于派生基于时间戳的任务名（批量请柬「当前/历史任务」标识），不写入模型字段。
   */
  private formatTaskTs(d: Date): string {
    const pad = (n: number): string => String(n).padStart(2, '0');
    const y = d.getFullYear();
    const mo = pad(d.getMonth() + 1);
    const da = pad(d.getDate());
    const h = pad(d.getHours());
    const mi = pad(d.getMinutes());
    const s = pad(d.getSeconds());
    return `cmv${y}${mo}${da}${h}${mi}${s}`;
  }

  async mustGetProject(scope: OwnerScope, projectId: string) {
    const p = await this.prisma.batchRenderProject.findFirst({
      where: { id: projectId, ...this.projectWhere(scope) },
    });
    if (!p) throw err404();
    return p;
  }

  /**
   * 项目冻结闸门（名单/人员侧）：`state !== 'DRAFT'` 即进入批量生成期，
   * 绑定名单不可拆解/替换、人员信息不可改已出图部分。
   * 归属校验由调用方先经 `mustGetProject`（作用域隔离，越权 404）完成，
   * 本助手只做「项目存在 + 状态」判定。
   * @param action 可选动作描述（拼入提示语，如「更换名单」「复用」）
   */
  async assertProjectNotFrozen(projectId: string, action?: string) {
    const p = await this.prisma.batchRenderProject.findUnique({
      where: { id: projectId },
      select: { id: true, state: true },
    });
    if (p && p.state !== 'DRAFT') {
      throw new HttpException(
        {
          code: PROJECT_FROZEN_CODE,
          message: action
            ? `该作品/名单已进入批量生成期，不可${action}（如需调整请新建批量任务）`
            : '该作品/名单已进入批量生成期，不可修改（如需调整请新建批量任务）',
        },
        409,
      );
    }
  }

  /**
   * 模板（作品）归属校验 —— §16.6 硬要求：
   * 两个宿主的编辑器都可能拿到任意 work id，若只按 id 取 schema，就能拿别人作品批量出图。
   * 这里按「作品创建者 = 作用域用户」断言（ORG/CLIENT 域的作品同样挂在 SP 的 userId 下），
   * 越权一律 404（不暴露存在）。模板取用（渲染 / 变量读取）都必须先过这道闸。
   */
  private async mustGetOwnedTemplate(scope: OwnerScope, templateId: string) {
    const work = await this.prisma.project.findFirst({
      where: { id: templateId, userId: scope.userId },
      select: { id: true, schema: true, draftSchema: true },
    });
    if (!work) throw err404();
    return work;
  }

  /**
   * 创建/复用项目（绑定模板 + 名单，此时尚未锁定，state=DRAFT）
   *
   * `reuseProjectId`（可选，纯增量）：显式传入既有项目 id 时**强制复用**该项目，
   * 跳过「(templateId, listId) 命中才复用」的查重 —— 用于「换名单 / 追加名单」
   * 场景：同一个批量任务换一份名单继续累加，绝不能新建项目，否则已购人次作废。
   * 归属仍走 `mustGetProject`（作用域隔离，越权 404）；模板不一致时复用不成立，
   * 回退常规路径（同模板同名单则复用、否则新建），不抛错、不改变既有行为。
   */
  async createProject(scope: OwnerScope, templateId: string, listId: string, reuseProjectId?: string) {
    if (reuseProjectId) {
      const exist = await this.mustGetProject(scope, reuseProjectId);
      // 冻结闸门：已进入批量生成期（state !== 'DRAFT'）的任务不再复用 ——
      // 强制走「新建项目 = 新周期」，避免把已购人次/已出图名单洗回可编辑态。
      // DRAFT 项目复用行为不变。
      await this.assertProjectNotFrozen(exist.id, '复用');
      if (exist.templateId === templateId) {
        const snap = await this.prisma.renderSnapshot.findUnique({ where: { projectId: exist.id } });
        return this.projectView(exist, snap);
      }
    }
    // 名单必须在本作用域内可见（复用名单模块的隔离，避免重复实现）
    await this.guestLists.listRecords(scope, listId, 1, 1);
    // 作品归属校验（§16.6）：防越权拿他人模板批量生成
    await this.mustGetOwnedTemplate(scope, templateId);

    const existing = await this.prisma.batchRenderProject.findFirst({
      where: { ...this.projectWhere(scope), templateId, listId },
    });
    if (existing) {
      const snap = await this.prisma.renderSnapshot.findUnique({ where: { projectId: existing.id } });
      return this.projectView(existing, snap);
    }

    const p = await this.prisma.batchRenderProject.create({
      data: {
        ownerId: scope.userId,
        ownerType: scope.ownerType,
        orgId: scope.orgId,
        clientId: scope.ownerType === 'CLIENT' ? scope.clientId : null,
        listId,
        templateId,
        state: 'DRAFT',
      },
    });
    return this.projectView(p);
  }

  /** 项目视图：状态 + 配额 + 锁定信息（§10 GET /api/invitations/projects/:id） */
  private projectView(
    p: {
      id: string;
      listId: string;
      templateId: string;
      state: string;
      freeRendered: number;
      purchasedHeadcount: number;
      paidRendered: number;
      purchasedRerender: number;
      lockedAt: Date | null;
      clientId: string | null;
    },
    snap?: { recordIds: unknown } | null,
  ) {
    // 收费-only：可渲染总数 = 已购人次（无免费赠样层）。
    // alreadyRendered 保留 freeRendered（历史「免费赠样」已用值）以保证存量项目
    // 已用计数不因本次改造凭空清零（用户不会因重构白赚渲染次数）。
    const totalRenderable = p.purchasedHeadcount;
    const alreadyRendered = p.freeRendered + p.paidRendered;
    return {
      id: p.id,
      listId: p.listId,
      templateId: p.templateId,
      state: p.state,
      clientId: p.clientId,
      freeRendered: p.freeRendered,
      paidRendered: p.paidRendered,
      purchasedHeadcount: p.purchasedHeadcount,
      purchasedRerender: p.purchasedRerender,
      freeSampleCap: 0, // 已废弃：免费赠样层已移除，保留字段占位以不破坏前端类型
      totalRenderable,
      alreadyRendered,
      remaining: Math.max(0, totalRenderable - alreadyRendered),
      locked: p.state !== 'DRAFT',
      lockedAt: p.lockedAt,
      // 绑定真相：RenderSnapshot 存在 = 首次生成已建快照（不可仅用 state 判定，
      // 因为 purchase 会把 state 直接置 PAID 而未绑定；前端弹窗一次性与置灰以 bound 为准）。
      bound: !!snap,
    };
  }

  async getProject(scope: OwnerScope, projectId: string) {
    const p = await this.mustGetProject(scope, projectId);
    const snap = await this.prisma.renderSnapshot.findUnique({ where: { projectId: p.id } });
    return this.projectView(p, snap);
  }

  async listProjects(scope: OwnerScope) {
    const rows = await this.prisma.batchRenderProject.findMany({
      where: this.projectWhere(scope),
      orderBy: { createdAt: 'desc' },
    });
    if (!rows.length) return [];
    // 「配对记录」区块 enrich：模板名 / 名单名 / 配对数 / cmv 任务编号。
    // 批量查询建 map（禁 N+1）；仅 enrich 本列表端点，不污染 projectView 的其他复用方。
    const [tpls, lists, snaps, sels] = await Promise.all([
      this.prisma.project.findMany({
        where: { id: { in: [...new Set(rows.map((r) => r.templateId))] } },
        select: { id: true, title: true },
      }),
      this.prisma.guestList.findMany({
        where: { id: { in: [...new Set(rows.map((r) => r.listId))] } },
        select: { id: true, name: true },
      }),
      this.prisma.renderSnapshot.findMany({
        where: { projectId: { in: rows.map((r) => r.id) } },
        select: { projectId: true, recordIds: true },
      }),
      this.prisma.guestListSelection.findMany({
        where: { projectId: { in: rows.map((r) => r.id) } },
        select: { projectId: true, selectedRecordIds: true },
      }),
    ]);
    const tplMap = new Map(tpls.map((t) => [t.id, t.title]));
    const listMap = new Map(lists.map((l) => [l.id, l.name]));
    const snapMap = new Map(snaps.map((s) => [s.projectId, s]));
    const selMap = new Map(sels.map((s) => [s.projectId, s]));
    return rows.map((r) => {
      const snapIds = ((snapMap.get(r.id)?.recordIds as unknown as string[]) ?? []).filter(Boolean).map(String);
      const selIds = ((selMap.get(r.id)?.selectedRecordIds as unknown as string[]) ?? []).filter(Boolean).map(String);
      return {
        ...this.projectView(r, snapMap.get(r.id)),
        templateTitle: tplMap.get(r.templateId) ?? '',
        listName: listMap.get(r.listId) ?? '',
        // 配对数口径与 GET /projects/:id/selection 一致：快照锁定 ids ∪ 勾选 ids
        pairCount: this.mergeLockedRecordIds(snapIds, selIds).length,
        projectCode: this.formatTaskTs(r.createdAt),
      };
    });
  }

  /* ────────── 配对记录删除（2026-10-23：草稿硬删 / 已生成软删入回收站） ────────── */

  /**
   * 删除配对记录（「配对记录」区操作列入口）。
   *
   * 状态分流（产品规则）：
   *  - `DRAFT`（未进入生成期）：**物理彻底删除**（jobs / 快照 / 勾选 / 项目行），
   *    不可恢复、**不入回收站**——无用草稿不留痕；
   *  - `LOCKED` / `PAID`（已出图 / 已付费）：**软删入通用回收站**，站内可恢复；
   *    站内「彻底删除」才清空全部生成内容（见 purgeProject）。
   *
   * 归属走 mustGetProject（作用域隔离，越权 404）。
   */
  async removeProject(scope: OwnerScope, projectId: string) {
    const p = await this.mustGetProject(scope, projectId);
    if (p.state === 'DRAFT') {
      await this.prisma.$transaction(async (tx) => {
        await tx.renderJob.deleteMany({ where: { projectId: p.id } });
        await tx.renderSnapshot.deleteMany({ where: { projectId: p.id } });
        await tx.guestListSelection.deleteMany({ where: { projectId: p.id } });
        await tx.batchRenderProject.delete({ where: { id: p.id } });
        // 防御：若历史数据曾把它登记过（恢复后再次软删的竞态），一并清掉
        await clearRecycleItem(tx, 'PAIR_RECORD', p.id);
      });
      return { id: p.id, mode: 'purged' as const };
    }
    // 已生成 / 已付费：软删入站，meta 带计费与配额快照（供回收站展示与不可逆风险警示）
    const [tpl, list, snap, sel] = await Promise.all([
      this.prisma.project.findFirst({ where: { id: p.templateId }, select: { title: true } }),
      this.prisma.guestList.findFirst({ where: { id: p.listId }, select: { name: true } }),
      this.prisma.renderSnapshot.findUnique({ where: { projectId: p.id }, select: { recordIds: true } }),
      this.prisma.guestListSelection.findUnique({ where: { projectId: p.id }, select: { selectedRecordIds: true } }),
    ]);
    const snapIds = ((snap?.recordIds as unknown as string[]) ?? []).filter(Boolean).map(String);
    const selIds = ((sel?.selectedRecordIds as unknown as string[]) ?? []).filter(Boolean).map(String);
    const templateTitle = tpl?.title ?? '';
    const listName = list?.name ?? '';
    await this.prisma.$transaction(async (tx) => {
      await tx.batchRenderProject.update({ where: { id: p.id }, data: { deletedAt: new Date() } });
      await recordRecycleItem(tx, {
        contentType: 'PAIR_RECORD',
        contentId: p.id,
        contentName: `${templateTitle || '未命名模板'} × ${listName || '未命名名单'}`,
        owner: { userId: p.ownerId, ownerType: p.ownerType, orgId: p.orgId, clientId: p.clientId },
        meta: {
          state: p.state,
          purchasedHeadcount: p.purchasedHeadcount,
          paidRendered: p.paidRendered,
          purchasedRerender: p.purchasedRerender,
          pairCount: this.mergeLockedRecordIds(snapIds, selIds).length,
          templateTitle,
          listName,
          projectCode: this.formatTaskTs(p.createdAt),
        },
      });
    });
    return { id: p.id, mode: 'recycled' as const };
  }

  /** 回收站恢复：配对记录重新出现在「配对记录」区（登记行同事务清除） */
  async restoreProject(scope: OwnerScope, projectId: string) {
    const p = await this.prisma.batchRenderProject.findFirst({
      where: { id: projectId, ...this.projectWhere(scope, 'notNull') },
      select: { id: true },
    });
    if (!p) throw err404();
    await this.prisma.$transaction(async (tx) => {
      await tx.batchRenderProject.update({ where: { id: projectId }, data: { deletedAt: null } });
      await clearRecycleItem(tx, 'PAIR_RECORD', projectId);
    });
    return { id: projectId, restored: true };
  }

  /**
   * 回收站彻底删除（仅回收站内）：物理删除配对记录及其**全部批量生成内容**
   * （jobs / 首渲快照 / 勾选子集 / 已落盘产物文件），不可恢复。
   * 已付费用与剩余重渲染权限随记录一并消灭，无法追溯——前端须弹不可逆风险警示。
   * 未软删 → 404（回收站外无物理删除入口）；源行已缺失时幂等清理僵尸登记行。
   */
  async purgeProject(scope: OwnerScope, projectId: string) {
    const p = await this.prisma.batchRenderProject.findFirst({
      where: { id: projectId, ...this.projectWhere(scope, 'any') },
      select: { id: true, deletedAt: true },
    });
    if (p && !p.deletedAt) throw err404();
    if (p) {
      // 产物文件尽力删除（对齐 deleteProjectResults 口径；文件缺失/已被清理时忽略）
      const jobs = await this.prisma.renderJob.findMany({ where: { projectId } });
      for (const job of jobs) {
        const list = (job.resultUrls as unknown as { recordId: string; storageKey?: string }[]) ?? [];
        for (const it of list) {
          if (it.storageKey) {
            try {
              await unlink(join(process.cwd(), it.storageKey));
            } catch {
              /* 文件可能已被清理，忽略 */
            }
          }
        }
      }
    }
    await this.prisma.$transaction(async (tx) => {
      if (p) {
        await tx.renderJob.deleteMany({ where: { projectId } });
        await tx.renderSnapshot.deleteMany({ where: { projectId } });
        await tx.guestListSelection.deleteMany({ where: { projectId } });
        await tx.batchRenderProject.delete({ where: { id: projectId } });
      }
      await clearRecycleItem(tx, 'PAIR_RECORD', projectId);
    });
    return { id: projectId, purged: true };
  }

  /* ────────── §9.3 勾选子集 ────────── */

  /**
   * 读取勾选子集（对外契约：**恒等于「快照锁定 ids ∪ 勾选 ids」的去重并集**）。
   *
   * 之所以不直接回显 `selectedRecordIds` 原值：历史数据里可能存在「早于 B3 写入、
   * 未包含全部锁定 ids」的勾选行；统一按并集推导，前端拿到的永远是服务端真值，
   * 与 `projectResults` / `batchGenerate` 的取人口径一致（B3 单一真值）。
   * 因此前端可以放心地「取回 → 编辑 → 原样回传」，不会把已锁定记录漏掉。
   */
  async getSelection(scope: OwnerScope, projectId: string) {
    const p = await this.mustGetProject(scope, projectId);
    const [sel, snap] = await Promise.all([
      this.prisma.guestListSelection.findUnique({ where: { projectId: p.id } }),
      this.prisma.renderSnapshot.findUnique({ where: { projectId: p.id } }),
    ]);
    const selIds = ((sel?.selectedRecordIds as unknown as string[]) ?? []).filter(Boolean).map(String);
    const snapIds = ((snap?.recordIds as unknown as string[]) ?? []).filter(Boolean).map(String);
    return {
      projectId: p.id,
      listId: sel?.listId ?? snap?.listId ?? p.listId,
      selectedRecordIds: this.mergeLockedRecordIds(snapIds, selIds),
      updatedAt: sel?.updatedAt ?? null,
    };
  }

  /**
   * upsert 勾选（B3：多名单累加 + 冻结态少量修改）。
   *
   * 口径：
   *  1. 跨名单放开 —— 传入的 `selectedRecordIds` 可来自**任意本作用域可见名单**，
   *     按记录归属校验所有权（不再按 `listId` 一刀切），故「选择其他宾客名单追加」可行；
   *  2. 锁定记录永不被替换出列表 —— 存在快照时，其 `recordIds` 恒在最终结果中（并集）；
   *  3. 名单锁定裁决（增删分离，不看数量、不区分免费/付费）：
   *     - **新增**（当前并集里没有的 id）：一律放行、不限量 —— 「只要剩余可渲染数量 > 0
   *       就能继续选择其他宾客名单追加」是硬要求，任何新增侧闸门都会破坏它；
   *     - **移除已锁定记录**（快照 `renderSnapshot.recordIds` 中的 id 未出现在本次提交中）：
   *       **直接 409 `RENDERED_RECORD_IMMUTABLE`，不看数量** —— 快照是 `projectResults`
   *       的展示基线，一旦允许移除，已生成请柬的行会从任务列表消失，用户再也看不到、
   *       也预览/重生成不了，直接违背「购买后免费渲染的记录不能变为不可用」；
   *     - **移除未渲染记录**（只在勾选子集里、不在快照里的 id 被取消勾选）：放行，无限制；
   *  4. `listId` 更新为本次传入值（仅作当前浏览上下文），ids 保留**全量**（含锁定部分）；
   *  5. 追加**不因超出剩余额度而拒绝**（超额由生成切片 + `paywalled` 标记处理）。
   */
  async setSelection(scope: OwnerScope, projectId: string, listId: string, ids: string[]) {
    const p = await this.mustGetProject(scope, projectId);
    if (!Array.isArray(ids)) throw err400('INVALID_SELECTION', '勾选数据格式不正确');
    // 名单锁定（消息 F）：已进入批量生成期（state !== 'DRAFT'）且传入 listId 与已绑定名单
    // 不同 → 禁止换绑名单上下文（替换名单）。同一名单追加 / 移除未渲染记录不受影响。
    if (p.state !== 'DRAFT' && listId !== p.listId) {
      throw new HttpException(
        { code: 'PROJECT_FROZEN', message: '该批量任务已进入生成期，不可替换名单（如需调整请新建批量任务）' },
        409,
      );
    }

    // 传入名单必须在本作用域可见（复用名单模块隔离，越权 404）
    await this.guestLists.listRecords(scope, listId, 1, 1);

    const submitted = [...new Set(ids.map((i) => String(i)))].filter(Boolean);
    // 跨名单所有权校验（B3/B4）：记录可来自任意可见名单，但不得越权 / 引用已删记录
    await this.assertRecordsOwned(scope, submitted);

    const snap = await this.prisma.renderSnapshot.findUnique({ where: { projectId: p.id } });
    const lockedIds = ((snap?.recordIds as unknown as string[]) ?? []).filter(Boolean).map(String);

    // 名单锁定（增删分离，最终裁决）：
    // 唯一硬闸门 = 「已生成/已锁定记录被移除」。新增与「移除未渲染记录」均不限量。
    // 不区分免费/付费、不区分有无快照：无快照时 lockedIds 为空，闸门天然不触发。
    if (lockedIds.length) {
      const submittedSet = new Set(submitted);
      const removedLocked = lockedIds.filter((id) => !submittedSet.has(id));
      if (removedLocked.length > 0) {
        throw new HttpException(
          {
            code: SELECTION_LOCK_CODE,
            message: '已生成的宾客不可从名单中移除（如需调整请新建批量任务）',
          },
          409,
        );
      }
    }

    // 并集：锁定记录在前（顺序稳定），新增记录追加在后
    const merged = this.mergeLockedRecordIds(lockedIds, submitted);

    const saved = await this.prisma.guestListSelection.upsert({
      where: { projectId: p.id },
      create: { projectId: p.id, listId, selectedRecordIds: merged as never },
      update: { listId, selectedRecordIds: merged as never },
    });
    return {
      projectId: p.id,
      listId,
      selectedRecordIds: merged,
      count: merged.length,
      updatedAt: saved.updatedAt,
    };
  }

  /** 候选筛选辅助（§9.3）：按单位/桌号/性别过滤出 recordId 与姓名 */
  async candidates(
    scope: OwnerScope,
    projectId: string,
    q: { unit?: string; table_no?: string; gender?: string },
  ) {
    const sel = await this.getSelection(scope, projectId);
    const rows = await this.prisma.guestRecord.findMany({
      where: { listId: sel.listId, deletedAt: null },
      orderBy: { seq: 'asc' },
    });
    const matched: string[] = [];
    const names: Record<string, string> = {};
    for (const r of rows) {
      const d = (r.data ?? {}) as unknown as GuestData;
      if (q.unit && (d.unit ?? '') !== q.unit) continue;
      if (q.table_no && (d.table_no ?? '') !== q.table_no) continue;
      if (q.gender && (d.gender ?? '').toUpperCase() !== q.gender.toUpperCase()) continue;
      matched.push(r.id);
      names[r.id] = d.guest_name ?? '';
    }
    return { matched, names };
  }

  /* ────────── §8.2 / §8.3 / §8.4 渲染 ────────── */

  /**
   * 发起批量渲染（同步建任务 + 后台异步执行）。
   *
   * 配额与锁定在**同一事务 + 咨询锁**内完成，杜绝超卖与重复锁定（B8/E4）。
   * 渲染本身在事务外执行；失败则回滚额度与锁定（全有或全无，B9/E3）。
   */
  async batchGenerate(
    scope: OwnerScope,
    input: { projectId: string; mode?: RenderMode; targetRecordIds?: string[] },
  ) {
    const p = await this.mustGetProject(scope, input.projectId);
    // 收费-only：默认 PAID（不再有 DRAFT 首渲赠样）；RERENDER 为显式重渲。
    // 历史遗留的显式 mode='FREE_SAMPLE' 输入按 PAID 口径扣费，杜绝直连接口白嫖。
    const mode: RenderMode = input.mode ?? 'PAID';
    // ——— 事务：咨询锁 + 校验 + 扣减 + 落快照 ———
    const result = await this.prisma.$transaction(async (tx) => {
      // pg_advisory_xact_lock 返回 void，$queryRaw 无法反序列化 → 用 $executeRaw
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${p.id}::text))`;
      // 每用户 1 RUNNING 闸门（T7）：以用户级咨询锁串行化所有渲染发起，
      // 再查该用户名下是否已有「活跃」RUNNING 任务，有则直接拒绝，杜绝并发叠渲染。
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(('u:' || ${this.renderGateKey(scope)})::text))`;
      const liveRunning = await tx.batchRenderProject.findMany({
        where: this.projectWhere(scope),
        select: { id: true },
      });
      if (liveRunning.length) {
        const running = await tx.renderJob.count({
          where: {
            projectId: { in: liveRunning.map((x) => x.id) },
            status: 'RUNNING',
            updatedAt: { gte: new Date(Date.now() - 10 * 60 * 1000) },
          },
        });
        if (running > 0) {
          throw new ConflictException({ code: 'RENDER_IN_PROGRESS', message: '已有渲染任务进行中，请等待其完成后再发起' });
        }
      }

      const fresh = await tx.batchRenderProject.findUnique({ where: { id: p.id } });
      if (!fresh) throw err404();

      // 人员集合：**恒读快照**（FR-3）；首渲前读勾选子集
      let recordIds: string[];
      let dataByRecordId: Record<string, GuestData>;

      const snap = await tx.renderSnapshot.findUnique({ where: { projectId: p.id } });

      if (snap) {
        // 已锁定：人员集合 = 首渲锁定名单（FR-3，永不被替换出列表）
        //         ∪ 后续勾选追加的跨名单记录（B3 多名单累加，追加在队尾），
        // 但「数据」回源实时名单 —— 使名单修改正确映射到重渲请柬（修复缺陷2）。
        // B4：取数按**实际目标 ids**（不再 `where:{listId}`），跨名单记录才能被渲染。
        // 仅纳入未删除记录；重渲范围/水印在下方 RERENDER 分支约束。
        const sel = await tx.guestListSelection.findUnique({ where: { projectId: p.id } });
        const selected = ((sel?.selectedRecordIds as unknown as string[]) ?? []).filter(Boolean).map(String);
        const allIds = this.mergeLockedRecordIds(
          ((snap.recordIds as unknown as string[]) ?? []).filter(Boolean).map(String),
          selected,
        );
        const liveRows = await tx.guestRecord.findMany({
          where: { deletedAt: null, id: { in: allIds } },
          select: { id: true, data: true },
        });
        dataByRecordId = {};
        for (const r of liveRows) dataByRecordId[r.id] = (r.data ?? {}) as unknown as GuestData;
        recordIds = allIds.filter((id) => dataByRecordId[id]);
      } else {
        const sel = await tx.guestListSelection.findUnique({ where: { projectId: p.id } });
        const subset = ((sel?.selectedRecordIds as unknown as string[]) ?? []).filter(Boolean);
        if (!subset.length) throw err400('EMPTY_SELECTION', '请至少勾选 1 人'); // B2/B16
        //
        // ⚠️ 锁定的是**整个勾选子集**，不是首渲那 3 人：
        // C2 只决定"首渲先渲子集前 3 人"，C3 又要求"付费后可续渲同一锁定名单的其余人员"，
        // 若快照只存 3 人，续渲就永远取不到剩余人员 → 与 C3 冲突。
        // 因此快照记录整个子集（有序），首渲/续渲各取其中未渲部分。
        // B4：跨名单勾选，取数按 ids 而非单一 listId。
        const rows = await tx.guestRecord.findMany({
          where: { deletedAt: null, id: { in: subset } },
          select: { id: true, data: true },
        });
        dataByRecordId = {};
        for (const r of rows) dataByRecordId[r.id] = (r.data ?? {}) as unknown as GuestData;
        // 保持子集顺序（而非 DB 返回顺序）
        recordIds = subset.filter((id) => dataByRecordId[id]);
        if (!recordIds.length) throw err400('EMPTY_SELECTION', '勾选人员不存在或已被删除');
      }

      // 跨名单所有权校验（B4）：目标 ids 可分布在多个名单，但每个都必须归属本作用域可见名单
      await this.assertRecordsOwned(scope, recordIds);

      // 已成功出图的人员集合（用于续渲去重与重渲刷新范围）
      //
      // B1（缺陷修复）：按**条目**统计成功项，而非「只有 SUCCESS job 才把整个
      // targetRecordIds 计入」。旧口径下 PARTIAL job（部分成功）的整体成功项会被漏掉，
      // 导致：免费赠样那 3 条在用户购买人次后不再出现在 `rendered` 中 →
      // 付费用户整批重渲（`eligible.filter(id => rendered.has(id))`）得到空集 →
      // 「预览 / 重新生成」对已出图记录不可用（原本免费渲染的名单记录变得不可操作）。
      const done = await tx.renderJob.findMany({
        where: { projectId: p.id, status: { in: ['SUCCESS', 'PARTIAL'] } },
        select: { targetRecordIds: true, resultUrls: true },
      });
      const rendered = new Set<string>();
      for (const d of done) {
        const items =
          (d.resultUrls as unknown as { recordId?: string; status?: string }[] | null) ?? [];
        const okIds = items
          .filter((it) => it && it.recordId && it.status !== 'failed')
          .map((it) => String(it.recordId));
        if (items.length) {
          // 逐条口径：successItems 并集（已天然排除 failed 条目）；
          // items 存在但全 failed 时 okIds 为空 → 不计入「已渲」，避免失败记录被误判为已出图。
          for (const id of okIds) rendered.add(id);
        } else {
          // 兼容历史 SUCCESS job（无逐条结果落库）：整批计入
          for (const id of ((d.targetRecordIds as unknown as string[]) ?? []).map(String)) {
            rendered.add(id);
          }
        }
      }

      // 重渲染次数计数（RERENDER 上限闸门，仅读历史 SUCCESS/PARTIAL job）：
      // 用于「重新生成」/显式 RERENDER 时拦截超过 RERENDER_LIMIT 次的记录。
      const rerenderCounts = (p.renderCounts as unknown as Record<string, number>) ?? {};

      // 本次实际要渲染的人
      let targets: string[];
      if (mode === 'RERENDER') {
        // C4：模板改版后重渲 —— 刷新而非新增、不消耗配额。
        // v1.4：允许携带 targetRecordIds 仅重渲锁定名单内的指定人（单条失败重做 / 整批刷新均可）；
        // 不传则退化为「重渲已成功出图的全员」（保持旧行为，避免把尚未付费的第 N+1 人渲出，绕过付费闸门）。
        if (input.targetRecordIds?.length) {
          const allow = new Set(recordIds);
          const req = input.targetRecordIds.map(String);
          const bad = req.filter((id) => !allow.has(id));
          if (bad.length) {
            throw err400('INVALID_SELECTION', '目标人员不在可重渲范围内'); // FR-2
          }
          // 重渲上限闸门：记录的「重渲染」次数不得超过 RERENDER_LIMIT 次。
          // 超出 RERENDER_LIMIT 后是否还能继续生成，取决于项目**全局剩余可渲染额度**
          // （与 projectView.remaining 同口径），而非已废弃的 purchasedRerender 计数：
          // 每超出一次消耗 1 个全局额度（见下方事务内的 paidRendered 扣减）。
          //
          // ⚠️ 这里**刻意不**加 `rendered.has(id)` 前置条件（即不要求「该记录已有成功出图 job」）：
          // 本闸门只跑在「显式 targetRecordIds 的 RERENDER」分支，且额外要求 `availRemaining <= 0`，
          // 因此去掉该前置条件只会把行为收窄到一格 ——「记录已用满 5 次计数 AND 全局已无剩余额度」——
          // 不影响 `availRemaining > 0` 的场景，也不影响首渲路径（PAID）。
          // 反之若保留该前置条件：「清理历史 → 行回到 pending 但 renderCounts 持久化为 5」的记录
          // 不在 rendered 集合中 → 绕过闸门进入 targets → 事务内记账遇到 used>=5 && rem<=0
          // 只是 continue（不消耗额度、rc 卡在 5），job 却照建并真实出图 → 直连 API 可无限白嫖。
          const availRemaining = fresh.purchasedHeadcount - (fresh.freeRendered + fresh.paidRendered);
          const exceeded = req.filter((id) => (rerenderCounts[id] ?? 0) >= RERENDER_LIMIT && availRemaining <= 0);
          const ok = req.filter((id) => !exceeded.includes(id));
          if (!ok.length) {
            // 无全局额度 → 提示购买次数（不得谎称命中了每条 5 次上限）；
            // 有额度仍为空集才可能是真正的单条上限场景。
            const message =
              availRemaining <= 0
                ? '生成次数已用完，请购买次数'
                : `该记录重渲染次数已达上限（${RERENDER_LIMIT} 次）`;
            return { empty: true as const, projectId: p.id, mode, message };
          }
          targets = ok;
        } else {
          // 普通「批量生成」按钮（无显式目标）语义 = 续渲锁定名单内**尚未出图**的人员，
          // 已出图者不重复渲染（与「购买人次」成功提示「已出图的人不会重复渲染」一致）。
          // 全部已出图 → 空集 →
          // 下方空批次闸门返回 NO_PENDING：不抛 400、不建 job、前端显示琥珀提示。
          targets = recordIds.filter((id) => !rendered.has(id));
        }
      } else if (input.targetRecordIds?.length) {
        const allow = new Set(recordIds);
        const req = input.targetRecordIds.map(String);
        const bad = req.filter((id) => !allow.has(id));
        if (bad.length) {
          throw err400('INVALID_SELECTION', '目标人员不在锁定名单内，不可跨批次渲染'); // FR-2
        }
        targets = req;
      } else if (snap) {
        targets = recordIds.filter((id) => !rendered.has(id));
      } else {
        targets = recordIds;
      }

      // 水印决策（收费-only）：PAID 无水印 + 2x；RERENDER 保留 purchasedHeadcount<=0
      // 兜底（存量未购人次项目重渲仍带水印，防借 RERENDER 拿去水印专属图）。
      const watermark = mode === 'RERENDER' ? fresh.purchasedHeadcount <= 0 : false;

      // 锁定名单中已无待渲染人员：不抛 400 中断整个批量任务，返回明确空结果，
      // 由调用方优雅跳过当前批次（如续渲时记录均已出图）。
      if (!targets.length) {
        return { empty: true as const, projectId: p.id, mode, message: '锁定名单内已无待渲染人员' };
      }

      // ——— 配额校验（C1 唯一口径，收费-only：totalRenderable = purchasedHeadcount）———
      // 历史遗留的显式 mode='FREE_SAMPLE' 输入一律按 PAID 口径扣费，防直连接口白嫖；
      // 仅 RERENDER 不消耗配额（C4/B14）。
      const paidCap = fresh.purchasedHeadcount;
      // freeRendered 为历史遗留计数（旧「免费赠样」已用值）：不再新增，但仍计入已用口径
      const freeUsed = fresh.freeRendered;
      let paidUsed = fresh.paidRendered;

      if (mode !== 'RERENDER') {
        // 口径统一：room ≡ projectView.remaining（freeRendered 为历史已用，计入消耗）——
        // 杜绝「展示有次数但接口 402 / 展示 0 却能生成」的校验≠展示分歧
        const room = Math.max(0, paidCap - (freeUsed + paidUsed));
        const batch = Math.min(room, targets.length);
        if (batch <= 0) {
          throw new HttpException(
            { code: 'QUOTA_EXCEEDED', message: '渲染次数不足，请购买次数', remaining: room },
            402,
          );
        }
        targets = targets.slice(0, batch);
        paidUsed += batch;
      }

      // ——— 落库：首渲快照（不可变）+ 额度扣减 + 置 LOCKED ———
      if (!snap) {
        await tx.renderSnapshot.create({
          data: {
            projectId: p.id,
            listId: fresh.listId,
            recordIds: recordIds as never,
            renderedData: dataByRecordId as never,
            templateId: fresh.templateId,
            templateVersion: String(Date.now()),
            lockedAt: new Date(),
            variableMapping: (fresh.variableMapping ?? {}) as never,
          },
        });
      }

      const nextState =
        fresh.state === 'DRAFT' ? 'LOCKED' : paidCap > 0 ? 'PAID' : fresh.state;

      // item3：持久化重渲染计数（不随历史清理归零）—— 必须与额度扣减**同一事务**落库。
      // 达到单条上限（RERENDER_LIMIT 次）后再次生成：消耗 1 个**全局剩余可渲染额度**
      // （等价 paidRendered += 1，使 projectView.remaining 减 1），并把该记录的计数重置为
      // 新周期的第 1 次 —— 即「消耗 1 次后再次可重复生成 5 次」。额度不足（rem <= 0）时该条跳过，
      // 保证硬约束 freeRendered + paidRendered <= totalRenderable 恒成立。
      //
      // ⚠️ 刻意放在事务内：`pg_advisory_xact_lock(hashtext(projectId))` 在**提交/回滚时即释放**，
      // 事务外的 update 不持锁，两个并发请求会互相覆盖（lost update）。rc 也必须用事务内读到的
      // `rerenderCounts` 而非事务前快照 p.renderCounts，否则同样存在覆盖窗口。
      const rc: Record<string, number> = { ...rerenderCounts };
      // 用事务内**扣减后**的 freeUsed/paidUsed（而非 fresh.*）：rem 须反映本批次自身已占用的额度。
      // 收费-only：rem 去掉免费赠样层（freeUsed 仅为历史遗留 freeRendered 值，不再新增）。
      let rem = fresh.purchasedHeadcount - (freeUsed + paidUsed);
      let consumed = 0;
      for (const id of targets) {
        const used = rc[id] ?? 0;
        if (used >= RERENDER_LIMIT) {
          if (rem <= 0) continue; // 无额度则不计入（前端已拦截，此处为服务端权威兜底）
          rem -= 1;
          consumed += 1;
          rc[id] = 1; // 重置周期：本次为该记录新一轮 5 次的第 1 次
        } else {
          rc[id] = used + 1;
        }
      }

      await tx.batchRenderProject.update({
        where: { id: p.id },
        data: {
          // 收费-only：不再写 freeRendered 增量（免费层已移除，freeRendered 仅存历史值）；
          // 本批次占用与重渲周期重置的 consumed 统一计入 paidRendered。
          paidRendered: paidUsed + consumed,
          renderCounts: rc as never,
          state: nextState,
          lockedAt: fresh.lockedAt ?? new Date(),
        },
      });

      const job = await tx.renderJob.create({
        data: {
          projectId: p.id,
          status: 'RUNNING',
          mode,
          targetRecordIds: targets as never,
          total: targets.length,
          progress: 0,
          resultUrls: [] as never,
        },
      });

      // 额度扣减 + 重渲染计数已在**本事务内**一次性落库（见上方 update），
      // 事务外不再做任何绝对写，杜绝并发 lost update。
      return { jobId: job.id, projectId: p.id, mode, targets, dataByRecordId, watermark, listId: fresh.listId, templateId: fresh.templateId, mapping: (fresh.variableMapping ?? {}) as Record<string, string> };
    });

    // 空批次：锁定名单中已无待渲染人员 —— 跳过渲染、不创建 job、不抛 400，
    // 返回明确空结果（status=NO_PENDING），由调用方正常处理而非中断整个批量任务。
    if ((result as { empty?: boolean }).empty) {
      const r = result as { empty: true; projectId: string; mode: RenderMode; message?: string };
      return {
        jobId: null,
        projectId: r.projectId,
        mode: r.mode,
        total: 0,
        status: 'NO_PENDING',
        message: r.message ?? '锁定名单内已无待渲染人员',
      };
    }

    const planned = result as {
      jobId: string;
      projectId: string;
      mode: RenderMode;
      targets: string[];
      dataByRecordId: Record<string, GuestData>;
      watermark: boolean;
      listId: string;
      templateId: string;
      mapping: Record<string, string>;
    };

    // 事务外执行耗时渲染（不持锁），失败回滚额度与快照
    void this.runJob(planned, scope).catch(async (err) => {
      await this.rollbackJob(planned, err);
    });

    return { jobId: planned.jobId, projectId: planned.projectId, mode: planned.mode, total: planned.targets.length };
  }

  /** 渲染失败回滚：释放额度、删除快照（全有或全无，B9/E3） */
  private async rollbackJob(
    planned: { jobId: string; projectId: string; mode: RenderMode; targets: string[] },
    err: unknown,
  ) {
    const msg = err instanceof Error ? err.message : String(err);
    try {
      // 回退条数 = 本批目标数 − **实际出图条数**（而非整批 n）：
      // runJob 是逐条隔离的，崩溃前可能已成功出图若干条（resultUrls 逐条落库），
      // 整批回退会把成功条的名额也退掉 → 额度凭空多出来。
      // 失败/未跑完的条才该退（与 runJob 尾部「仅成功条数占额」同口径）。
      const job = await this.prisma.renderJob.findUnique({
        where: { id: planned.jobId },
        select: { resultUrls: true },
      });
      const items =
        (job?.resultUrls as unknown as { recordId?: string; status?: string }[] | null) ?? [];
      const okIds = new Set(
        items
          .filter((it) => it && it.recordId && it.status === 'ok')
          .map((it) => String(it.recordId)),
      );
      const okCount = planned.targets.filter((id) => okIds.has(id)).length;
      const refund = Math.min(
        planned.targets.length,
        Math.max(0, planned.targets.length - okCount),
      );

      // 整段在**同一事务 + 项目级咨询锁**内完成：rollbackJob 与 batchGenerate/runJob
      // 都会写 freeRendered/paidRendered 与 job 状态，拆成多条语句会因读到的
      // 是事务前旧值而少退/多退（历史缺陷），也会与并发生成互相覆盖。
      await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${planned.projectId}::text))`;
        await tx.renderJob.update({
          where: { id: planned.jobId },
          data: { status: 'FAILED', error: msg.slice(0, 500) },
        });
        const p = await tx.batchRenderProject.findUnique({ where: { id: planned.projectId } });
        if (!p) return;
        // 收费-only：回退统一按 paidRendered 单桶（freeRendered 为历史遗留值、不再回退）；
        // RERENDER 本就不占配额，维持不回退。
        await tx.batchRenderProject.update({
          where: { id: planned.projectId },
          data: {
            paidRendered:
              planned.mode === 'RERENDER' ? p.paidRendered : Math.max(0, p.paidRendered - refund),
          },
        });
        // 首渲失败 → 快照与锁定一并撤销，项目回 DRAFT（可重新来过）
        //
        // B2（锁定不可被回滚击穿）：已购人次 / 已发生付费渲染 / 已有快照的项目，
        // 其锁定与快照具**不可变语义** —— 一次渲染失败绝不能把已购名单洗回 DRAFT，
        // 否则用户可用「失败重试」绕过名单锁定（FR-2）并让已购额度对应的名单蒸发。
        // 仅「从未付费渲染、无快照」的项目保留原 DRAFT 重置行为
        // （收费-only 下新建项目不购买即无法建 job，该路径实际不可达，保留为防御性兜底）。
        // 判据沿用**回退前**的 p（与既有语义完全一致）。
        const hasPaidValue = p.purchasedHeadcount > 0 || p.paidRendered > 0;
        const snap = await tx.renderSnapshot.findUnique({
          where: { projectId: planned.projectId },
          select: { projectId: true },
        });
        const lockProtected = hasPaidValue || !!snap;
        if (!lockProtected) {
          const jobs = await tx.renderJob.count({
            where: { projectId: planned.projectId, status: 'SUCCESS' },
          });
          if (jobs === 0) {
            await tx.renderSnapshot.deleteMany({ where: { projectId: planned.projectId } });
            await tx.batchRenderProject.update({
              where: { id: planned.projectId },
              data: { state: 'DRAFT', lockedAt: null, freeRendered: 0, paidRendered: 0 },
            });
          }
        }
      });
    } catch {
      /* 回滚失败不覆盖原始错误 */
    }
  }

  /** 执行渲染任务：个性化 → 服务端截图 → 落私有资产 */
  private async runJob(
    planned: {
      jobId: string;
      projectId: string;
      mode: RenderMode;
      targets: string[];
      dataByRecordId: Record<string, GuestData>;
      watermark: boolean;
      templateId: string;
      listId: string;
      mapping: Record<string, string>;
    },
    scope: OwnerScope,
  ) {
    await this.prisma.renderJob.update({ where: { id: planned.jobId }, data: { status: 'RUNNING' } });

    // 模板 schema（草稿优先，与全站读写口径一致）；归属校验同 §16.6
    const work = await this.mustGetOwnedTemplate(scope, planned.templateId);
    const base = ((work as { draftSchema?: unknown; schema?: unknown }).draftSchema ??
      (work as { schema?: unknown }).schema) as unknown as Project;
    if (!base || !Array.isArray(base.pages)) throw new Error('模板数据为空');

    // D 方案：将项目级「画布点选元素绑定」注入模板，使点选元素成为变量（不回写模板）
    const project = await this.prisma.batchRenderProject.findUnique({ where: { id: planned.projectId } });
    const effectiveBase = applyElementBindings(
      base,
      (project?.elementBindings as unknown as ElementBindings | undefined) ?? {},
    );

    // 映射来源：优先「实时项目映射」(planned.mapping === fresh.variableMapping)，
    // 保证「锁定后重新配对」(S4 / §2.1.1 D4 反转) 在重渲时生效；
    // 仅当实时映射为空才回退快照（兼容首渲前尚未落库的历史数据）。
    // ⚠️ 旧逻辑 `snap.variableMapping ?? planned.mapping` 会在「首渲后重新配对」场景
    // 用过期的快照空映射（{}）覆盖新鲜映射，导致重渲专属请柬空白（缺陷修复）。
    const snap = await this.prisma.renderSnapshot.findUnique({ where: { projectId: planned.projectId } });
    const mapping = ((planned.mapping && Object.keys(planned.mapping).length
      ? planned.mapping
      : snap?.variableMapping) ?? {}) as Record<string, string>;

    // 占位符地区格式化（整批加载一次，进程内 TTL 缓存）：datetime/address 按注册表格式串渲染。
    // 格式串本身由管理员按当前语言单语言录入，locale 仅在格式串缺失时兜底（默认 zh-CN）。
    const fmtCtx = await this.fieldFormat.context();
    const fmt = { ctx: fmtCtx, locale: 'zh-CN' };

    const dir = this.outputDir(scope, planned.projectId, planned.jobId);
    await mkdir(dir, { recursive: true });

    const urls: { recordId: string; name: string; status: 'ok' | 'failed'; storageKey?: string; error?: string }[] = [];
    let done = 0;
    let failed = 0;

    // 限并发（RENDER_CONCURRENCY），避免 puppeteer 并发打爆
    const queue = [...planned.targets];
    const workers = Array.from({ length: Math.min(RENDER_CONCURRENCY, queue.length) }, async () => {
      for (;;) {
        const rid = queue.shift();
        if (!rid) return;
        const data = planned.dataByRecordId[rid] ?? {};
        // 文件名安全化：去掉路径分隔符与 Windows 保留字符
        const name = (data.guest_name ?? 'guest').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40) || 'guest';

        try {
          const schema = personalizeSchema(effectiveBase, { id: rid, data }, mapping, fmt);

          // 付费闸门（§13）：付费去水印 + 2x
          // 水印决策在 batchGenerate 内按模式 + 是否付费用户统一计算后随 planned 下传，
          // 存量未购人次项目重渲兜底带水印（安全约束，防止借 RERENDER 拿去水印专属图）。
          const watermark = planned.watermark;
          // 全局信号量（T7）：跨所有 job 限制同时进行的 puppeteer 渲染数，
          // 单条渲染（建会话 + 截图）整体占信号量，避免多 job 并发叠满打爆机器。
          await renderSemaphore.acquire();
          try {
            const { token } = await this.exportService.prepareSchema(schema, scope.userId, {
              watermark,
              scale: watermark ? 1 : 2,
            });
            // 超时闸门（E3）：渲染页不可达 / puppeteer 卡死时也必须失败并释放配额
            const { buffer } = await withTimeout(
              this.exportService.renderImage({ token, mode: 'current', page: 0, format: 'png' }),
              RENDER_PER_ITEM_TIMEOUT_MS,
              `渲染「${name}」超时`,
            );

            const fileName = `${String(done + 1).padStart(3, '0')}-${name}-${createHash('sha1').update(rid).digest('hex').slice(0, 8)}.png`;
            const abs = join(dir, fileName);
            await writeFile(abs, buffer);

            urls.push({
              recordId: rid,
              name: data.guest_name ?? '',
              status: 'ok',
              storageKey: relative(process.cwd(), abs).replace(/\\/g, '/'),
            });
          } finally {
            renderSemaphore.release();
          }
        } catch (e) {
          // 逐人隔离：单条失败仅标记该条 failed 并继续，整 job 不因个别失败而中断（v1.4）
          failed += 1;
          urls.push({
            recordId: rid,
            name: data.guest_name ?? '',
            status: 'failed',
            error: (e instanceof Error ? e.message : String(e)).slice(0, 300),
          });
        }
        done += 1;
        await this.prisma.renderJob.update({
          where: { id: planned.jobId },
          data: { progress: done, resultUrls: urls as never },
        });
      }
    });

    await Promise.all(workers);

    // 结果按目标顺序输出（并发完成后重排，保证出图顺序 == 名单顺序）
    const order = new Map(planned.targets.map((id, i) => [id, i]));
    urls.sort((a, b) => (order.get(a.recordId) ?? 0) - (order.get(b.recordId) ?? 0));

    // 终态：全部成功 → SUCCESS；部分失败 → PARTIAL（新增）；全部失败 → FAILED
    const okCount = urls.filter((u) => u.status === 'ok').length;
    const finalStatus = failed === 0 ? 'SUCCESS' : okCount === 0 ? 'FAILED' : 'PARTIAL';
    await this.prisma.renderJob.update({
      where: { id: planned.jobId },
      data: { status: finalStatus, progress: urls.length, resultUrls: urls as never },
    });

    // 配额（C1，收费-only）：仅**成功条数**占用名额；失败条在收尾时回退 paidRendered
    // 单桶，避免占用付费名额（freeRendered 为历史遗留、不再回退；
    // RERENDER 本就不占配额，无需回退）。
    if (failed > 0 && planned.mode !== 'RERENDER') {
      const cur = await this.prisma.batchRenderProject.findUnique({ where: { id: planned.projectId } });
      if (cur) {
        const dec = Math.min(failed, cur.paidRendered);
        if (dec > 0) {
          await this.prisma.batchRenderProject.update({
            where: { id: planned.projectId },
            data: { paidRendered: cur.paidRendered - dec },
          });
        }
      }
    }
  }

  /**
   * 断点续跑（T6）：仅重渲某 job 内「未成功」（failed / 缺失）的记录。
   *
   * 设计要点：
   *  - 读取该 job 的 `resultUrls`，把 `status !== 'ok'` 的 recordId 从目标集剔除，
   *    仅对失败/缺失项开新 job 重渲（复用 runJob + rollbackJob 全部既有机制）。
   *  - 配额：失败记录此前已在 runJob 尾部被回退（failed>0 时按桶扣减），
   *    故此处重渲属「净新占用」——非 RERENDER 模式需重新占额，成功则计入、
   *    再失败则由 rollbackJob 再次回退，不会重复占用也不会漏计。
   *  - 不重渲已成功项，避免赠样/付费名额被成功记录二次消耗。
   *  - 越权一律 404（mustGetProject 走作用域隔离唯一入口）。
   */
  async resumeJob(scope: OwnerScope, jobId: string) {
    const job = await this.prisma.renderJob.findUnique({ where: { id: jobId } });
    if (!job) throw err404();
    await this.mustGetProject(scope, job.projectId); // 越权 404

    const allTargets = ((job.targetRecordIds as unknown as string[]) ?? []).map(String);
    const results = ((job.resultUrls as unknown as { recordId: string; status?: string }[]) ?? []);
    const okSet = new Set(results.filter((r) => r.status === 'ok').map((r) => r.recordId));
    let failedIds = allTargets.filter((id) => !okSet.has(id));
    if (!failedIds.length) {
      throw err400('NOTHING_TO_RESUME', '该任务已全部成功，无需续跑');
    }

    const mode = ((job.mode as RenderMode) ?? 'RERENDER') as RenderMode;

    const planned = await this.prisma.$transaction(async (tx) => {
      // pg_advisory_xact_lock 返回 void，$queryRaw 无法反序列化 → 用 $executeRaw
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${job.projectId}::text))`;
      // 每用户 1 RUNNING 闸门（T7）：与 batchGenerate 同口径，串行化发起并拒绝并发续跑
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(('u:' || ${this.renderGateKey(scope)})::text))`;
      const liveRunning = await tx.batchRenderProject.findMany({
        where: this.projectWhere(scope),
        select: { id: true },
      });
      if (liveRunning.length) {
        const running = await tx.renderJob.count({
          where: {
            projectId: { in: liveRunning.map((x) => x.id) },
            status: 'RUNNING',
            updatedAt: { gte: new Date(Date.now() - 10 * 60 * 1000) },
          },
        });
        if (running > 0) {
          throw new ConflictException({ code: 'RENDER_IN_PROGRESS', message: '已有渲染任务进行中，请等待其完成后再续跑' });
        }
      }

      const fresh = await tx.batchRenderProject.findUnique({ where: { id: job.projectId } });
      if (!fresh) throw err404();
      const snap = await tx.renderSnapshot.findUnique({ where: { projectId: job.projectId } });
      if (!snap) throw err400('NO_SNAPSHOT', '缺少渲染快照，无法续跑');

      // 续跑目标必须仍在锁定名单内（FR-2 防跨批次）
      const recordIds = (snap.recordIds as unknown as string[]) ?? [];
      const allow = new Set(recordIds);
      const bad = failedIds.filter((id) => !allow.has(id));
      if (bad.length) throw err400('INVALID_SELECTION', '续跑目标不在锁定名单内，不可跨批次渲染');

      // ——— 配额（C1 唯一口径，收费-only），仅非 RERENDER 模式重新占用 ———
      // 历史遗留的 mode='FREE_SAMPLE' job 续跑一律按 PAID 口径扣费，防直连接口白嫖。
      let paidUsed = fresh.paidRendered;
      if (mode !== 'RERENDER') {
        // 口径统一（同 batchGenerate）：freeRendered 计入已用，room ≡ projectView.remaining
        const room = Math.max(0, fresh.purchasedHeadcount - (fresh.freeRendered + paidUsed));
        const batch = Math.min(room, failedIds.length);
        if (batch <= 0) {
          throw new HttpException({ code: 'QUOTA_EXCEEDED', message: '渲染次数不足，请购买次数', remaining: room }, 402);
        }
        failedIds = failedIds.slice(0, batch);
        paidUsed += batch;
      }
      // RERENDER 不占配额（C4/B14）

      if (!failedIds.length) throw err400('NOTHING_TO_RESUME', '无可用续跑额度');

      await tx.batchRenderProject.update({
        where: { id: job.projectId },
        data: { paidRendered: paidUsed },
      });

      const newJob = await tx.renderJob.create({
        data: {
          projectId: job.projectId,
          status: 'RUNNING',
          mode,
          targetRecordIds: failedIds as never,
          total: failedIds.length,
          progress: 0,
          resultUrls: [] as never,
        },
      });

      // 数据回源实时名单（与 batchGenerate 一致，修复缺陷2：名单修改能映射到续跑重渲）
      // B4：按 ids 取数（跨名单累加后记录可能不属于 fresh.listId），不再按单一 listId 过滤
      const liveRows = await tx.guestRecord.findMany({
        where: { deletedAt: null, id: { in: failedIds } },
        select: { id: true, data: true },
      });
      const dataByRecordId: Record<string, GuestData> = {};
      for (const r of liveRows) dataByRecordId[r.id] = (r.data ?? {}) as unknown as GuestData;
      // 水印决策（收费-only）：PAID 无水印；RERENDER 保留 purchasedHeadcount<=0 兜底
      const watermark = mode === 'RERENDER' ? fresh.purchasedHeadcount <= 0 : false;

      return {
        jobId: newJob.id,
        projectId: job.projectId,
        mode,
        targets: failedIds,
        dataByRecordId,
        watermark,
        listId: fresh.listId,
        templateId: fresh.templateId,
        mapping: (fresh.variableMapping ?? {}) as Record<string, string>,
      };
    });

    // 事务外执行耗时渲染（不持锁），失败回滚额度与快照（复用 rollbackJob）
    void this.runJob(planned, scope).catch(async (err) => {
      await this.rollbackJob(planned, err);
    });

    return {
      jobId: planned.jobId,
      projectId: planned.projectId,
      mode: planned.mode,
      total: planned.targets.length,
      resumedFrom: jobId,
    };
  }

  /**
   * 僵尸任务回收（T6）：服务启动时扫描「运行超时」的 RUNNING 任务，
   * 置为 FAILED 并回退其「未成功部分」的配额，避免看门狗/进程崩溃后
   * 任务永久停在 RUNNING、额度被占死、用户无法重试。
   *
   * 回收口径：以该 job 的 `targetRecordIds` 总数减去 `resultUrls` 中 `status==='ok'`
   * 的条数 = 未成功条数，仅回退这部分配额（已成功项仍占额，符合 C1 口径）。
   * RERENDER 任务不占配额，无需回退。
   */
  async recoverZombieJobs(timeoutMs: number = 10 * 60 * 1000) {
    const cutoff = new Date(Date.now() - timeoutMs);
    const zombies = await this.prisma.renderJob.findMany({
      where: { status: 'RUNNING', updatedAt: { lt: cutoff } },
    });
    for (const z of zombies) {
      try {
        const targets = ((z.targetRecordIds as unknown as string[]) ?? []).length;
        const results = ((z.resultUrls as unknown as { recordId: string; status?: string }[]) ?? []);
        const okCount = results.filter((r) => r.status === 'ok').length;
        const failedCount = Math.max(0, targets - okCount);
        const mode = (z.mode as RenderMode) ?? 'RERENDER';

        await this.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${z.projectId}::text))`;
          const p = await tx.batchRenderProject.findUnique({ where: { id: z.projectId } });
          if (p && failedCount > 0 && mode !== 'RERENDER') {
            // 收费-only：回退统一按 paidRendered 单桶（freeRendered 为历史遗留、不再回退）
            await tx.batchRenderProject.update({
              where: { id: z.projectId },
              data: { paidRendered: Math.max(0, p.paidRendered - failedCount) },
            });
          }
          await tx.renderJob.update({
            where: { id: z.id },
            data: { status: 'FAILED', error: '运行超时，已由启动回收任务置为失败' },
          });
        });
      } catch {
        /* 单条回收失败不阻断其余 */
      }
    }
    return { recovered: zombies.length };
  }

  /** 私有资产输出目录（SELF 按用户，CLIENT/ORG 按组织，§13） */
  private outputDir(scope: OwnerScope, projectId: string, jobId: string): string {
    const base =
      scope.ownerType === 'SELF'
        ? join(PRIVATE_ROOT, 'users', scope.userId)
        : join(PRIVATE_ROOT, 'orgs', scope.orgId ?? scope.userId);
    return join(base, 'invitations', projectId, jobId);
  }

  /* ────────── 任务查询 ────────── */

  async getJob(scope: OwnerScope, jobId: string) {
    const job = await this.prisma.renderJob.findUnique({ where: { id: jobId } });
    if (!job) throw err404();
    await this.mustGetProject(scope, job.projectId); // 归属校验（越权 404）
    return {
      id: job.id,
      projectId: job.projectId,
      status: job.status,
      mode: job.mode,
      progress: job.progress,
      total: job.total,
      targetRecordIds: (job.targetRecordIds as unknown as string[]) ?? [],
      results: ((job.resultUrls as unknown as { recordId: string; name: string; storageKey?: string; status?: string; error?: string }[]) ?? []).map(
        (r) => ({
          recordId: r.recordId,
          name: r.name,
          status: r.status ?? 'ok',
          url: r.status === 'failed' ? null : `/api/invitations/jobs/${job.id}/files/${r.recordId}`,
          error: r.error ?? null,
        }),
      ),
      error: job.error,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    };
  }

  /** 取任务内某位受邀者的图（鉴权下载，不公开静态暴露） */
  async getJobFile(scope: OwnerScope, jobId: string, recordId: string) {
    const job = await this.prisma.renderJob.findUnique({ where: { id: jobId } });
    if (!job) throw err404();
    await this.mustGetProject(scope, job.projectId);
    const list = ((job.resultUrls as unknown as { recordId: string; storageKey: string }[]) ?? []);
    const hit = list.find((r) => r.recordId === recordId);
    if (!hit) throw err404();
    return { buffer: await readFile(join(process.cwd(), hit.storageKey)) };
  }

  /**
   * 构建邀请批次归档 Zip（T9，§7 分发模块）。
   * - 图片统一放在 `images/` 子目录（归档层级，避免与清单混在根）；
   * - 根目录附 `manifest.json`：记录 projectId / templateId / listId / 生成时间 / 逐人清单（文件名+状态），
   *   便于二次分发、溯源与跨端还原。
   * - 失败项不入档；同名文件按序号兜底防覆盖。
   */
  private async buildInvitationArchive(
    meta: { projectId: string; templateId?: string | null; listId?: string | null; mode?: string | null; title?: string | null },
    items: { recordId: string; name: string; storageKey: string; status: string }[],
  ): Promise<Buffer> {
    const entries: { name: string; data: Buffer }[] = [];
    const used = new Set<string>();
    const records: { recordId: string; name: string; file: string; status: string }[] = [];
    for (const it of items) {
      if (it.status === 'failed') continue;
      let fname = basename(it.storageKey);
      if (used.has(fname)) fname = `${String(entries.length + 1).padStart(3, '0')}-${fname}`;
      used.add(fname);
      const arcName = `images/${fname}`;
      entries.push({ name: arcName, data: await readFile(join(process.cwd(), it.storageKey)) });
      records.push({ recordId: it.recordId, name: it.name, file: arcName, status: 'ok' });
    }
    if (!entries.length) throw err400('NOTHING_TO_ZIP', '没有可打包的图片');
    const manifest = {
      app: 'TAKLIP-Cloud',
      type: 'invitation-batch',
      projectId: meta.projectId,
      templateId: meta.templateId ?? null,
      listId: meta.listId ?? null,
      mode: meta.mode ?? null,
      title: meta.title ?? null,
      generatedAt: new Date().toISOString(),
      total: records.length,
      records,
    };
    entries.push({ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') });
    return zipStore(entries);
  }

  /**
   * 打包整个任务的结果图为 Zip（§7 分发模块）。
   * 文件名按「序号-姓名.png」重名兜底，同名自动加序号避免互相覆盖。
   * v1.4：支持 `recordIds` 子集过滤（不传则打包全部成功图）。T9：统一 `images/` 目录 + manifest.json。
   */
  async zipJob(scope: OwnerScope, jobId: string, recordIds?: string[]) {
    const job = await this.prisma.renderJob.findUnique({ where: { id: jobId } });
    if (!job) throw err404();
    const p = await this.mustGetProject(scope, job.projectId);
    if (job.status !== 'SUCCESS' && job.status !== 'PARTIAL') throw err400('NOT_READY', '任务尚未完成，暂不可打包下载');

    const want = recordIds && recordIds.length ? new Set(recordIds.map(String)) : null;
    const list = ((job.resultUrls as unknown as { recordId: string; name: string; storageKey: string; status?: string }[]) ?? []);
    const items = list
      .filter((it) => it.status !== 'failed' && (!want || want.has(it.recordId)))
      .map((it) => ({ recordId: it.recordId, name: it.name, storageKey: it.storageKey, status: it.status ?? 'ok' }));
    return this.buildInvitationArchive(
      { projectId: p.id, templateId: p.templateId, listId: p.listId, mode: job.mode, title: null },
      items,
    );
  }

  /**
   * 聚合某项目下所有渲染任务的逐人状态（v1.4，§18.3）。
   * 跨 job 合并，按锁定快照 recordIds 顺序返回，供用户端「逐人任务表」统一展示。
   * 后生成的 job（如 RERENDER 重渲）覆盖先前的同人结果。
   */
  async projectResults(scope: OwnerScope, projectId: string) {
    const p = await this.mustGetProject(scope, projectId);
    const renderCountsMap = (p.renderCounts as unknown as Record<string, number>) ?? {};
    const snap = await this.prisma.renderSnapshot.findUnique({ where: { projectId: p.id } });
    const snapIds = ((snap?.recordIds as unknown as string[]) ?? []).filter(Boolean).map(String);
    // B3 多名单累加：锁定 ids（在前）∪ 勾选子集新增 ids（追加），与 batchGenerate 同口径，
    // 保证「追加的跨名单宾客」也能出现在任务列表中。
    const sel = await this.prisma.guestListSelection.findUnique({ where: { projectId: p.id } });
    const selIds = ((sel?.selectedRecordIds as unknown as string[]) ?? []).filter(Boolean).map(String);
    const recordIds = this.mergeLockedRecordIds(snapIds, selIds);
    const renderedData = ((snap?.renderedData as unknown as Record<string, GuestData>) ?? {}) as Record<string, GuestData>;

    const jobs = await this.prisma.renderJob.findMany({
      where: { projectId: p.id },
      orderBy: { createdAt: 'asc' },
    });
    const byId = new Map<string, { recordId: string; name: string | null; status: string; url: string | null; error: string | null; jobCreatedAt: Date }>();
    for (const job of jobs) {
      const list = ((job.resultUrls as unknown as { recordId: string; name: string; storageKey?: string; status?: string; error?: string }[]) ?? []);
      for (const it of list) {
        byId.set(it.recordId, {
          recordId: it.recordId,
          name: it.name || null,
          status: it.status ?? 'ok',
          url: it.status === 'failed' ? null : `/api/invitations/jobs/${job.id}/files/${it.recordId}`,
          error: it.error ?? null,
          jobCreatedAt: job.createdAt,
        });
      }
    }

    // 每条记录重渲染次数（item3：从持久字段读取，不随历史清理归零）

    // 一次性拉取所有人员原始 data：既用于快照未覆盖时的姓名回源，
    // 也供前端编辑弹窗回填（data）与字段展示（fields）。
    const recs = await this.prisma.guestRecord.findMany({
      where: { id: { in: recordIds }, deletedAt: null },
      select: { id: true, data: true },
    });
    const dataById: Record<string, any> = {};
    const nameById: Record<string, string> = {};
    for (const r of recs) {
      const d = (r.data ?? {}) as unknown as GuestData;
      dataById[r.id] = r.data ?? {};
      if (d.guest_name) nameById[r.id] = d.guest_name;
    }

    // 字段设计：以所选名单的真实列定义为准（item5），columnDefs 非空直接用、否则从真实记录推导兜底。
    const guestList = await this.prisma.guestList.findUnique({ where: { id: p.listId } });
    const fieldDefs: GuestFieldDef[] = await this.resolveListColumnDefs(guestList, p.listId);

    // 「修改上限 = 总记录数 × 10%」闸门依据（editGuestRecordForProject 复用同口径）。
    const parsedEditedIds = this.parseEditedRecordIds(p.editedRecordIds);
    const editLimit = Math.ceil(recordIds.length * 0.1);

    const order = new Map(recordIds.map((id, i) => [id, i]));
    // B5：剩余额度槽位（与 projectView.remaining 同口径），按行序依次分配：
    //  - 已渲染（有 ok 结果）的行：不占槽（其名额在生成时已扣）；
    //  - 失败行：不占槽（生成收尾已回退配额，可续跑/重渲）；
    //  - 未渲染行：槽位充足则占 1 槽（可生成），否则标记 `paywalled: true`（超额，需购买人次）。
    let slots = this.projectView(p).remaining;
    const rows = recordIds.map((id) => {
      const hit = byId.get(id);
      const name = hit?.name ?? renderedData[id]?.guest_name ?? nameById[id] ?? null;
      const renderedOk = !!hit && hit.status !== 'failed';
      const failedRow = hit?.status === 'failed';
      let paywalled = false;
      if (!renderedOk && !failedRow) {
        if (slots > 0) slots -= 1;
        else paywalled = true;
      }
      return {
        recordId: id,
        name,
        status: hit?.status ?? 'pending',
        url: hit?.url ?? null,
        error: hit?.error ?? null,
        paywalled,
        rerenders: renderCountsMap[id] ?? 0,
        taskName: this.formatTaskTs(byId.get(id)?.jobCreatedAt ?? p.createdAt),
        fields: fieldDefs.map((def) => ({
          key: def.key,
          label: def.label,
          value: (dataById[id]?.[def.key] ?? '').toString(),
        })),
        data: (dataById[id] ?? {}) as Record<string, unknown>,
      };
    });
    rows.sort((a, b) => (order.get(a.recordId) ?? 0) - (order.get(b.recordId) ?? 0));
    return {
      projectId: p.id,
      total: recordIds.length,
      rerenderLimit: RERENDER_LIMIT,
      purchasedRerender: p.purchasedRerender,
      remaining: this.projectView(p).remaining,
      totalRenderable: p.purchasedHeadcount,
      editedRecordIds: parsedEditedIds,
      editLimit,
      results: rows,
    };
  }

  /**
   * 单独编辑某宾客记录（历史任务编辑弹窗的落库点）。
   * 闸门：「修改上限 = 总记录数 × 10%」——已编辑集合长度达到上限且本次记录未编辑过则拒绝。
   * 受作用域隔离（mustGetProject 越权 404）与记录归属（须属本项目 recordIds）约束。
   */
  async editGuestRecordForProject(
    scope: OwnerScope,
    projectId: string,
    recordId: string,
    incoming: Record<string, unknown>,
  ) {
    const p = await this.mustGetProject(scope, projectId);
    // 复用 projectResults 同口径：锁定快照 ids ∪ 勾选子集 ids
    const snap = await this.prisma.renderSnapshot.findUnique({ where: { projectId: p.id } });
    const snapIds = ((snap?.recordIds as unknown as string[]) ?? []).filter(Boolean).map(String);
    const sel = await this.prisma.guestListSelection.findUnique({ where: { projectId: p.id } });
    const selIds = ((sel?.selectedRecordIds as unknown as string[]) ?? []).filter(Boolean).map(String);
    const recordIds = this.mergeLockedRecordIds(snapIds, selIds);

    if (!recordIds.includes(recordId)) throw new NotFoundException('宾客记录不属于该项目');

    // 名单人员信息冻结闸门（消息 F）：已进入批量生成期（state !== 'DRAFT'）且本记录
    // 已在首渲快照 recordIds 中（已出图）→ 不可改，防改后免费重渲出不同请柬规避付费。
    if (p.state !== 'DRAFT' && snapIds.includes(recordId)) {
      throw new HttpException(
        { code: SELECTION_LOCK_CODE, message: '该人员已生成专属请柬，不可修改信息（如需调整请新建批量任务）' },
        409,
      );
    }

    const editedIds = this.parseEditedRecordIds(p.editedRecordIds);
    const limit = Math.ceil(recordIds.length * 0.1);
    // 永久锁住：已修改过的记录不允许再次修改
    if (editedIds.includes(recordId)) {
      throw new BadRequestException('该记录已修改，已锁定，不可再次修改');
    }
    // 修改上限 = 总记录数 × 10%（不允许大批量修改）
    if (editedIds.length >= limit) {
      throw new BadRequestException(`修改次数已达上限（${limit} 条，占总记录数 10%），不可再修改`);
    }

    const existing = await this.prisma.guestRecord.findFirst({ where: { id: recordId, deletedAt: null } });
    if (!existing) throw new NotFoundException('宾客记录不存在');

    const base = (existing.data ?? {}) as Record<string, unknown>;
    const merged = { ...base, ...(incoming ?? {}) } as Record<string, unknown>;
    await this.prisma.guestRecord.update({
      where: { id: recordId },
      data: { data: merged as never },
    });

    if (!editedIds.includes(recordId)) {
      editedIds.push(recordId);
      await this.prisma.batchRenderProject.update({
        where: { id: p.id },
        data: { editedRecordIds: editedIds as never },
      });
    }
    return { ok: true, editedCount: editedIds.length, editLimit: limit };
  }

  /**
   * 跨 job 打包某项目的指定人员图片为 Zip（v1.4，§18.4）。
   * 不传 recordIds 则打包全部成功图。
   */
  async zipProject(scope: OwnerScope, projectId: string, recordIds?: string[]) {
    const p = await this.mustGetProject(scope, projectId);
    const jobs = await this.prisma.renderJob.findMany({ where: { projectId: p.id } });
    const want = recordIds && recordIds.length ? new Set(recordIds.map(String)) : null;
    const items: { recordId: string; name: string; storageKey: string; status: string }[] = [];
    for (const job of jobs) {
      const list = ((job.resultUrls as unknown as { recordId: string; name: string; storageKey: string; status?: string }[]) ?? []);
      for (const it of list) {
        if (it.status === 'failed') continue;
        if (want && !want.has(it.recordId)) continue;
        items.push({ recordId: it.recordId, name: it.name, storageKey: it.storageKey, status: it.status ?? 'ok' });
      }
    }
    return this.buildInvitationArchive(
      { projectId: p.id, templateId: p.templateId, listId: p.listId, mode: null, title: null },
      items,
    );
  }

  /**
   * 删除某项目指定人员的生成记录（v1.4，§18.4）。
   * 遍历项目下全部 job，移除匹配 recordIds 的 resultUrls 条目并**尽力删除**私有资产文件，同步各 job 进度；
   * **不退还已消耗配额**（删除 ≠ 释放名额，重渲走 RERENDER 免费）。
   */
  async deleteProjectResults(scope: OwnerScope, projectId: string, recordIds: string[]) {
    if (!Array.isArray(recordIds) || !recordIds.length) throw err400('INVALID_PARAMS', 'recordIds 必填');
    await this.mustGetProject(scope, projectId);
    const del = new Set(recordIds.map(String));
    const jobs = await this.prisma.renderJob.findMany({ where: { projectId } });
    let removed = 0;
    for (const job of jobs) {
      const list = ((job.resultUrls as unknown as { recordId: string; storageKey?: string; status?: string }[]) ?? []);
      const kept = list.filter((it) => !del.has(it.recordId));
      if (kept.length === list.length) continue;
      // 尽力删除已落盘的私有文件
      for (const it of list) {
        if (del.has(it.recordId) && it.storageKey) {
          try {
            await unlink(join(process.cwd(), it.storageKey));
          } catch {
            /* 文件可能已被清理，忽略 */
          }
        }
      }
      removed += list.length - kept.length;
      await this.prisma.renderJob.update({
        where: { id: job.id },
        // 全部条目被清除 → 该 job 不再计入「已渲」集合，置 CLEARED，
        // 使对应记录恢复为可重新生成状态（修复「删除历史后批量生成报已无待渲染人员」）；
        // 仅部分条目被清除 → 保留 SUCCESS/PARTIAL，其余已渲记录仍有效。
        data: kept.length === 0
          ? { resultUrls: kept as never, progress: 0, status: 'CLEARED' }
          : { resultUrls: kept as never, progress: kept.length },
      });
    }
    return { removed, projectId };
  }

  /**
   * 计算每条记录的「重渲染次数」（RERENDER 上限闸门依据）。
   * 口径：按 createdAt 顺序扫描项目下全部 SUCCESS/PARTIAL job，对 `mode === 'RERENDER'`
   * 且成功(ok)的 recordId，若其在更早的 job 中已成功出图过，则记为一次重渲染。
   * 首渲（无论 FREE_SAMPLE/PAID，或免费用户续渲未出图的 RERENDER）不计入；
   * 被 `deleteProjectResults` 置为 CLEARED 的 job 不在此范围，故「清理历史」会自然清零重渲计数。
   */
  private async computeRerenderCounts(projectId: string): Promise<Record<string, number>> {
    const jobs = await this.prisma.renderJob.findMany({
      where: { projectId, status: { in: ['SUCCESS', 'PARTIAL'] } },
      orderBy: { createdAt: 'asc' },
      select: { mode: true, resultUrls: true },
    });
    const previouslyRendered = new Set<string>();
    const counts: Record<string, number> = {};
    for (const job of jobs) {
      const items = ((job.resultUrls as unknown as { recordId?: string; status?: string }[]) ?? [])
        .filter((it) => it && it.recordId && it.status !== 'failed');
      const mode = ((job.mode as RenderMode) ?? 'RERENDER') as RenderMode;
      for (const it of items) {
        const id = String(it.recordId);
        if (mode === 'RERENDER' && previouslyRendered.has(id)) {
          counts[id] = (counts[id] ?? 0) + 1;
        }
        previouslyRendered.add(id);
      }
    }
    return counts;
  }

  async listJobs(scope: OwnerScope, projectId?: string) {
    const where: Record<string, unknown> = projectId
      ? { projectId }
      : { projectId: { in: (await this.prisma.batchRenderProject.findMany({ where: this.projectWhere(scope), select: { id: true } })).map((p) => p.id) } };
    // 排除「已清理」(CLEARED) 的 job：它们代表被删除的生成历史，无结果可展示，
    // 不应再出现在任务列表中（避免用户看到已清空的旧批次）。
    where.status = { not: 'CLEARED' };
    const rows = await this.prisma.renderJob.findMany({ where, orderBy: { createdAt: 'desc' }, take: 50 });
    return rows.map((j) => ({
      id: j.id,
      projectId: j.projectId,
      status: j.status,
      mode: j.mode,
      progress: j.progress,
      total: j.total,
      createdAt: j.createdAt,
      updatedAt: j.updatedAt,
    }));
  }

  /* ────────── §8.3 购买人次（Slice H） ────────── */

  /**
   * 写入已购人次 `N`（支付成功后由订单回调调用）。
   * 额度挂在 **项目 / clientId 维度**（D2），与 SP 自身会员权益解耦。
   */
  async purchase(scope: OwnerScope, projectId: string, headcount: number, kind: 'headcount' | 'rerender' = 'headcount') {
    const p = await this.mustGetProject(scope, projectId);
    const n = Math.floor(headcount);
    if (!Number.isFinite(n) || n <= 0) throw err400('INVALID_HEADCOUNT', '购买数量必须为正整数');
    if (n > 100000) throw err400('INVALID_HEADCOUNT', '单次购买数量过大');

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${p.id}::text))`;
      const fresh = await tx.batchRenderProject.findUnique({ where: { id: p.id } });
      if (!fresh) throw err404();
      if (kind === 'rerender') {
        // 购买额外重渲染额度（免费 5 次之外）
        return tx.batchRenderProject.update({
          where: { id: p.id },
          data: { purchasedRerender: fresh.purchasedRerender + n, state: 'PAID' },
        });
      }
      // 新上限不得低于已渲染人数（B12：只累加，不回退）
      const next = fresh.purchasedHeadcount + n;
      return tx.batchRenderProject.update({
        where: { id: p.id },
        data: { purchasedHeadcount: next, state: 'PAID' },
      });
    });
    return this.projectView(updated);
  }

  /* ────────── 记录解锁（用户修正：仅扣币重置，不渲染） ────────── */

  /**
   * 解锁单条已达重渲上限（rc >= RERENDER_LIMIT）的记录：
   * 消耗 1 个全局剩余额度（paidRendered += 1），把该记录的重渲计数**重置为 0**
   * （恢复满额 RERENDER_LIMIT 次机会），**不创建渲染 job、不出图**。
   *
   * 与 batchGenerate 的 RERENDER 超限路径的区别：后者是「扣 1 币 + rc 重置为 1 +
   * 顺带渲染一次」（rc=1 因为那次渲染本身占用新周期第 1 次）；本方法是纯购买重渲机会，
   * 没有任何渲染发生，故 rc 归零 —— 用户在确认框确认后期望记录回到「可重渲」态，
   * 而不是被强制立即出图（用户 2026-10-14 修正）。
   *
   * 事务 + 项目级咨询锁（与 purchase / batchGenerate 同口径）：校验与扣减原子完成，防超卖。
   *   - 未达上限（used < RERENDER_LIMIT）→ 409 NOT_AT_LIMIT（无需解锁，防误扣币）
   *   - 无剩余额度（room <= 0）→ 402 QUOTA_EXCEEDED（body 带 remaining，前端引导购买）
   */
  async unlockRecord(scope: OwnerScope, projectId: string, recordId: string) {
    const p = await this.mustGetProject(scope, projectId);
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${p.id}::text))`;
      const fresh = await tx.batchRenderProject.findUnique({ where: { id: p.id } });
      if (!fresh) throw err404();
      const rc: Record<string, number> = {
        ...((fresh.renderCounts as unknown as Record<string, number>) ?? {}),
      };
      const used = rc[recordId] ?? 0;
      if (used < RERENDER_LIMIT) {
        throw new ConflictException({ code: 'NOT_AT_LIMIT', message: '该记录未达重渲上限，无需解锁' });
      }
      // 收费-only：剩余额度 = 已购 −（历史 freeRendered + paidRendered），与 projectView.remaining 同口径
      const room = fresh.purchasedHeadcount - (fresh.freeRendered + fresh.paidRendered);
      if (room <= 0) {
        throw new HttpException(
          { code: 'QUOTA_EXCEEDED', message: '请柬币不足，请先购买', remaining: Math.max(0, room) },
          402,
        );
      }
      rc[recordId] = 0; // 恢复满额 5 次机会（该记录不再处于锁定态）
      return tx.batchRenderProject.update({
        where: { id: p.id },
        data: { paidRendered: fresh.paidRendered + 1, renderCounts: rc as never },
      });
    });
    return this.projectView(updated);
  }

  /** 模板变量体检：列出模板用到的变量 key，提示缺失字段 */
  async templateBindings(scope: OwnerScope, projectId: string) {
    const p = await this.mustGetProject(scope, projectId);
    const work = await this.mustGetOwnedTemplate(scope, p.templateId);
    const base = ((work as { draftSchema?: unknown; schema?: unknown } | null)?.draftSchema ??
      (work as { schema?: unknown } | null)?.schema) as unknown as Project | undefined;
    return { projectId: p.id, templateId: p.templateId, keys: collectBindingKeys(base) };
  }

  /** 生成前变量匹配体检（D4 反转：含映射改指向） */
  async getHealth(scope: OwnerScope, projectId: string) {
    const p = await this.mustGetProject(scope, projectId);
    const work = await this.mustGetOwnedTemplate(scope, p.templateId);
    const base = ((work as { draftSchema?: unknown; schema?: unknown } | null)?.draftSchema ??
      (work as { schema?: unknown } | null)?.schema) as unknown as Project | undefined;
    const project = await this.prisma.batchRenderProject.findUnique({ where: { id: p.id } });
    const eb = (project?.elementBindings as unknown as ElementBindings | undefined) ?? {};
    const effectiveBase = applyElementBindings(base, eb);
    const vars = collectBindings(effectiveBase);

    const list = await this.prisma.guestList.findUnique({ where: { id: p.listId } });
    const defs = await this.resolveListColumnDefs(list, p.listId);
    const listKeys = new Set(defs.map((d) => d.key));

    const mapping = (p.variableMapping ?? {}) as Record<string, string>;

    const matched: { key: string; label: string; name?: string | null }[] = [];
    const missing: { key: string; label: string; name?: string | null; critical: boolean; remapTargets: string[] }[] = [];
    const usedSrc = new Set<string>();

    for (const v of vars) {
      const srcKey = mapping[v.key] ?? v.key;
      usedSrc.add(srcKey);
      if (listKeys.has(srcKey)) {
        matched.push({ key: v.key, label: v.label, name: v.name });
      } else {
        missing.push({
          key: v.key,
          label: v.label,
          name: v.name,
          critical: v.key === 'guest_name',
          remapTargets: defs.map((d) => d.key),
        });
      }
    }

    const blocked = missing.some((m) => m.critical);

    // 选中子集（§2.5 / D2）：仅统计被勾选人员，未选则统计全名单
    const sel = await this.prisma.guestListSelection.findUnique({ where: { projectId: p.id } });
    const subset = ((sel?.selectedRecordIds as unknown as string[]) ?? []).filter(Boolean);
    const recWhere = subset.length
      ? { listId: p.listId, deletedAt: null, id: { in: subset } }
      : { listId: p.listId, deletedAt: null };
    const rows = await this.prisma.guestRecord.findMany({ where: recWhere });
    const rowData = rows.map((r) => (r.data ?? {}) as unknown as GuestData);

    // 空值预警：按选中子集逐行统计（§2.5，D2 副作用）
    const emptyHits: { key: string; label: string; rows: number }[] = [];
    for (const v of matched) {
      const srcKey = mapping[v.key] ?? v.key;
      let empty = 0;
      for (const d of rowData) {
        const val = (d as Record<string, unknown>)[srcKey];
        if (val == null || val === '') empty += 1;
      }
      if (empty > 0) emptyHits.push({ key: v.key, label: v.label, rows: empty });
    }

    // 字体覆盖体检（T-续）：所选字体能否覆盖实际名单数据字符，缺字将静默回退系统字体、
    // 与模板设计观感不一致。非阻断，仅作琥珀色建议。
    const fontCoverage = this.checkFontCoverage(base, mapping, listKeys, rowData);

    const unusedFields = defs
      .filter((d) => !usedSrc.has(d.key))
      .map((d) => ({ key: d.key, label: d.label }));

    // D 方案体检：孤儿（绑定指向不存在元素）/ 覆盖（元素已有 C 绑定且 key 不同）
    const allElementIds = new Set(
      (effectiveBase?.pages ?? []).flatMap((pg) => (pg.elements ?? []).map((e) => e.id)),
    );
    const orphaned = Object.keys(eb).filter((id) => !allElementIds.has(id));
    const superseded = Object.entries(eb)
      .filter(([id, e]) => {
        const el = (effectiveBase?.pages ?? []).flatMap((pg) => pg.elements ?? []).find((x) => x.id === id);
        return !!el?.binding?.key && el.binding.key !== e.key;
      })
      .map(([id]) => id);

    return {
      projectId: p.id,
      templateId: p.templateId,
      listId: p.listId,
      mapping,
      vars: vars.map((v) => ({
        key: v.key,
        name: v.name,
        label: v.label,
        elementIds: v.elementIds,
        isStandard: v.isStandard,
      })),
      candidates: defs.map((d) => ({ key: d.key, label: d.label })),
      matched,
      missing,
      emptyHits,
      unusedFields,
      fontCoverage,
      blocked,
      orphaned,
      superseded,
    };
  }

  /**
   * 分组生成的字段预检（策划文档 §3.6 / 决策 9：放行+提示，只警告不阻断）。
   *
   * 三段式口径（缺一不可）：
   *  ① 主：list.columnDefs；
   *  ② 兜：columnDefs 为空 → 记录 data 并集推导（resolveListColumnDefs 已实现，36% 名单走此路）；
   *  ③ 末：模板零变量定义 → PlaceholderRegistry（scope='record' 且 requiredDef=true，现仅 guest_name）。
   *
   * 绑定项目的 variableMapping / elementBindings 必须参与（opts 传入），
   * 否则已自定义映射的分组会按原始变量 key 误报缺失。未绑定项目传空 opts（恒等映射）。
   */
  async precheckFields(
    scope: OwnerScope,
    templateId: string,
    listIds: string[],
    opts?: { variableMapping?: Record<string, string>; elementBindings?: ElementBindings },
  ) {
    const work = await this.mustGetOwnedTemplate(scope, templateId);
    const base = ((work as { draftSchema?: unknown; schema?: unknown } | null)?.draftSchema ??
      (work as { schema?: unknown } | null)?.schema) as unknown as Project | undefined;
    const effectiveBase = opts?.elementBindings ? applyElementBindings(base, opts.elementBindings) : base;
    const vars = collectBindings(effectiveBase);
    const mapping = opts?.variableMapping ?? {};

    // ③ 末位兜底：模板零变量定义时退回注册表 record 域必填项
    const requiredKeys: { key: string; label: string }[] = vars.length
      ? vars.map((v) => ({ key: mapping[v.key] ?? v.key, label: v.label || v.key }))
      : (
          await this.prisma.placeholderRegistry.findMany({
            where: { scope: 'record', requiredDef: true },
            select: { key: true, label: true },
          })
        ).map((r) => ({ key: r.key, label: r.label || r.key }));
    const source: 'template' | 'registry' = vars.length ? 'template' : 'registry';

    const lists: {
      listId: string;
      listName: string;
      total: number;
      missing: { key: string; label: string }[];
      emptyHits: { key: string; label: string; rows: number }[];
    }[] = [];
    for (const listId of listIds) {
      const list = await this.prisma.guestList.findFirst({
        where: { id: listId, deletedAt: null },
        select: { id: true, name: true, columnDefs: true },
      });
      if (!list) {
        lists.push({ listId, listName: listId, total: 0, missing: [], emptyHits: [] });
        continue;
      }
      const defs = await this.resolveListColumnDefs(list, listId);
      const listKeys = new Set(defs.map((d) => d.key));
      const rows = await this.prisma.guestRecord.findMany({
        where: { listId, deletedAt: null },
        select: { id: true, data: true },
      });
      const rowData = rows.map((r) => (r.data ?? {}) as unknown as GuestData);
      const missing: { key: string; label: string }[] = [];
      const emptyHits: { key: string; label: string; rows: number }[] = [];
      for (const rk of requiredKeys) {
        if (!listKeys.has(rk.key)) {
          missing.push({ key: rk.key, label: rk.label });
          continue;
        }
        let empty = 0;
        for (const d of rowData) {
          const val = (d as Record<string, unknown>)[rk.key];
          if (val == null || val === '') empty += 1;
        }
        if (empty > 0) emptyHits.push({ key: rk.key, label: rk.label, rows: empty });
      }
      lists.push({ listId, listName: list.name, total: rowData.length, missing, emptyHits });
    }
    return { source, lists };
  }

  /** 生成期画布点选：返回模板可点选元素列表 + 预览 schema（D 方案） */
  async getProjectElements(scope: OwnerScope, projectId: string) {
    const p = await this.mustGetProject(scope, projectId);
    const work = await this.mustGetOwnedTemplate(scope, p.templateId);
    const base = ((work as { draftSchema?: unknown; schema?: unknown } | null)?.draftSchema ??
      (work as { schema?: unknown } | null)?.schema) as unknown as Project | undefined;
    // D 方案：与服务端导出（runJob）同款注入项目级「画布点选元素绑定」，
    // 使客户端预览 schema 与服务端 personalizeSchema 前的 effectiveBase 逐像素一致。
    const previewSchema = applyElementBindings(
      base,
      (p.elementBindings as unknown as ElementBindings | undefined) ?? {},
    );
    const elements = (base?.pages ?? []).flatMap((pg, pi) =>
      (pg.elements ?? []).map((el) => ({
        id: el.id,
        type: el.type,
        pageIndex: pi,
        text: (el as { text?: string }).text,
        bindingKey: el.binding?.key,
      })),
    );
    return { projectId: p.id, templateId: p.templateId, previewSchema, elements };
  }

  /**
   * 字体覆盖体检（T-续）：对每个含字体（且字体在目录中可识别）的文本元素，
   * 校验其**实际渲染文本**所用字符是否被该字体覆盖。
   *
   * - 绑定元素：取「设计态样例 + 名单实际数据值（经映射）」的并集字符。
   * - 静态元素：取元素自身文案字符。
   * - 目录中不存在的 family（系统字体等）跳过——无法评估。
   * - 维吾尔文缺字：buildFontFamilyStack 已做「整段确定性回退」（设计预期、跨浏览器一致），
   *   故仅标记 `uyghurFallback` 而不计入缺陷；其余脚本缺字为真实不一致风险。
   */
  private checkFontCoverage(
    base: Project | null | undefined,
    mapping: Record<string, string>,
    listKeys: Set<string>,
    rowData: GuestData[],
  ): {
    elementId: string;
    fontFamily: string;
    bindingKey?: string;
    missingChars: string[];
    missingCodepoints: number[];
    affectedRecords: number;
    totalRecords: number;
    uyghurFallback: boolean;
  }[] {
    let catalog: { family: string; coverage?: { ranges: string[]; uyghur: boolean } }[] = [];
    try {
      catalog = buildFontCatalog();
    } catch {
      catalog = [];
    }
    const covByFamily = new Map<string, { ranges: string[]; uyghur: boolean }>();
    for (const f of catalog) if (f.coverage) covByFamily.set(f.family, f.coverage);

    const issues: {
      elementId: string;
      fontFamily: string;
      bindingKey?: string;
      missingChars: string[];
      missingCodepoints: number[];
      affectedRecords: number;
      totalRecords: number;
      uyghurFallback: boolean;
    }[] = [];

    const pages = (base as { pages?: { elements?: unknown[] }[] } | null)?.pages ?? [];
    for (const page of pages) {
      for (const el of (page.elements ?? []) as Array<Record<string, unknown>>) {
        if (el.type !== 'text') continue;
        const family = el.fontFamily as string | undefined;
        if (!family) continue;
        const cov = covByFamily.get(family);
        if (!cov) continue; // 系统字体 / 目录未收录 → 无法评估

        // 收集该元素实际会渲染的字符集合
        const chars = new Set<string>();
        const designText = (el.text as string | undefined) ?? '';
        for (const ch of designText) chars.add(ch);
        const bindingKey = (el.binding as { key?: string } | undefined)?.key;
        if (bindingKey) {
          const srcKey = mapping[bindingKey] ?? bindingKey;
          if (listKeys.has(srcKey)) {
            for (const d of rowData) {
              const val = (d as Record<string, unknown>)[srcKey];
              if (typeof val === 'string' && val) for (const ch of val) chars.add(ch);
            }
          }
        }

        if (chars.size === 0) continue;

        // 逐码位校验是否被字体覆盖
        const missing: number[] = [];
        let uyghurGap = false;
        for (const ch of chars) {
          const cp = ch.codePointAt(0);
          if (cp === undefined) continue;
          if (cp < 0x20) continue; // 控制字符不参与字形覆盖判定
          if (this.codepointInRanges(cp, cov.ranges)) continue;
          missing.push(cp);
          if (UYGHUR_SPECIFIC_SET.has(cp)) uyghurGap = true;
        }
        if (missing.length === 0) continue;

        // 受影响记录数（仅对绑定变量有意义）
        let affected = 0;
        if (bindingKey) {
          const srcKey = mapping[bindingKey] ?? bindingKey;
          if (listKeys.has(srcKey) && missing.length) {
            const missSet = new Set(missing);
            for (const d of rowData) {
              const val = (d as Record<string, unknown>)[srcKey];
              if (typeof val === 'string' && val) {
                for (const ch of val) {
                  const cp = ch.codePointAt(0);
                  if (cp !== undefined && missSet.has(cp)) {
                    affected += 1;
                    break;
                  }
                }
              }
            }
          }
        }

        const sample = missing
          .slice(0, 8)
          .map((cp) => (cp >= 0x20 && cp <= 0xffff ? String.fromCharCode(cp) : '?'))
          .filter((c) => c !== '?');
        issues.push({
          elementId: String(el.id),
          fontFamily: family,
          bindingKey,
          missingChars: sample,
          missingCodepoints: missing.slice(0, 32),
          affectedRecords: affected,
          totalRecords: rowData.length,
          uyghurFallback: uyghurGap && !cov.uyghur,
        });
      }
    }
    return issues;
  }

  /** 码位是否落在任一 unicode-range 区间内（coverage.ranges 形如 ["U+4E00-9FFF","U+FA0E"]） */
  private codepointInRanges(cp: number, ranges: string[]): boolean {
    for (const r of ranges) {
      const m = /^U\+([0-9A-Fa-f]+)(?:-([0-9A-Fa-f]+))?$/.exec(r.trim());
      if (!m) continue;
      const lo = parseInt(m[1], 16);
      const hi = m[2] ? parseInt(m[2], 16) : lo;
      if (cp >= lo && cp <= hi) return true;
    }
    return false;
  }

  /**
   * 取名单列定义：columnDefs 非空直接用；为空时从真实记录键推导兜底（S1 前置）。
   * 修复 43% 名单（有真实数据键但 columnDefs 为空）列定义缺失 → 全量变量判缺失、静默丢弃映射。
   */
  private async resolveListColumnDefs(
    list: { columnDefs?: unknown } | null,
    listId: string,
  ): Promise<GuestFieldDef[]> {
    const raw = (list?.columnDefs as unknown as GuestFieldDef[] | undefined) ?? [];
    if (Array.isArray(raw) && raw.length) return raw;
    const rows = await this.prisma.guestRecord.findMany({
      where: { listId, deletedAt: null },
      take: 200,
    });
    return deriveColumnsFromRecords(
      rows as unknown as { data?: Record<string, string | null> | null }[],
    );
  }

  /** 保存变量映射（D4 反转：variableMapping 持久化，仅 DRAFT 可改） */
  async saveMapping(scope: OwnerScope, projectId: string, mapping: Record<string, string>) {
    const p = await this.mustGetProject(scope, projectId);
    const list = await this.prisma.guestList.findUnique({ where: { id: p.listId } });
    const defs = await this.resolveListColumnDefs(list, p.listId);
    const listKeys = new Set(defs.map((d) => d.key));
    const cleaned: Record<string, string> = {};
    for (const [k, target] of Object.entries(mapping ?? {})) {
      if (typeof target === 'string' && target && listKeys.has(target)) cleaned[k] = target;
    }
    const updated = await this.prisma.batchRenderProject.update({
      where: { id: p.id },
      data: { variableMapping: cleaned as never },
    });
    return { projectId: p.id, variableMapping: updated.variableMapping };
  }

  /**
   * 保存生成期画布点选的元素级绑定（D 方案 / S3）。
   * 项目级，不回写模板；runJob 在 personalizeSchema 之前经 applyElementBindings 注入。
   * 与 saveMapping 同理：LOCKED 态仍可改（S4 放开 409），便于锁后重选元素重渲。
   */
  async saveElementBindings(
    scope: OwnerScope,
    projectId: string,
    elementBindings: ElementBindings,
  ) {
    const p = await this.mustGetProject(scope, projectId);
    const cleaned: ElementBindings = {};
    for (const [elId, e] of Object.entries(elementBindings ?? {})) {
      if (e && typeof e.key === 'string' && e.key) {
        const entry: { key: string; name?: string; listField?: string } = { key: e.key };
        if (typeof e.name === 'string' && e.name) entry.name = e.name;
        if (typeof e.listField === 'string' && e.listField) entry.listField = e.listField;
        cleaned[elId] = entry;
      }
    }
    const updated = await this.prisma.batchRenderProject.update({
      where: { id: p.id },
      data: { elementBindings: cleaned as never },
    });
    return { projectId: p.id, elementBindings: updated.elementBindings };
  }
}
