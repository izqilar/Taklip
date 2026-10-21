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
  type GuestData,
} from '@h5design/core';
import { validateInteractionInput, INTERACTION_TYPES, type InteractionType } from '../activity-interaction/interaction-validate';

/** 活动类型 */
export const ACTIVITY_TYPES = ['WEDDING', 'BIRTHDAY', 'FULLMOON', 'PARTY', 'OTHER'] as const;
/** 活动状态机：DRAFT → COLLECTING → RENDERING → READY → PUSHING → DONE */
export const ACTIVITY_STATUS = ['DRAFT', 'COLLECTING', 'RENDERING', 'READY', 'PUSHING', 'DONE'] as const;
/** 合法跃迁（越界一律 409 ACTIVITY_STATUS_INVALID） */
const TRANSITIONS: Record<string, string[]> = {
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
const err404 = () => new NotFoundException({ code: 'NOT_FOUND', message: '活动不存在或已无权访问' });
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
        collectFieldDefs: (dto.collectFieldDefs ?? []) as object,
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
    const recordData = await this.recordDataMap(a.guests.map((g) => g.recordId));
    return {
      activity: this.toView(a),
      guests: a.guests.map((g) => this.toGuestView(g, a.type, recordData)),
    };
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

  /* ────────────────── 状态机 ────────────────── */

  /** DRAFT → COLLECTING：事务内逐个生成唯一邀请码 */
  async publish(scope: OwnerScope, id: string) {
    const a = await this.prisma.invitationActivity.findFirst({
      where: { id, ...this.isolationWhere(scope) },
      include: { guests: true },
    });
    if (!a) throw err404();
    this.assertTransition(a.status, 'COLLECTING');

    await this.prisma.$transaction(async (tx) => {
      for (const g of a.guests) {
        let code = genInviteCode();
        for (let i = 0; i < 3; i++) {
          const clash = await tx.activityGuest.findUnique({ where: { inviteCode: code } });
          if (!clash) break;
          code = genInviteCode();
        }
        await tx.activityGuest.update({ where: { id: g.id }, data: { inviteCode: code } });
      }
      await tx.invitationActivity.update({ where: { id }, data: { status: 'COLLECTING' } });
    });

    const fresh = await this.prisma.invitationActivity.findFirst({
      where: { id }, include: { _count: { select: { guests: true } } },
    });
    return this.toView(fresh!);
  }

  private assertTransition(from: string, to: string) {
    const allowed = TRANSITIONS[from] ?? [];
    if (!allowed.includes(to)) {
      throw err409('ACTIVITY_STATUS_INVALID', `活动状态不允许从 ${from} 变更为 ${to}`);
    }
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
    status: string; collectFieldDefs: unknown; createdAt: Date; updatedAt: Date;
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
    };
  }
}
