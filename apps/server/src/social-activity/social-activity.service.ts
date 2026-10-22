import { Injectable, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { GuestListService, type OwnerScope } from '../guest-list/guest-list.service';
import { SocialCircleService } from '../social-circle/social-circle.service';
import type { JwtUser } from '../common/types/jwt-user';
import {
  isWeddingActivity,
  validateGuestNameByType,
  displayGuestName,
  MEMBER_FIELD_BY_COLLECT_KEY,
  type CollectFieldDef,
  type GuestData,
} from '@h5design/core';
import { sanitizeMemberExtra } from '../social-circle/social-circle.service';
import { validateInteractionInput, INTERACTION_TYPES, type InteractionType } from '../activity-interaction/interaction-validate';

/** 活动类型 */
export const ACTIVITY_TYPES = ['WEDDING', 'BIRTHDAY', 'FULLMOON', 'PARTY', 'OTHER'] as const;
/** 活动状态机：DRAFT → COLLECTING → RENDERING → READY → PUSHING → DONE */
export const ACTIVITY_STATUS = ['DRAFT', 'COLLECTING', 'RENDERING', 'READY', 'PUSHING', 'DONE'] as const;
/** 合法跃迁（2026-10-22：旧「发布并生成邀请码」已移除，DRAFT→COLLECTING 由分享邀请码幂等推进；
 *  其余跃迁（渲染 / 推送 / 完成）仍由后续管线按本表把关，越界一律 409 ACTIVITY_STATUS_INVALID） */
export const ACTIVITY_TRANSITIONS: Record<string, string[]> = {
  DRAFT: ['COLLECTING'],
  COLLECTING: ['RENDERING', 'DRAFT'],
  RENDERING: ['READY', 'DRAFT'],
  READY: ['PUSHING'],
  PUSHING: ['DONE'],
  DONE: [],
};
/** 推送状态（含「未授权跳过」） */
export const PUSH_STATUS = ['PENDING', 'SENT', 'FAILED', 'SKIPPED'] as const;

export interface ActivityView {
  id: string;
  title: string;
  type: string;
  groomName: string | null;
  brideName: string | null;
  activityDate: Date;
  ceremonyAt: Date | null;
  banquetAt: Date | null;
  venueName: string | null;
  venueAddress: string | null;
  venueLat: number | null;
  venueLng: number | null;
  hostName: string | null;
  circleId: string | null;
  listId: string | null;
  templateId: string | null;
  renderProjectId: string | null;
  status: string;
  collectFieldDefs: unknown;
  /** 活动级分享邀请码（2026-10-22）：一次生成、全场通用；null = 尚未生成 */
  shareCode: string | null;
  guestCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface GuestView {
  id: string;
  guestName: string;
  inviteCode: string;
  pushStatus: string;
  tableNo: string | null;
  hasRecord: boolean;
  fromCircle: boolean;
  userId: string | null;
  firstViewedAt: Date | null;
  rsvpSubmitted: boolean;
  /** 宾客经「分享邀请码」自助提交采集字段的时间（null = 待处理） */
  shareSubmittedAt: Date | null;
  /** 发起人视角的处理状态：已处理（true）/ 待处理（false） */
  handled: boolean;
}

export interface CreateActivityDto {
  title?: string;
  type?: string;
  circleId?: string | null;
  listId?: string | null;
  templateId?: string | null;
  renderProjectId?: string | null;
  groomName?: string | null;
  brideName?: string | null;
  activityDate?: string;
  ceremonyAt?: string | null;
  banquetAt?: string | null;
  venueName?: string | null;
  venueAddress?: string | null;
  venueLat?: number | null;
  venueLng?: number | null;
  hostName?: string | null;
  collectFieldDefs?: unknown;
  subject?: string;
  ownerType?: string;
  clientId?: string;
}

const err422 = (body: { code: string; message: string }) => new BadRequestException(body);
const err404 = (message = '活动不存在或已无权访问') => new NotFoundException({ code: 'NOT_FOUND', message });
const err409 = (code: string, message: string) => new ConflictException({ code, message });

/**
 * 去重姓名键：忽略空白与 ❤️ 分隔符（\u2764\uFE0F）。
 * 婚礼夫妇名存在「张三 李娜」（历史空间拼接存量）与「张三 ❤️ 李娜」（现行拼接）
 * 两种形态，直接字符串比较会漏判；归一后按「同一人」去重。
 */
const guestNameKey = (s: string): string => s.replace(/[\s\u2764\uFE0F]+/g, '');

/** 生成唯一邀请码（唯一冲突重试） */
function genInviteCode(): string {
  return randomBytes(9).toString('base64url'); // ~12 字符，URL 安全
}

/**
 * 活动与宾客服务（规范 §4.4 / §4.5）
 *
 * 名称字段三层约定（2026-10-19）在此落地为**创建期校验**：
 *  - `type = WEDDING`：`groomName` / `brideName`（活动级新人名义常量）必填；
 *  - 嘉宾层：非婚礼记录强制 `guest_name`；婚礼记录要求 `husband_name`/`wife_name` 至少其一
 *    （校验函数 `validateGuestNameByType` 落在 packages/core，三端共用）。
 */
@Injectable()
export class SocialActivityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly guestLists: GuestListService,
    private readonly circles: SocialCircleService,
  ) {}

  resolveScope(user: JwtUser, ownerType?: string, clientId?: string, subject?: string): OwnerScope {
    return this.guestLists.resolveScope(user, ownerType, clientId, subject);
  }

  /** ADMIN 监督窗口：下游一律以被视察者身份落主（orgId 对不代表 userId 对） */
  effectiveUser(user: JwtUser, subject?: string): JwtUser {
    return user.role === 'ADMIN' && subject ? { ...user, id: subject } : user;
  }

  /**
   * 活动归属隔离条件。
   * 注意：`InvitationActivity` **没有 deletedAt 列**（删除即物理级联清宾客），
   * 故此处不得加入软删条件。
   */
  private isolationWhere(scope: OwnerScope) {
    return {
      ownerId: scope.userId,
      ownerType: scope.ownerType,
      orgId: scope.orgId ?? null,
      clientId: scope.clientId ?? null,
    };
  }

  /* ────────────────── 活动 CRUD ────────────────── */

  async create(scope: OwnerScope, dto: CreateActivityDto): Promise<ActivityView> {
    const title = (dto.title ?? '').trim();
    if (!title) throw err422({ code: 'INVALID_PARAMS', message: '活动标题必填' });
    if (title.length > 120) throw err422({ code: 'INVALID_PARAMS', message: '活动标题不得超过 120 个字符' });
    const type = dto.type ?? 'OTHER';
    if (!ACTIVITY_TYPES.includes(type as (typeof ACTIVITY_TYPES)[number])) {
      throw err422({ code: 'INVALID_PARAMS', message: `活动类型必须是 ${ACTIVITY_TYPES.join('/')}` });
    }

    // —— 新人名义常量：仅婚礼活动必填（规范 §4.4）——
    const groomName = dto.groomName?.trim() || null;
    const brideName = dto.brideName?.trim() || null;
    if (isWeddingActivity(type) && (!groomName || !brideName)) {
      throw err422({
        code: 'GROOM_BRIDE_REQUIRED',
        message: '婚礼活动须同时填写新郎与新娘姓名（groom_name / bride_name）',
      });
    }
    if (!isWeddingActivity(type) && (groomName || brideName)) {
      throw err422({ code: 'GROOM_BRIDE_NOT_ALLOWED', message: '新人名义仅婚礼活动可填（groom_name / bride_name）' });
    }

    if (!dto.activityDate) throw err422({ code: 'INVALID_PARAMS', message: '活动日期必填' });
    const activityDate = new Date(dto.activityDate);
    if (Number.isNaN(activityDate.getTime())) throw err422({ code: 'INVALID_PARAMS', message: '活动日期格式不正确' });
    for (const [k, v] of [['ceremonyAt', dto.ceremonyAt], ['banquetAt', dto.banquetAt]] as const) {
      if (v) {
        const d = new Date(v);
        if (Number.isNaN(d.getTime())) throw err422({ code: 'INVALID_PARAMS', message: `${k} 格式不正确` });
      }
    }

    // 归属的社交圈必须落在同一作用域内（越权 → 404）
    if (dto.circleId) {
      await this.mustAccessCircle(scope, dto.circleId);
      // 一票一活动（2026-10-21）：同一社交圈已有活动时禁止重复发起。
      // 前端入口（详情页/列表页按钮、发起页预检）已同步切换/拦截，此处为服务端最终闸门。
      const existing = await this.prisma.invitationActivity.findFirst({
        where: { circleId: dto.circleId },
        select: { id: true },
      });
      if (existing) {
        throw err409('CIRCLE_ACTIVITY_EXISTS', '该社交圈已有活动，不能重复发起；请进入「活动详情」继续管理');
      }
    }

    // 渲染项目绑定（P5 占位符贯通入口）：仅允许绑定本人/本作用域的渲染项目，避免越权串用映射
    if (dto.renderProjectId) {
      const rp = await this.prisma.batchRenderProject.findUnique({ where: { id: dto.renderProjectId } });
      if (!rp) throw err404();
      if (scope.ownerType === 'SELF' && rp.ownerId !== scope.userId) {
        throw err404();
      }
    }

    // 采集字段快照（2026-10-22 修复）：调用方未显式提供时，继承归属社交圈的「活动设计」配置。
    // 历史活动（如 NewSocialActivity 漏传）会落成空数组 → 分享弹窗左栏无字段可渲染、
    // H5 提交被空白字段名单拦截（EMPTY_VALUES）。此处创建期兜底 + 读时回落（effectiveCollectDefs）双保险。
    let collectFieldDefs: unknown[] = Array.isArray(dto.collectFieldDefs)
      ? (dto.collectFieldDefs as unknown[])
      : [];
    if (collectFieldDefs.length === 0 && dto.circleId) {
      const circle = await this.prisma.socialCircle.findUnique({
        where: { id: dto.circleId },
        select: { collectFieldDefs: true },
      });
      if (Array.isArray(circle?.collectFieldDefs) && (circle.collectFieldDefs as unknown[]).length > 0) {
        collectFieldDefs = circle.collectFieldDefs as unknown[];
      }
    }

    const created = await this.prisma.invitationActivity.create({
      data: {
        ownerId: scope.userId,
        ownerType: scope.ownerType,
        orgId: scope.orgId ?? null,
        clientId: scope.clientId ?? null,
        circleId: dto.circleId ?? null,
        listId: dto.listId ?? null,
        templateId: dto.templateId ?? null,
        renderProjectId: dto.renderProjectId ?? null,
        title,
        type,
        groomName,
        brideName,
        activityDate,
        ceremonyAt: dto.ceremonyAt ? new Date(dto.ceremonyAt) : null,
        banquetAt: dto.banquetAt ? new Date(dto.banquetAt) : null,
        venueName: dto.venueName?.trim() || null,
        venueAddress: dto.venueAddress?.trim() || null,
        venueLat: dto.venueLat ?? null,
        venueLng: dto.venueLng ?? null,
        hostName: dto.hostName?.trim() || null,
        collectFieldDefs: collectFieldDefs as object,
        status: 'DRAFT',
      },
      include: { _count: { select: { guests: true } } },
    });
    return this.toView(created);
  }

  async list(scope: OwnerScope): Promise<ActivityView[]> {
    const rows = await this.prisma.invitationActivity.findMany({
      where: this.isolationWhere(scope),
      include: { _count: { select: { guests: true } } },
      orderBy: { updatedAt: 'desc' },
    });
    return rows.map((r) => this.toView(r));
  }

  async detail(scope: OwnerScope, id: string): Promise<{ activity: ActivityView; guests: GuestView[] }> {
    const a = await this.prisma.invitationActivity.findFirst({
      where: { id, ...this.isolationWhere(scope) },
      include: { guests: { orderBy: { createdAt: 'asc' } }, _count: { select: { guests: true } } },
    });
    if (!a) throw err404();
    // 采集字段生效值：自身快照为空时回落归属圈「活动设计」（2026-10-22）
    const defs = await this.effectiveCollectDefs(a);
    // 自愈写回：仅所有者详情路径执行（公开预览不写库），历史脏数据首次读取即补齐快照
    const ownDefs = Array.isArray(a.collectFieldDefs) ? (a.collectFieldDefs as unknown[]) : [];
    if (ownDefs.length === 0 && defs.length > 0) {
      await this.prisma.invitationActivity.updateMany({
        where: { id },
        data: { collectFieldDefs: defs as object },
      });
    }
    const recordData = await this.recordDataMap(a.guests.map((g) => g.recordId));
    return {
      activity: this.toView({ ...a, collectFieldDefs: defs }),
      guests: a.guests.map((g) => this.toGuestView(g, a.type, recordData)),
    };
  }

  /**
   * 活动采集字段**生效值**（读时兼容，2026-10-22）：
   *  ① 活动自身快照 `collectFieldDefs` 非空 → 直接用；
   *  ② 为空且活动归属社交圈 → 回落圈子的「活动设计」collectFieldDefs；
   *  ③ 否则空数组（前端据此提示去「活动设计」勾选字段）。
   *
   * 背景：活动创建期漏传快照会落成空数组（见 create 的兜底），更早的历史数据同样为空，
   * 导致「分享邀请码」弹窗左栏无字段、H5 提交被空白字段名单拦截。本方法让三条读取链路
   * （详情 / 公开预览 / 公开提交）口径一致。
   */
  private async effectiveCollectDefs(a: {
    collectFieldDefs: unknown;
    circleId: string | null;
  }): Promise<CollectFieldDef[]> {
    const own = Array.isArray(a.collectFieldDefs) ? (a.collectFieldDefs as CollectFieldDef[]) : [];
    if (own.length > 0) return own;
    if (!a.circleId) return [];
    const circle = await this.prisma.socialCircle.findUnique({
      where: { id: a.circleId },
      select: { collectFieldDefs: true },
    });
    if (!Array.isArray(circle?.collectFieldDefs)) return [];
    return circle.collectFieldDefs as unknown as CollectFieldDef[];
  }

  async update(scope: OwnerScope, id: string, dto: Partial<CreateActivityDto>) {
    const a = await this.prisma.invitationActivity.findFirst({ where: { id, ...this.isolationWhere(scope) } });
    if (!a) throw err404();
    if (a.status !== 'DRAFT') {
      throw err409('ACTIVITY_STATUS_INVALID', '仅草稿状态可编辑活动信息；发布后请先回退到草稿');
    }
    const data: Record<string, unknown> = {};
    if (dto.title !== undefined) {
      const t = dto.title.trim();
      if (!t) throw err422({ code: 'INVALID_PARAMS', message: '活动标题必填' });
      data.title = t;
    }
    const nextType = (dto.type ?? a.type) as string;
    if (dto.type !== undefined) {
      if (!ACTIVITY_TYPES.includes(nextType as (typeof ACTIVITY_TYPES)[number])) {
        throw err422({ code: 'INVALID_PARAMS', message: `活动类型必须是 ${ACTIVITY_TYPES.join('/')}` });
      }
      data.type = nextType;
    }
    // 新人名义常量与 type 联动校验（合并后的终态）
    const nextGroom = dto.groomName !== undefined ? dto.groomName?.trim() || null : a.groomName;
    const nextBride = dto.brideName !== undefined ? dto.brideName?.trim() || null : a.brideName;
    if (isWeddingActivity(nextType) && (!nextGroom || !nextBride)) {
      throw err422({ code: 'GROOM_BRIDE_REQUIRED', message: '婚礼活动须同时填写新郎与新娘姓名（groom_name / bride_name）' });
    }
    if (!isWeddingActivity(nextType) && (nextGroom || nextBride)) {
      throw err422({ code: 'GROOM_BRIDE_NOT_ALLOWED', message: '新人名义仅婚礼活动可填（groom_name / bride_name）' });
    }
    if (dto.groomName !== undefined) data.groomName = nextGroom;
    if (dto.brideName !== undefined) data.brideName = nextBride;
    for (const k of ['activityDate', 'ceremonyAt', 'banquetAt'] as const) {
      if (dto[k] !== undefined) data[k] = dto[k] ? new Date(dto[k] as string) : null;
    }
    for (const k of ['venueName', 'venueAddress', 'hostName'] as const) {
      if (dto[k] !== undefined) data[k] = (dto[k] as string | null | undefined)?.trim() || null;
    }
    if (dto.venueLat !== undefined) data.venueLat = dto.venueLat;
    if (dto.venueLng !== undefined) data.venueLng = dto.venueLng;
    if (dto.templateId !== undefined) data.templateId = dto.templateId;
    if (dto.renderProjectId !== undefined) {
      if (dto.renderProjectId) {
        const rp = await this.prisma.batchRenderProject.findUnique({ where: { id: dto.renderProjectId } });
        if (!rp) throw err404();
        if (scope.ownerType === 'SELF' && rp.ownerId !== scope.userId) throw err404();
      }
      data.renderProjectId = dto.renderProjectId;
    }
    if (dto.collectFieldDefs !== undefined) data.collectFieldDefs = dto.collectFieldDefs as object;
    if (dto.circleId !== undefined) {
      if (dto.circleId) await this.mustAccessCircle(scope, dto.circleId);
      data.circleId = dto.circleId;
    }
    if (dto.listId !== undefined) data.listId = dto.listId;

    const updated = await this.prisma.invitationActivity.update({
      where: { id }, data, include: { _count: { select: { guests: true } } },
    });
    return this.toView(updated);
  }

  async remove(scope: OwnerScope, id: string) {
    const a = await this.prisma.invitationActivity.findFirst({ where: { id, ...this.isolationWhere(scope) } });
    if (!a) throw err404();
    // ActivityGuest 无 deletedAt 列：删除活动即级联清空宾客（onDelete: Cascade）
    await this.prisma.invitationActivity.delete({ where: { id } });
    return { id, deleted: true };
  }

  /* ────────────────── 活动级分享邀请码（2026-10-22） ────────────────── */

  /**
   * 生成（或复用）**活动级**分享邀请码 —— 「分享邀请码」按钮的唯一数据源。
   *
   * 与旧 `publish()`（DRAFT → COLLECTING 同时给每位宾客生成专属码）的区别：
   *  - 邀请模板对全场通用，**不按人员逐条生成**，一次生成、全场共用同一个码；
   *  - 幂等：已生成则直接返回（不再触发状态跃迁，因此不会出现
   *    「活动状态不允许从 COLLECTING 变更为 COLLECTING」这类重复发布错误）；
   *  - 首次生成时若仍为 DRAFT，顺带把状态推进到 COLLECTING（开始征集）；
   *  - 并发安全：`updateMany where shareCode = null` 抢锁式写入，抢不到则回读既有码。
   */
  async ensureShareCode(scope: OwnerScope, id: string) {
    const a = await this.prisma.invitationActivity.findFirst({
      where: { id, ...this.isolationWhere(scope) },
      select: { id: true, shareCode: true, status: true },
    });
    if (!a) throw err404();

    let shareCode = a.shareCode;
    if (!shareCode) {
      shareCode = await this.generateUniqueShareCode();
      const claimed = await this.prisma.invitationActivity.updateMany({
        where: { id, shareCode: null },
        data: { shareCode },
      });
      if (claimed.count === 0) {
        // 并发下被其他请求抢先写入 → 以库里的为准（同一活动只应有一个码）
        const fresh = await this.prisma.invitationActivity.findUnique({ where: { id }, select: { shareCode: true } });
        shareCode = fresh?.shareCode ?? shareCode;
      }
    }

    // 首次分享即开始征集（已过 DRAFT 的活动保持原状态，绝不回退/重复跃迁）
    let status = a.status;
    if (status === 'DRAFT') {
      const updated = await this.prisma.invitationActivity.update({
        where: { id },
        data: { status: 'COLLECTING' },
        select: { status: true },
      });
      status = updated.status;
    }

    return { activityId: id, shareCode, status, createdNow: !a.shareCode };
  }

  /** 生成与既有分享码 / 宾客专属码都不冲突的唯一码 */
  private async generateUniqueShareCode(): Promise<string> {
    for (let i = 0; i < 5; i++) {
      const code = genInviteCode();
      const [clash, guestClash] = await Promise.all([
        this.prisma.invitationActivity.findFirst({ where: { shareCode: code }, select: { id: true } }),
        this.prisma.activityGuest.findUnique({ where: { inviteCode: code }, select: { id: true } }),
      ]);
      if (!clash && !guestClash) return code;
    }
    throw err409('SHARE_CODE_FAILED', '邀请码生成失败，请重试');
  }

  /* ────────────────── 宾客导入 ────────────────── */

  /**
   * 导入宾客，二选一路径：
   *  - `dto.guests` 存在且非空：多源选择器选中的**具体人选**（§7.5），逐人校验后落库；
   *  - 否则按来源二选一：社交圈成员（circleId）或名单记录（listId）。
   * 名称字段统一按活动 type 走 core 的 `validateGuestNameByType` 校验。
   */
  async importGuests(
    scope: OwnerScope,
    id: string,
    dto: {
      source?: 'CIRCLE' | 'LIST';
      circleId?: string;
      listId?: string;
      tableNo?: string | null;
      guests?: Array<{
        name: string;
        userId?: string | null;
        raw?: Record<string, unknown> | null;
        memberTitle?: string | null;
        gender?: string | null;
        unit?: string | null;
        phone?: string | null;
        wechat?: string | null;
        qq?: string | null;
        address?: string | null;
      }>;
    },
  ): Promise<{
    added: number;
    skipped: number;
    errors: Array<{ name: string; message: string }>;
    /** 去重跳过的宾客（同一人重复导入），供前端明确提示，避免与「名称不完整」混淆 */
    duplicates: Array<{ name: string }>;
  }> {
    const a = await this.prisma.invitationActivity.findFirst({
      where: { id, ...this.isolationWhere(scope) },
    });
    if (!a) throw err404();
    if (a.status !== 'DRAFT' && a.status !== 'COLLECTING') {
      throw err409('ACTIVITY_STATUS_INVALID', '仅草稿或征集状态可导入宾客');
    }

    // —— 路径一：多源选择器选中的具体人选 ——
    if (Array.isArray(dto.guests) && dto.guests.length) {
      return this.importCustomGuests(scope, a, dto.guests);
    }

    const source = dto.source ?? 'CIRCLE';
    const errors: Array<{ name: string; message: string }> = [];
    const duplicates: Array<{ name: string }> = [];
    let added = 0;
    let skipped = 0;

    const existing = await this.prisma.activityGuest.findMany({
      where: { activityId: id },
      select: { recordId: true, circleMemberId: true, userId: true, guestName: true },
    });
    const seenRecord = new Set(existing.map((e) => e.recordId).filter(Boolean) as string[]);
    const seenMember = new Set(existing.map((e) => e.circleMemberId).filter(Boolean) as string[]);
    const seenUser = new Set(existing.map((e) => e.userId).filter(Boolean) as string[]);
    // 姓名键兜底：跨源（圈/名单/选择器）同一人与无 id 的预备成员都靠它去重
    const seenName = new Set(existing.map((e) => guestNameKey(e.guestName)).filter(Boolean));

    if (source === 'CIRCLE') {
      const circleId = dto.circleId ?? a.circleId;
      if (!circleId) throw err422({ code: 'INVALID_PARAMS', message: '未指定来源社交圈' });
      const detail = await this.circles.detail(scope, circleId);
      for (const m of detail.members) {
        if (m.status !== 'JOINED' && m.status !== 'PENDING') continue;
        const nameKey = guestNameKey(m.memberName);
        // 去重三键：userId（平台账户）/ 圈成员 id / 姓名（归一化）
        if ((m.userId && seenUser.has(m.userId)) || seenMember.has(m.id) || (nameKey && seenName.has(nameKey))) {
          skipped += 1;
          duplicates.push({ name: m.memberName });
          continue;
        }
        // 圈成员无结构化记录数据：婚礼按夫妻/伴侣语义、非婚礼按姓名校验
        const data: GuestData = { guest_name: m.memberName };
        const nameErrors = validateGuestNameByType(data, a.type);
        if (nameErrors.length) {
          // 圈成员只有单一姓名字段，婚礼场景下补一对"姓名为同一人"的占位不可取 →
          // 直接跳过并回报，由发起人在名单页补全夫妻姓名
          errors.push({ name: m.memberName, message: '婚礼活动需夫妻/伴侣双方姓名，请改用名单导入或在详情页补全' });
          skipped += 1;
          continue;
        }
        await this.createGuest({
          activityId: id,
          circleMemberId: m.id,
          userId: m.userId,
          guestName: displayGuestName(data, a.type),
          tableNo: dto.tableNo ?? null,
        });
        if (m.userId) seenUser.add(m.userId);
        seenMember.add(m.id);
        if (nameKey) seenName.add(nameKey);
        added += 1;
      }
    } else {
      const listId = dto.listId ?? a.listId;
      if (!listId) throw err422({ code: 'INVALID_PARAMS', message: '未指定来源名单' });
      const records = await this.prisma.guestRecord.findMany({
        where: { listId, deletedAt: null },
        orderBy: { seq: 'asc' },
        take: 5000,
      });
      for (const r of records) {
        const data = (r.data ?? {}) as GuestData;
        if (seenRecord.has(r.id)) {
          skipped += 1;
          duplicates.push({ name: displayGuestName(data, a.type) || '(未命名)' });
          continue;
        }
        const nameErrors = validateGuestNameByType(data, a.type);
        if (nameErrors.length) {
          errors.push({ name: displayGuestName(data, a.type) || '(未命名)', message: nameErrors[0].message });
          skipped += 1;
          continue;
        }
        const nameKey = guestNameKey(displayGuestName(data, a.type));
        if (nameKey && seenName.has(nameKey)) {
          skipped += 1;
          duplicates.push({ name: displayGuestName(data, a.type) });
          continue;
        }
        await this.createGuest({
          activityId: id,
          recordId: r.id,
          guestName: displayGuestName(data, a.type),
          tableNo: (data.table_no as string | undefined) ?? dto.tableNo ?? null,
        });
        seenRecord.add(r.id);
        if (nameKey) seenName.add(nameKey);
        added += 1;
      }
    }
    return { added, skipped, errors, duplicates };
  }

  /**
   * 路径一实现：多源选择器选中的**具体人选**导入。
   *
   * - 名单行来源（`raw` 携带丈夫/夫人姓名）可满足婚礼校验；
   * - 圈成员单行姓名在婚礼场景下按既有 CIRCLE 导入策略跳过并报告（保持口径一致）；
   * - 富字段（称谓/性别/单位/电话/微信/QQ/地址）写入 `provisionalProfile`，活动维度补充联系信息。
   */
  private async importCustomGuests(
    scope: OwnerScope,
    a: { id: string; type: string },
    members: Array<{
      name: string;
      userId?: string | null;
      raw?: Record<string, unknown> | null;
      memberTitle?: string | null;
      gender?: string | null;
      unit?: string | null;
      phone?: string | null;
      wechat?: string | null;
      qq?: string | null;
      address?: string | null;
    }>,
  ): Promise<{
    added: number;
    skipped: number;
    errors: Array<{ name: string; message: string }>;
    duplicates: Array<{ name: string }>;
  }> {
    const errors: Array<{ name: string; message: string }> = [];
    const duplicates: Array<{ name: string }> = [];
    let added = 0;
    let skipped = 0;

    const existing = await this.prisma.activityGuest.findMany({
      where: { activityId: a.id },
      select: { userId: true, guestName: true },
    });
    const seenUser = new Set(existing.map((e) => e.userId).filter(Boolean) as string[]);
    const seenName = new Set(existing.map((e) => guestNameKey(e.guestName)).filter(Boolean));

    for (const m of members) {
      const name = (m.name ?? '').trim();
      if (!name) {
        skipped += 1;
        continue;
      }
      if (m.userId && seenUser.has(m.userId)) {
        skipped += 1;
        duplicates.push({ name });
        continue;
      }
      // 名单行来源保留结构化姓名（husband/wife）；圈成员单行姓名仅 guest_name
      const data: GuestData = { ...((m.raw ?? {}) as GuestData) };
      if (!data.guest_name && !data.husband_name && !data.wife_name) {
        data.guest_name = name;
      }
      const nameErrors = validateGuestNameByType(data, a.type);
      if (nameErrors.length) {
        errors.push({ name, message: nameErrors[0].message });
        skipped += 1;
        continue;
      }
      const guestName = displayGuestName(data, a.type) || name;
      const nameKey = guestNameKey(guestName);
      if (nameKey && seenName.has(nameKey)) {
        skipped += 1;
        duplicates.push({ name: guestName });
        continue;
      }
      // 持久化宾客结构化数据（P5 占位符贯通）：自定义宾客的 unit/memberTitle/guest_title 等
      // 均在 `raw` 内，必须以合并后的 `data` 为数据源写入 provisionalProfile，否则 /i/ 个性化时无字段可取。
      const profile: Record<string, unknown> = {};
      // 键集以占位符 key 为准（work_unit 为 2026-10-20 更名后的工作单位；unit 仅兼容历史快照）
      for (const k of ['guest_name', 'husband_name', 'wife_name', 'guest_title', 'memberTitle', 'gender', 'work_unit', 'unit', 'phone', 'wechat', 'qq', 'address'] as const) {
        const v = (data as Record<string, unknown>)[k];
        if (v != null && v !== '') profile[k] = v;
      }
      await this.createGuest({
        activityId: a.id,
        userId: m.userId ?? null,
        guestName,
        tableNo: null,
        provisionalProfile: Object.keys(profile).length ? profile : null,
      });
      if (m.userId) seenUser.add(m.userId);
      if (nameKey) seenName.add(nameKey);
      added += 1;
    }
    return { added, skipped, errors, duplicates };
  }

  private async createGuest(data: {
    activityId: string; recordId?: string; circleMemberId?: string; userId?: string | null;
    guestName: string; tableNo?: string | null; provisionalProfile?: Record<string, unknown> | null;
  }) {
    let code = genInviteCode();
    for (let i = 0; i < 3; i++) {
      const clash = await this.prisma.activityGuest.findUnique({ where: { inviteCode: code } });
      if (!clash) break;
      code = genInviteCode();
    }
    const profile = data.provisionalProfile ?? undefined;
    return this.prisma.activityGuest.create({
      data: {
        activityId: data.activityId,
        recordId: data.recordId ?? null,
        circleMemberId: data.circleMemberId ?? null,
        userId: data.userId ?? null,
        inviteCode: code,
        guestName: data.guestName || '待完善',
        tableNo: data.tableNo ?? null,
        ...(profile ? { provisionalProfile: profile as object } : {}),
        pushStatus: 'PENDING',
      },
    });
  }

  async listGuests(scope: OwnerScope, id: string): Promise<GuestView[]> {
    const a = await this.prisma.invitationActivity.findFirst({ where: { id, ...this.isolationWhere(scope) } });
    if (!a) throw err404();
    const guests = await this.prisma.activityGuest.findMany({
      where: { activityId: id }, orderBy: { createdAt: 'asc' },
    });
    const recordData = await this.recordDataMap(guests.map((g) => g.recordId));
    return guests.map((g) => this.toGuestView(g, a.type, recordData));
  }

  /**
   * 移除单个宾客（P4）。
   * - 状态闸门与导入同口径：仅 DRAFT / COLLECTING 可移除（发布后邀请码已生成、
   *   进入渲染期后宾客集合不可变，防止链接失效/渲染串档）；
   * - 物理删除（ActivityGuest 无 deletedAt 列）；互动记录保留（guestId 悬空，
   *   互动层按匿名兜底展示，不丢随礼/祝福账）。
   */
  async removeGuest(scope: OwnerScope, activityId: string, guestId: string) {
    const a = await this.prisma.invitationActivity.findFirst({
      where: { id: activityId, ...this.isolationWhere(scope) },
    });
    if (!a) throw err404();
    if (a.status !== 'DRAFT' && a.status !== 'COLLECTING') {
      throw err409('ACTIVITY_STATUS_INVALID', '仅草稿或征集状态可移除宾客');
    }
    const g = await this.prisma.activityGuest.findFirst({ where: { id: guestId, activityId } });
    if (!g) throw err404();
    await this.prisma.activityGuest.delete({ where: { id: guestId } });
    return { id: guestId, deleted: true, guestName: g.guestName };
  }

  /**
   * 批量移除宾客（P4 批量版，详情页多选）。
   * 状态闸门与 removeGuest 同口径；物理删除（ActivityGuest 无 deletedAt 列）；
   * deleteMany 必须带 activityId 条件，防跨活动误删。
   * 查不到的 id 不计入结果（与单条版的 404 不同：批量容忍部分失效）。
   */
  async removeGuests(scope: OwnerScope, activityId: string, guestIds: string[]) {
    const a = await this.prisma.invitationActivity.findFirst({
      where: { id: activityId, ...this.isolationWhere(scope) },
    });
    if (!a) throw err404();
    if (a.status !== 'DRAFT' && a.status !== 'COLLECTING') {
      throw err409('ACTIVITY_STATUS_INVALID', '仅草稿或征集状态可移除宾客');
    }
    if (!Array.isArray(guestIds) || guestIds.length === 0) {
      throw err422({ code: 'EMPTY_SELECTION', message: '请至少选择 1 位宾客' });
    }
    if (guestIds.length > 200) {
      throw err422({ code: 'TOO_MANY_SELECTION', message: '单次最多移除 200 位宾客' });
    }
    const guests = await this.prisma.activityGuest.findMany({
      where: { id: { in: guestIds }, activityId },
      select: { id: true, guestName: true },
    });
    const nameOf = new Map(guests.map((g) => [g.id, g.guestName]));
    const { count } = await this.prisma.activityGuest.deleteMany({
      where: { id: { in: guestIds }, activityId },
    });
    // 按提交顺序返回姓名；重复 id 只计一次，查不到的 id 跳过
    const guestNames: string[] = [];
    const seen = new Set<string>();
    for (const id of guestIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      const name = nameOf.get(id);
      if (name) guestNames.push(name);
    }
    return { deleted: count, guestNames };
  }

  /**
   * 公开邀请预览（H5 邀请页 `/i/:activityId/:inviteCode` 数据源，无鉴权）。
   *
   * 两种凭证都接受（2026-10-22）：
   *  - `mode='GUEST'`：命中某位宾客的专属码（历史逐人链接，仍兼容）；
   *  - `mode='SHARE'`：命中活动级分享码（一次生成、全场通用，当前主链路）。
   * 任一不符 → 404（不泄露存在性）。**纯只读**：不写 firstViewedAt、不改任何状态。
   */
  async invitePreview(activityId: string, inviteCode: string) {
    const a = await this.prisma.invitationActivity.findUnique({ where: { id: activityId } });
    if (!a) throw err404('邀请链接无效或已失效');

    const guest = await this.prisma.activityGuest.findUnique({ where: { inviteCode } });
    const byGuest = guest && guest.activityId === activityId ? guest : null;
    const byShare = !!a.shareCode && a.shareCode === inviteCode;
    if (!byGuest && !byShare) throw err404('邀请链接无效或已失效');

    return {
      mode: byGuest ? ('GUEST' as const) : ('SHARE' as const),
      guestName: byGuest ? byGuest.guestName : null,
      alreadySubmitted: byGuest ? !!byGuest.shareSubmittedAt : false,
      activity: {
        id: a.id,
        title: a.title,
        type: a.type,
        groomName: a.groomName,
        brideName: a.brideName,
        activityDate: a.activityDate,
        ceremonyAt: a.ceremonyAt,
        banquetAt: a.banquetAt,
        venueName: a.venueName,
        venueAddress: a.venueAddress,
        hostName: a.hostName,
        status: a.status,
      },
      collectFieldDefs: await this.effectiveCollectDefs(a),
    };
  }

  /**
   * 宾客经分享链接**自助提交**采集字段（公开端点，无登录）。
   *
   * 身份识别（唯一真值，先后顺序即优先级）：
   *   ① 已注册用户 ID —— 由控制器验签 JWT 后注入 `userId`，客户端不可伪造；
   *   ② 微信身份码 —— `wxOpenid` / `unionid`（小程序 / 公众号侧透传）；
   *   ③ 兜底 —— 手机号 → 归一化姓名，避免同一人在无身份信息时重复入列。
   *
   * 落库（事务 + `pg_advisory_xact_lock` 串行化同一活动的并发提交）：
   *   - `ActivityGuest`：合并 `provisionalProfile`、写 `shareSubmittedAt`（处理状态由它派生）、
   *     手机号 / 桌号 / 备注 / 微信身份；
   *   - `CircleMember`：活动归属社交圈时同步写入「圈内名单」（joinSource=INVITE_LINK，
   *     status=JOINED），使圈内名单同时承载「分享采集」与「外部导入」两类人员。
   */
  async submitInvite(
    activityId: string,
    inviteCode: string,
    dto: {
      values?: Record<string, unknown>;
      wxOpenid?: string | null;
      unionid?: string | null;
      /** 仅由控制器验签 JWT 后注入 */
      userId?: string | null;
    },
  ): Promise<{ ok: true; guestId: string; created: boolean; guestName: string; submittedAt: Date }> {
    const a = await this.prisma.invitationActivity.findUnique({ where: { id: activityId } });
    if (!a) throw err404('邀请链接无效或已失效');

    const guest = await this.prisma.activityGuest.findUnique({ where: { inviteCode } });
    const byGuest = guest && guest.activityId === activityId ? guest : null;
    const byShare = !!a.shareCode && a.shareCode === inviteCode;
    if (!byGuest && !byShare) throw err404('邀请链接无效或已失效');

    // 已过征集期（渲染 / 推送 / 完成）不再接收新信息，避免脏数据进入已冻结的宾客集合
    if (a.status !== 'COLLECTING') {
      throw err409('COLLECT_CLOSED', '该活动当前不在征集阶段，暂不能提交信息');
    }

    // 生效字段名单：活动快照为空时回落圈子「活动设计」（否则白名单为空 → 所有值被滤掉 → EMPTY_VALUES）
    const defs = await this.effectiveCollectDefs(a);
    const allowed = new Set(defs.map((d) => d.key));
    const values: Record<string, string> = {};
    for (const [k, v] of Object.entries(dto.values ?? {})) {
      if (!allowed.has(k)) continue; // 白名单：只收「活动设计」勾选的采集键
      if (typeof v !== 'string' && typeof v !== 'number') continue;
      const s = String(v).trim();
      if (s) values[k] = s.slice(0, 500);
    }
    if (!Object.keys(values).length) {
      throw err422({ code: 'EMPTY_VALUES', message: '请至少填写一项信息后再提交' });
    }
    // 必填校验（称谓为自动派生项，不要求宾客填写）
    for (const d of defs) {
      if (d.required && d.kind !== 'auto' && !values[d.key]) {
        throw err422({ code: 'REQUIRED_FIELD', message: `「${d.label}」为必填项` });
      }
    }
    // 姓名语义按活动类型把关（婚礼：夫妻/伴侣至少其一；其余：姓名必填）
    const nameKeysConfigured = defs.some((d) => ['guest_name', 'husband_name', 'wife_name'].includes(d.key));
    if (nameKeysConfigured) {
      const nameErrors = validateGuestNameByType(values as GuestData, a.type);
      if (nameErrors.length) throw err422({ code: 'INVALID_NAME', message: nameErrors[0].message });
    }
    const displayName0 = displayGuestName(values as GuestData, a.type) || values.guest_name || '';
    const guestName = (displayName0 || Object.values(values)[0] || '待完善').slice(0, 80);

    const userId = dto.userId?.trim() || null;
    const wxOpenid = dto.wxOpenid?.trim().slice(0, 128) || null;
    const unionid = dto.unionid?.trim().slice(0, 128) || null;
    const phone = values.phone?.trim() || null;

    // —— 身份归并（优先级见方法注释）——
    let target = byGuest;
    if (!target && userId) {
      target = await this.prisma.activityGuest.findFirst({ where: { activityId, userId } });
    }
    if (!target && wxOpenid) {
      target = await this.prisma.activityGuest.findFirst({ where: { activityId, wxOpenid } });
    }
    if (!target && unionid) {
      target = await this.prisma.activityGuest.findFirst({ where: { activityId, unionid } });
    }
    if (!target && phone) {
      target = await this.prisma.activityGuest.findFirst({ where: { activityId, phoneEnc: phone } });
    }
    if (!target) {
      const nameKey = guestNameKey(guestName);
      if (nameKey) {
        const rows = await this.prisma.activityGuest.findMany({
          where: { activityId }, select: { id: true, guestName: true },
        });
        const hit = rows.find((r) => guestNameKey(r.guestName) === nameKey);
        if (hit) target = await this.prisma.activityGuest.findFirst({ where: { id: hit.id } });
      }
    }

    const now = new Date();
    const memberFields = this.memberPayloadFromCollect(values);
    const memberExtraRes = sanitizeMemberExtra(memberFields.extra);
    if (!memberExtraRes.ok) throw err422({ code: 'INVALID_PARAMS', message: memberExtraRes.error });
    // 新建宾客的专属码在事务外预生成（唯一性已校验）；事务内只做写入，避免跨连接读
    const presetGuestCode = target ? null : await this.generateUniqueShareCode();

    const result = await this.prisma.$transaction(async (tx) => {
      // 事务级锁：同一活动的并发提交串行化（提交即释放，无需手动解锁）
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${activityId}::text))`;

      let guestId: string;
      let created = false;
      if (target) {
        const mergedProfile = {
          ...(target.provisionalProfile && typeof target.provisionalProfile === 'object' && !Array.isArray(target.provisionalProfile)
            ? (target.provisionalProfile as Record<string, unknown>)
            : {}),
          ...values,
        };
        const updated = await tx.activityGuest.update({
          where: { id: target.id },
          data: {
            guestName: target.guestName === '待完善' ? guestName : target.guestName,
            provisionalProfile: mergedProfile as object,
            shareSubmittedAt: now,
            firstViewedAt: target.firstViewedAt ?? now,
            phoneEnc: phone ?? target.phoneEnc,
            tableNo: values.table_no ?? target.tableNo,
            remark: values.remark ?? target.remark,
            wxOpenid: wxOpenid ?? target.wxOpenid,
            unionid: unionid ?? target.unionid,
            userId: userId ?? target.userId,
          },
        });
        guestId = updated.id;
      } else {
        const createdRow = await tx.activityGuest.create({
          data: {
            activityId,
            userId,
            wxOpenid,
            unionid,
            inviteCode: presetGuestCode!,
            guestName,
            phoneEnc: phone,
            tableNo: values.table_no ?? null,
            remark: values.remark ?? null,
            provisionalProfile: values,
            shareSubmittedAt: now,
            firstViewedAt: now,
            pushStatus: 'PENDING',
          },
        });
        guestId = createdRow.id;
        created = true;
      }

      // —— 同步「圈内名单」：让圈内名单同时承载分享采集与外部导入两类人员 ——
      if (a.circleId) {
        const circle = await tx.socialCircle.findUnique({
          where: { id: a.circleId }, select: { id: true },
        });
        if (circle) {
          const existing = userId
            ? await tx.circleMember.findFirst({ where: { circleId: circle.id, userId } })
            : phone
              ? await tx.circleMember.findFirst({ where: { circleId: circle.id, identity: phone } })
              // 兜底：无身份信息时按圈内姓名命中既有行，避免 (circleId, identity) 唯一约束冲突导致整笔提交失败
              : await tx.circleMember.findFirst({ where: { circleId: circle.id, memberName: guestName } });
          const data = {
            memberName: guestName,
            memberTitle: memberFields.memberTitle ?? null,
            relation: memberFields.relation ?? null,
            gender: memberFields.gender ?? null,
            phoneEnc: phone,
            unit: memberFields.unit ?? null,
            wechat: memberFields.wechat ?? null,
            qq: memberFields.qq ?? null,
            address: memberFields.address ?? null,
            remark: memberFields.remark ?? null,
            extra: memberExtraRes.extra as unknown as object,
          };
          if (existing) {
            await tx.circleMember.update({
              where: { id: existing.id },
              data: {
                ...data,
                // 发起人自身行不得被降级；其余自助提交者视为已加入（本人确认填写）
                ...(existing.isCreator ? {} : { status: 'JOINED', joinedAt: existing.joinedAt ?? now }),
              },
            });
          } else {
            await tx.circleMember.create({
              data: {
                circleId: circle.id,
                userId,
                identity: userId ? null : (phone || guestName),
                ...data,
                joinSource: 'INVITE_LINK',
                status: 'JOINED',
                joinedAt: now,
              },
            });
          }
        }
      }

      return { guestId, created };
    });

    return { ok: true as const, guestId: result.guestId, created: result.created, guestName, submittedAt: now };
  }

  /** 采集值 → 圈成员字段（唯一映射真相源：core 的 MEMBER_FIELD_BY_COLLECT_KEY，不写散落 if-else） */
  private memberPayloadFromCollect(values: Record<string, string>): {
    memberName?: string; memberTitle?: string; gender?: string; relation?: string;
    unit?: string; wechat?: string; qq?: string; address?: string; remark?: string;
    extra: Record<string, string>;
  } {
    const out: {
      memberName?: string; memberTitle?: string; gender?: string; relation?: string;
      unit?: string; wechat?: string; qq?: string; address?: string; remark?: string;
      extra: Record<string, string>;
    } = { extra: {} };
    for (const [k, v] of Object.entries(values)) {
      const f = MEMBER_FIELD_BY_COLLECT_KEY[k];
      switch (f) {
        case 'memberName': out.memberName = v; break;
        case 'memberTitle': out.memberTitle = v; break;
        case 'gender': out.gender = v; break;
        case 'relation': out.relation = v; break;
        case 'unit': out.unit = v; break;
        case 'wechat': out.wechat = v; break;
        case 'qq': out.qq = v; break;
        case 'address': out.address = v; break;
        case 'remark': out.remark = v; break;
        default:
          // phone 走 CircleMember.phoneEnc；其余（桌号 / 夫妻姓名 / 自定义占位符）进 extra
          if (f !== 'phone') out.extra[k] = v;
          break;
      }
    }
    return out;
  }

  /* ────────────────── P6 互动层（祝福墙 / 随礼记账） ────────────────── */

  /** 互动列表 + 汇总（owner 视图：始终返回真实 guestName 供记账） */
  async listInteractions(scope: OwnerScope, id: string, type?: string): Promise<{
    items: Array<{
      id: string; type: string; content: string | null; amountCents: number | null;
      isAnonymous: boolean; replyRemark: string | null; createdAt: Date;
      guestId: string | null; guestName: string | null;
    }>;
    summary: { giftTotalCents: number; giftCount: number; blessingCount: number; checkinCount: number; total: number };
  }> {
    await this.mustAccessActivity(scope, id);
    const where: { activityId: string; type?: string } = { activityId: id };
    if (type && INTERACTION_TYPES.includes(type as InteractionType)) where.type = type;

    const items = await this.prisma.activityInteraction.findMany({
      where, orderBy: { createdAt: 'desc' },
    });
    const guestIds = items.map((i) => i.guestId).filter(Boolean) as string[];
    const guests = guestIds.length
      ? await this.prisma.activityGuest.findMany({ where: { id: { in: guestIds } }, select: { id: true, guestName: true } })
      : [];
    const nameOf = new Map(guests.map((g) => [g.id, g.guestName]));

    const summary = { giftTotalCents: 0, giftCount: 0, blessingCount: 0, checkinCount: 0, total: items.length };
    for (const it of items) {
      if (it.type === 'GIFT') { summary.giftCount++; summary.giftTotalCents += it.amountCents ?? 0; }
      else if (it.type === 'BLESSING') summary.blessingCount++;
      else if (it.type === 'CHECKIN') summary.checkinCount++;
    }

    return {
      items: items.map((it) => ({
        id: it.id,
        type: it.type,
        content: it.content,
        amountCents: it.amountCents,
        isAnonymous: it.isAnonymous,
        replyRemark: it.replyRemark,
        createdAt: it.createdAt,
        guestId: it.guestId,
        guestName: it.guestId ? (nameOf.get(it.guestId) ?? null) : null,
      })),
      summary,
    };
  }

  /** owner 手动记录一条互动（如线下随礼、或发起人代贴祝福），对应规范 §7.3⑫ */
  async createInteraction(
    scope: OwnerScope,
    id: string,
    dto: { type?: unknown; content?: unknown; amountCents?: unknown; isAnonymous?: unknown; guestId?: string | null },
  ): Promise<{
    id: string; type: string; content: string | null; amountCents: number | null;
    isAnonymous: boolean; guestId: string | null; guestName: string | null; createdAt: Date;
  }> {
    await this.mustAccessActivity(scope, id);
    const input = validateInteractionInput(dto);
    let guestId: string | null = null;
    if (dto.guestId) {
      const g = await this.prisma.activityGuest.findFirst({ where: { id: dto.guestId, activityId: id } });
      if (!g) throw err404();
      guestId = g.id;
    }
    const created = await this.prisma.activityInteraction.create({
      data: {
        activityId: id,
        guestId,
        type: input.type,
        content: input.content,
        amountCents: input.amountCents,
        isAnonymous: input.isAnonymous,
      },
    });
    const guestName = guestId
      ? (await this.prisma.activityGuest.findUnique({ where: { id: guestId }, select: { guestName: true } }))?.guestName ?? null
      : null;
    return {
      id: created.id, type: created.type, content: created.content, amountCents: created.amountCents,
      isAnonymous: created.isAnonymous, guestId: created.guestId, guestName, createdAt: created.createdAt,
    };
  }

  /** owner 回复某条互动（replyRemark） */
  async replyInteraction(scope: OwnerScope, id: string, iid: string, replyRemark: unknown): Promise<{ id: string; replyRemark: string | null }> {
    await this.mustAccessActivity(scope, id);
    const it = await this.prisma.activityInteraction.findFirst({ where: { id: iid, activityId: id } });
    if (!it) throw err404();
    const remark = (replyRemark ?? '').toString().trim().slice(0, 500) || null;
    const updated = await this.prisma.activityInteraction.update({ where: { id: iid }, data: { replyRemark: remark } });
    return { id: updated.id, replyRemark: updated.replyRemark };
  }

  /** owner 删除某条互动 */
  async deleteInteraction(scope: OwnerScope, id: string, iid: string): Promise<{ id: string; deleted: boolean }> {
    await this.mustAccessActivity(scope, id);
    const it = await this.prisma.activityInteraction.findFirst({ where: { id: iid, activityId: id } });
    if (!it) throw err404();
    await this.prisma.activityInteraction.delete({ where: { id: iid } });
    return { id: iid, deleted: true };
  }

  private async mustAccessActivity(scope: OwnerScope, id: string) {
    const a = await this.prisma.invitationActivity.findFirst({ where: { id, ...this.isolationWhere(scope) } });
    if (!a) throw err404();
    return a;
  }

  /* ────────────────── 内部工具 ────────────────── */

  private async mustAccessCircle(scope: OwnerScope, circleId: string) {
    try {
      await this.circles.detail(scope, circleId);
    } catch {
      throw err404();
    }
  }

  private toView(a: {
    id: string; title: string; type: string; groomName: string | null; brideName: string | null;
    activityDate: Date; ceremonyAt: Date | null; banquetAt: Date | null; venueName: string | null;
    venueAddress: string | null; venueLat: number | null; venueLng: number | null; hostName: string | null;
    circleId: string | null; listId: string | null; templateId: string | null; renderProjectId: string | null;
    status: string; collectFieldDefs: unknown; shareCode?: string | null; createdAt: Date; updatedAt: Date;
    _count?: { guests: number };
  }): ActivityView {
    return {
      id: a.id,
      title: a.title,
      type: a.type,
      groomName: a.groomName,
      brideName: a.brideName,
      activityDate: a.activityDate,
      ceremonyAt: a.ceremonyAt,
      banquetAt: a.banquetAt,
      venueName: a.venueName,
      venueAddress: a.venueAddress,
      venueLat: a.venueLat,
      venueLng: a.venueLng,
      hostName: a.hostName,
      circleId: a.circleId,
      listId: a.listId,
      templateId: a.templateId,
      renderProjectId: a.renderProjectId,
      status: a.status,
      collectFieldDefs: a.collectFieldDefs,
      shareCode: a.shareCode ?? null,
      guestCount: a._count?.guests ?? 0,
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
    };
  }

  /**
   * 批量取名单行数据（recordId → GuestRecord.data）。
   * ActivityGuest 与 GuestRecord 间无 Prisma 关系（仅标量 recordId），故按 id 集合一次查回，
   * 供 toGuestView 做婚礼夫妇名权威重构，避免 N+1。
   */
  private async recordDataMap(recordIds: Array<string | null>): Promise<Map<string, unknown>> {
    const ids = [...new Set(recordIds.filter((v): v is string => !!v))];
    if (!ids.length) return new Map();
    const rows = await this.prisma.guestRecord.findMany({
      where: { id: { in: ids } }, select: { id: true, data: true },
    });
    return new Map(rows.map((r) => [r.id, r.data]));
  }

  /**
   * 宾客视图。婚礼活动的夫妇姓名按来源数据权威重构（名单 record.data →
   * 自定义导入 provisionalProfile），使历史空间拼接存量与 ❤️ 拼接新建数据在
   * 展示层统一（免数据迁移）；无来源数据或重构为空时回落存库 guestName。
   */
  private toGuestView(
    g: {
      id: string; guestName: string; inviteCode: string; pushStatus: string; tableNo: string | null;
      recordId: string | null; circleMemberId: string | null; userId: string | null;
      firstViewedAt: Date | null; rsvpSubmitted: boolean;
      shareSubmittedAt?: Date | null;
      provisionalProfile?: unknown;
    },
    activityType?: string | null,
    recordData?: Map<string, unknown>,
  ): GuestView {
    let guestName = g.guestName;
    if (activityType && isWeddingActivity(activityType)) {
      const fromRecord = g.recordId ? recordData?.get(g.recordId) : undefined;
      const src = (fromRecord ?? g.provisionalProfile ?? null) as GuestData | null;
      if (src) guestName = displayGuestName(src, activityType) || g.guestName;
    }
    return {
      id: g.id,
      guestName,
      inviteCode: g.inviteCode,
      pushStatus: g.pushStatus,
      tableNo: g.tableNo,
      hasRecord: !!g.recordId,
      fromCircle: !!g.circleMemberId,
      userId: g.userId,
      firstViewedAt: g.firstViewedAt,
      rsvpSubmitted: g.rsvpSubmitted,
      shareSubmittedAt: g.shareSubmittedAt ?? null,
      // 处理状态唯一真值：宾客经分享链接提交过采集字段 → 已处理
      handled: !!g.shareSubmittedAt,
    };
  }
}
