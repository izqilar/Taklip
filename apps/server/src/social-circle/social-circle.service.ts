import { Injectable, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { GuestListService, type OwnerScope } from '../guest-list/guest-list.service';
import type { JwtUser } from '../common/types/jwt-user';
import { sanitizeCollectFieldDefs, type CollectFieldDef } from '@h5design/core';

/** 社交圈类型 */
export const CIRCLE_TYPES = ['WEDDING', 'CLASSMATE', 'COLLEAGUE', 'FAMILY', 'OTHER'] as const;
/** 可见范围 */
export const CIRCLE_VISIBILITY = ['PRIVATE', 'SHARED'] as const;
/** 成员状态机：PENDING → JOINED → LEFT / REJECTED */
export const MEMBER_STATUS = ['PENDING', 'JOINED', 'LEFT', 'REJECTED'] as const;
/** 加入来源（REQUEST = 我自助申请加入共享圈，2026-10-19 增补） */
export const JOIN_SOURCES = ['INVITE_LINK', 'MANUAL', 'RECOMMEND', 'REQUEST'] as const;
/** 与发起人关系 */
export const MEMBER_RELATIONS = ['KIN', 'COLLEAGUE', 'CLASSMATE', 'FRIEND', 'OTHER'] as const;
/** 圈内性别取值 */
export const MEMBER_GENDERS = ['M', 'F', 'U'] as const;

/**
 * 手机号脱敏（与运营端 user-console.controller.ts 同口径）：保留前 3 位与后 4 位。
 * 圈内联系资料一律脱敏下发，明文仅在后续短信/订阅推送瞬间使用。
 */
export function maskPhone(phone: string | null | undefined): string | null {
  const v = (phone ?? '').trim();
  if (!v) return null;
  if (!/^1\d{10}$/.test(v)) return v;
  return v.slice(0, 3) + '*'.repeat(7) + v.slice(-4);
}

/** extra 单值长度上限（与 CollectFieldDef.label 同量级，防滥用） */
const MEMBER_EXTRA_VALUE_MAX = 200;
/** extra 键数量上限（一次活动不必采集 30+ 字段） */
const MEMBER_EXTRA_KEY_MAX = 30;
/** extra key 合法性：与 core COLLECT_KEY_RE 同口径（ASCII、字母开头） */
const MEMBER_EXTRA_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_]*$/;

/**
 * 清洗 CircleMember.extra（无专属列的采集字段容器）。
 * 任何一项不合法都整体拒绝（与 sanitizeCollectFieldDefs 同哲学：不静默丢弃），
 * 避免「用户以为存了桌号、实际什么都没存」这类最难排查的缺陷。
 */
export function sanitizeMemberExtra(
  raw: unknown,
): { ok: true; extra: Record<string, string> } | { ok: false; error: string } {
  if (raw == null) return { ok: true, extra: {} };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'extra 必须是对象' };
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MEMBER_EXTRA_KEY_MAX) {
    return { ok: false, error: `附加采集字段最多 ${MEMBER_EXTRA_KEY_MAX} 项` };
  }
  const out: Record<string, string> = {};
  for (const [k, v] of entries) {
    if (!MEMBER_EXTRA_KEY_RE.test(k)) {
      return { ok: false, error: `附加采集字段 key 非法：${k.slice(0, 40)}` };
    }
    if (typeof v !== 'string') {
      return { ok: false, error: `附加采集字段 ${k} 的值必须是字符串` };
    }
    const val = v.trim();
    if (val.length > MEMBER_EXTRA_VALUE_MAX) {
      return { ok: false, error: `附加采集字段 ${k} 的值超过 ${MEMBER_EXTRA_VALUE_MAX} 字符` };
    }
    out[k] = val;
  }
  return { ok: true, extra: out };
}

/** 把 Prisma 读出的 Json 值收敛为 string→string 记录（脏数据不当成异常，仅剔除） */
function toExtraRecord(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = String(v);
  }
  return out;
}

/**
 * 圈子已绑定活动的摘要（2026-10-21「一票一活动」）。
 * 前端据此把「发起活动」按钮切换为「活动详情」；null = 该圈尚无活动。
 */
export interface CircleActivityRef {
  id: string;
  title: string;
  status: string;
}

export interface CircleView {
  id: string;
  name: string;
  type: string;
  description: string | null;
  tags: string[];
  visibility: string;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  ownerId: string;
  /** 我在本圈的角色：CREATOR / MEMBER / null（非成员） */
  myRole: 'CREATOR' | 'MEMBER' | null;
  myStatus: string | null;
  /** 我的加入来源：INVITE_LINK（发起人邀请，可接受/拒绝）/ REQUEST（我自助申请，可撤销） */
  myJoinSource: string | null;
  /** 「活动设计」采集字段快照（勾选结果，设计期固化；未设计时为 []） */
  collectFieldDefs: CollectFieldDef[];
  /** 本圈已绑定的活动（有则按钮走「活动详情」，禁止重复发起）；无则为 null */
  activity: CircleActivityRef | null;
  memberCount: number;
}

export interface MemberView {
  id: string;
  memberName: string;
  memberTitle: string | null;
  relation: string | null;
  status: string;
  joinSource: string;
  joinedAt: Date | null;
  isCreator: boolean;
  userId: string | null;
  /** 圈内联系资料：非敏列对所有成员可见 */
  gender: string | null;
  phoneMasked: string | null;
  unit: string | null;
  /** 敏列：仅圈主/管理员可见，成员端响应必须滤除 */
  wechat?: string | null;
  qq?: string | null;
  address?: string | null;
  /** 发起人内部备注：仅圈主/管理员可见，成员端响应必须滤除 */
  remark?: string | null;
  /** 无专属列的采集字段（桌号/丈夫姓名/夫人姓名等）：仅圈主/管理员可见，成员端响应必须滤除 */
  extra?: Record<string, string>;
}

export interface CreateCircleDto {
  name?: string;
  type?: string;
  description?: string | null;
  tags?: string[];
  visibility?: string;
  /** 从既有社交圈人员重组（"创建社交圈"入口） */
  sourceCircleId?: string | null;
  /** 从既有宾客名单导入（一键对接宾客名单） */
  sourceListId?: string | null;
  /** 直接给定的人员（userId 或 provisional {name, phone?}） */
  members?: Array<{
    userId?: string;
    name?: string;
    phone?: string;
    memberTitle?: string;
    relation?: string;
    gender?: string;
    unit?: string;
    wechat?: string;
    qq?: string;
    address?: string;
  }>;
  /**
   * 「活动设计」勾选的采集字段快照（CollectFieldDef[]）。
   * 服务端经 sanitizeCollectFieldDefs 权威清洗后落库；缺省视为空数组（不采集任何字段）。
   */
  collectFieldDefs?: unknown;
  subject?: string;
}

export interface AddMembersDto {
  members?: Array<{
    userId?: string;
    name?: string;
    phone?: string;
    memberTitle?: string;
    relation?: string;
    gender?: string;
    unit?: string;
    wechat?: string;
    qq?: string;
    address?: string;
    remark?: string;
    /** 无专属列的采集字段（桌号/丈夫姓名/夫人姓名/运营端自定义占位符），key→value */
    extra?: Record<string, string>;
  }>;
}

const err422 = (body: { code: string; message: string }) => new BadRequestException(body);
const err404 = () => new NotFoundException({ code: 'NOT_FOUND', message: '社交圈不存在或已无权访问' });
const err409 = (code: string, message: string) => new ConflictException({ code, message });

/** 人员来源归一化后的中间结构（contact 列随重组/导入一并搬运） */
interface SourceMember {
  userId?: string;
  identity?: string;
  memberName: string;
  memberTitle?: string;
  relation?: string;
  gender?: string;
  phoneEnc?: string;
  unit?: string;
  wechat?: string;
  qq?: string;
  address?: string;
  joinSource: string;
  status: string;
  joinedAt: Date;
}

/**
 * 社交圈服务（规范 §4.2 / §4.3）
 *
 * 隔离纪律（与 GuestListService 同一把尺）：
 *  - `SELF` 行级 `WHERE ownerId = 当前 userId`；
 *  - `ORG` / `CLIENT` 组织域 `WHERE orgId = 当前组织`（+ clientId 精确匹配）；
 *  - 查不到 / 越权一律 **404**，不暴露存在与归属。
 *
 * 与 MarketingGroup 的边界：本服务面向终端用户的关系沉淀，成员是「人」；
 * MarketingGroup 面向 SP 的投放对象包，成员是 CLIENT / GUEST_LIST / BATCH_PROJECT。
 * 二者不得互相塞成员。
 */
@Injectable()
export class SocialCircleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly guestLists: GuestListService,
  ) {}

  /* ────────────────── 归属作用域 ────────────────── */

  /** 直接复用名单模块的作用域解析（唯一真值，不另写角色判定） */
  resolveScope(user: JwtUser, ownerType?: string, clientId?: string, subject?: string): OwnerScope {
    return this.guestLists.resolveScope(user, ownerType, clientId, subject);
  }

  /** ADMIN 监督窗口：下游一律以被视察者身份落主（orgId 对不代表 userId 对） */
  effectiveUser(user: JwtUser, subject?: string): JwtUser {
    return user.role === 'ADMIN' && subject ? { ...user, id: subject } : user;
  }

  /**
   * 归属基座（行级隔离的公共部分）。
   * 是否排除软删圈由调用点决定：常规可见面走 isolationWhere（deletedAt: null），
   * 回收站走 ownerWhere + deletedAt: { not: null }。
   */
  private ownerWhere(scope: OwnerScope) {
    return {
      ownerId: scope.userId,
      ownerType: scope.ownerType,
      orgId: scope.orgId ?? null,
      clientId: scope.clientId ?? null,
    };
  }

  private isolationWhere(scope: OwnerScope, extra: Record<string, unknown> = {}) {
    return { ...this.ownerWhere(scope), deletedAt: null, ...extra };
  }

  /* ────────────────── 社交圈 CRUD ────────────────── */

  /**
   * 清洗「活动设计」提交的采集字段快照。
   * 规则见 @h5design/core 的 sanitizeCollectFieldDefs：任何一项不合法都整体 422，
   * 不做静默丢弃（否则用户以为选了 5 项、实际只存 3 项，极难排查）。
   */
  private resolveCollectDefs(raw: unknown): CollectFieldDef[] {
    const r = sanitizeCollectFieldDefs(raw);
    if (!r.ok) throw err422({ code: 'INVALID_PARAMS', message: r.error });
    return r.defs;
  }

  async create(scope: OwnerScope, dto: CreateCircleDto): Promise<CircleView> {
    const name = (dto.name ?? '').trim();
    if (!name) throw err422({ code: 'INVALID_PARAMS', message: '社交圈名称必填' });
    if (name.length > 60) throw err422({ code: 'INVALID_PARAMS', message: '社交圈名称不得超过 60 个字符' });
    const type = dto.type ?? 'OTHER';
    if (!CIRCLE_TYPES.includes(type as (typeof CIRCLE_TYPES)[number])) {
      throw err422({ code: 'INVALID_PARAMS', message: `社交圈类型必须是 ${CIRCLE_TYPES.join('/')}` });
    }
    const visibility = dto.visibility ?? 'PRIVATE';
    if (!CIRCLE_VISIBILITY.includes(visibility as (typeof CIRCLE_VISIBILITY)[number])) {
      throw err422({ code: 'INVALID_PARAMS', message: `可见范围必须是 ${CIRCLE_VISIBILITY.join('/')}` });
    }

    // 人员来源三选一：既有圈重组 / 宾客名单导入 / 显式给定
    const sourceMembers = await this.collectSourceMembers(scope, dto);
    // 发起人自己的圈内姓名：优先实名，其次昵称，最后回落「我」
    const me = await this.prisma.user.findUnique({
      where: { id: scope.userId },
      select: { realName: true, nickname: true },
    });
    const creatorName = me?.realName?.trim() || me?.nickname?.trim() || '我';
    const collectFieldDefs = this.resolveCollectDefs(dto.collectFieldDefs);

    const circle = await this.prisma.$transaction(async (tx) => {
      const created = await tx.socialCircle.create({
        data: {
          ownerId: scope.userId,
          ownerType: scope.ownerType,
          orgId: scope.orgId ?? null,
          clientId: scope.clientId ?? null,
          name,
          type,
          description: dto.description?.trim() || null,
          tags: dto.tags ?? [],
          visibility,
          collectFieldDefs: collectFieldDefs as unknown as object[],
          members: {
            create: [
              {
                userId: scope.userId,
                memberName: creatorName,
                isCreator: true,
                joinSource: 'MANUAL',
                status: 'JOINED',
                joinedAt: new Date(),
              },
              ...sourceMembers,
            ],
          },
        },
        include: { _count: { select: { members: true } } },
      });
      return created;
    });

    return this.toView(circle, 'CREATOR', 'JOINED');
  }

  /** 汇总三种人员来源（去重后交给 create 落库） */
  private async collectSourceMembers(
    scope: OwnerScope,
    dto: CreateCircleDto,
  ): Promise<Array<SourceMember>> {
    const out: SourceMember[] = [];
    const seen = new Set<string>();
    const push = (m: Omit<SourceMember, 'joinSource' | 'status' | 'joinedAt'>) => {
      const key = m.userId ? `u:${m.userId}` : m.identity ? `i:${m.identity}` : `n:${m.memberName}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ ...m, joinSource: 'MANUAL', status: 'PENDING', joinedAt: new Date() });
    };

    // ① 从既有社交圈人员重组（联系资料一并带过去，避免新圈丢信息）
    if (dto.sourceCircleId) {
      const src = await this.prisma.socialCircle.findFirst({
        where: { id: dto.sourceCircleId, ...this.isolationWhere(scope) },
        select: { id: true },
      });
      if (!src) throw err404();
      const members = await this.prisma.circleMember.findMany({
        where: { circleId: src.id, status: { in: ['JOINED', 'PENDING'] } },
        select: {
          userId: true, identity: true, memberName: true, memberTitle: true, relation: true,
          gender: true, phoneEnc: true, unit: true, wechat: true, qq: true, address: true,
        },
      });
      for (const m of members) {
        if (m.userId === scope.userId) continue; // 不把自己重复塞进去
        push({
          userId: m.userId ?? undefined,
          identity: m.identity ?? undefined,
          memberName: m.memberName,
          memberTitle: m.memberTitle ?? undefined,
          relation: m.relation ?? undefined,
          gender: m.gender ?? undefined,
          phoneEnc: m.phoneEnc ?? undefined,
          unit: m.unit ?? undefined,
          wechat: m.wechat ?? undefined,
          qq: m.qq ?? undefined,
          address: m.address ?? undefined,
        });
      }
    }

    // ② 从既有宾客名单导入（一键对接）：标准键映射到圈内联系资料
    if (dto.sourceListId) {
      const list = await this.prisma.guestList.findFirst({
        where: { id: dto.sourceListId, ...this.guestListIsolation(scope) },
        select: { id: true },
      });
      if (!list) throw err404();
      const records = await this.prisma.guestRecord.findMany({
        where: { listId: list.id, deletedAt: null },
        select: { data: true },
        take: 5000,
      });
      const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
      for (const r of records) {
        const d = (r.data ?? {}) as Record<string, unknown>;
        const name = str(d.guest_name);
        const husband = str(d.husband_name);
        const wife = str(d.wife_name);
        const label = name || [husband, wife].filter(Boolean).join(' ');
        if (!label) continue;
        push({
          memberName: label,
          memberTitle: str(d.guest_title) || undefined,
          relation: undefined,
          gender: str(d.gender) || undefined,
          phoneEnc: str(d.phone) || undefined,
          unit: str(d.unit) || undefined,
          wechat: str(d.wechat) || undefined,
          qq: str(d.qq) || undefined,
          address: str(d.address) || undefined,
        });
      }
    }

    // ③ 显式给定的人员
    for (const m of dto.members ?? []) {
      const nm = (m.name ?? '').trim();
      if (!m.userId && !nm) continue;
      // 发起人是圈的唯一 CREATOR，已在 create 中强制落主；显式再塞一遍会触发
      // (circleId, userId) 唯一约束冲突 → P2002 → 500。与 ① 重组分支口径一致地跳过自己。
      if (m.userId && m.userId === scope.userId) continue;
      push({
        userId: m.userId,
        identity: m.phone?.trim() || undefined,
        memberName: nm || (m.userId ? '待完善' : ''),
        memberTitle: m.memberTitle?.trim() || undefined,
        relation: m.relation,
        gender: m.gender,
        phoneEnc: m.phone?.trim() || undefined,
        unit: m.unit?.trim() || undefined,
        wechat: m.wechat?.trim() || undefined,
        qq: m.qq?.trim() || undefined,
        address: m.address?.trim() || undefined,
      });
    }
    return out;
  }

  /** 名单模块的行级隔离条件（复用同一把尺，避免两套口径） */
  private guestListIsolation(scope: OwnerScope) {
    const w: Record<string, unknown> = { ownerId: scope.userId, deletedAt: null };
    if (scope.ownerType === 'SELF') return w;
    return { ...w, ownerType: scope.ownerType, orgId: scope.orgId ?? null, clientId: scope.clientId ?? null };
  }

  /** 列表：已加入 / 待加入 / 可加入 三分区 */
  async listPartitioned(scope: OwnerScope) {
    const me = scope.userId;

    // 我的成员关系（决定 joined / pending）
    const myMemberships = await this.prisma.circleMember.findMany({
      where: { userId: me, status: { in: ['JOINED', 'PENDING'] } },
      select: { circleId: true, status: true, isCreator: true, joinSource: true },
    });
    const byStatus = new Map<string, { status: string; isCreator: boolean; joinSource: string }>();
    for (const m of myMemberships) byStatus.set(m.circleId, { status: m.status, isCreator: m.isCreator, joinSource: m.joinSource });

    // 我创建/代客经营的圈（即便成员行异常也要能看到）
    const owned = await this.prisma.socialCircle.findMany({
      where: this.isolationWhere(scope, { archivedAt: null }),
      select: { id: true },
    });
    for (const o of owned) if (!byStatus.has(o.id)) byStatus.set(o.id, { status: 'JOINED', isCreator: true, joinSource: 'MANUAL' });

    const joinedIds = [...byStatus.entries()].filter(([, v]) => v.status === 'JOINED').map(([k]) => k);
    const pendingIds = [...byStatus.entries()].filter(([, v]) => v.status === 'PENDING').map(([k]) => k);

    const [joinedCircles, pendingCircles, available] = await Promise.all([
      joinedIds.length
        ? this.prisma.socialCircle.findMany({
            where: { id: { in: joinedIds }, deletedAt: null, archivedAt: null },
            include: { _count: { select: { members: true } } },
            orderBy: { updatedAt: 'desc' },
          })
        : [],
      pendingIds.length
        ? this.prisma.socialCircle.findMany({
            where: { id: { in: pendingIds }, deletedAt: null, archivedAt: null },
            include: { _count: { select: { members: true } } },
            orderBy: { updatedAt: 'desc' },
          })
        : [],
      // 可加入：共享可见 + 未归档未软删 + 我没有**有效**成员关系
      // （LEFT / REJECTED 的历史关系不算数，否则退出过的圈永远不再出现）
      this.prisma.socialCircle.findMany({
        where: {
          visibility: 'SHARED',
          archivedAt: null,
          deletedAt: null,
          ownerId: { not: me },
          members: { none: { userId: me, status: { in: ['JOINED', 'PENDING'] } } },
        },
        include: { _count: { select: { members: true } } },
        orderBy: { updatedAt: 'desc' },
        take: 50,
      }),
    ]);

    // 一票一活动：批量附加各圈已绑定的活动摘要（前端按钮据此切换「发起活动 / 活动详情」）
    const ownerById = new Map<string, string>();
    for (const c of [...joinedCircles, ...pendingCircles, ...available]) ownerById.set(c.id, c.ownerId);
    const activityByCircle = await this.activityRefsByCircle([...ownerById.keys()], (id) => ownerById.get(id));

    return {
      joined: joinedCircles.map((c) =>
        this.toView(c, byStatus.get(c.id)?.isCreator ? 'CREATOR' : 'MEMBER', 'JOINED', undefined, activityByCircle.get(c.id) ?? null),
      ),
      pending: pendingCircles.map((c) =>
        this.toView(c, byStatus.get(c.id)?.isCreator ? 'CREATOR' : 'MEMBER', 'PENDING', byStatus.get(c.id)?.joinSource, activityByCircle.get(c.id) ?? null),
      ),
      available: available.map((c) => this.toView(c, null, null, undefined, activityByCircle.get(c.id) ?? null)),
    };
  }

  /** 人员选取弹窗的数据源（规范 §7.5.3）：已加入的圈 / 我创建的圈 / 宾客名单 */
  async pickerSources(scope: OwnerScope): Promise<{
    circlesJoined: Array<{ id: string; name: string; type: string; memberCount: number }>;
    circlesOwned: Array<{ id: string; name: string; type: string; memberCount: number }>;
    guestLists: Array<{ id: string; name: string; recordCount: number }>;
  }> {
    const [partitioned, owned, guestLists] = await Promise.all([
      this.listPartitioned(scope),
      this.prisma.socialCircle.findMany({
        where: this.isolationWhere(scope, { archivedAt: null, deletedAt: null }),
        include: { _count: { select: { members: true } } },
        orderBy: { updatedAt: 'desc' },
      }),
      this.prisma.guestList.findMany({
        where: this.guestListIsolation(scope),
        include: { _count: { select: { records: true } } },
        orderBy: { updatedAt: 'desc' },
      }),
    ]);
    const summary = (c: { id: string; name: string; type: string; _count?: { members: number } }) => ({
      id: c.id,
      name: c.name,
      type: c.type,
      memberCount: c._count?.members ?? 0,
    });
    return {
      circlesJoined: partitioned.joined.map(summary),
      circlesOwned: owned.map((c) => this.toView(c, 'CREATOR', 'JOINED')).map((c) => ({ id: c.id, name: c.name, type: c.type, memberCount: c.memberCount })),
      guestLists: guestLists.map((g) => ({ id: g.id, name: g.name, recordCount: g._count?.records ?? 0 })),
    };
  }

  async detail(scope: OwnerScope, id: string): Promise<{ circle: CircleView; members: MemberView[] }> {
    const circle = await this.prisma.socialCircle.findFirst({
      where: { id, ...this.isolationWhere(scope) },
      include: { _count: { select: { members: true } }, members: { orderBy: [{ isCreator: 'desc' }, { createdAt: 'asc' }] } },
    });
    // 也允许「我是成员但不是归属owner」的访问（共享圈被邀请加入）
    if (!circle) {
      const membership = await this.prisma.circleMember.findFirst({
        where: { circleId: id, userId: scope.userId, status: { in: ['JOINED', 'PENDING'] } },
      });
      if (!membership) throw err404();
      const shared = await this.prisma.socialCircle.findFirst({
        where: { id, deletedAt: null },
        include: { _count: { select: { members: true } }, members: { orderBy: [{ isCreator: 'desc' }, { createdAt: 'asc' }] } },
      });
      if (!shared) throw err404();
      // 一票一活动：本圈已绑定的活动摘要（按钮切换「活动详情」；删除活动后自然回退为「发起活动」）
      const activity = (await this.activityRefsByCircle([id], () => shared.ownerId)).get(id) ?? null;
      return {
        circle: this.toView(shared, membership.isCreator ? 'CREATOR' : 'MEMBER', membership.status, membership.joinSource, activity),
        members: this.toMemberViews(shared.members, membership.isCreator),
      };
    }
    const activity = (await this.activityRefsByCircle([id], () => circle.ownerId)).get(id) ?? null;
    return {
      circle: this.toView(circle, 'CREATOR', 'JOINED', undefined, activity),
      members: this.toMemberViews(circle.members, true),
    };
  }

  async update(scope: OwnerScope, id: string, dto: { name?: string; type?: string; description?: string | null; tags?: string[]; visibility?: string; collectFieldDefs?: unknown }) {
    await this.mustOwn(scope, id);
    const data: Record<string, unknown> = {};
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!name) throw err422({ code: 'INVALID_PARAMS', message: '社交圈名称必填' });
      data.name = name;
    }
    if (dto.type !== undefined) {
      if (!CIRCLE_TYPES.includes(dto.type as (typeof CIRCLE_TYPES)[number])) {
        throw err422({ code: 'INVALID_PARAMS', message: `社交圈类型必须是 ${CIRCLE_TYPES.join('/')}` });
      }
      data.type = dto.type;
    }
    if (dto.description !== undefined) data.description = dto.description?.trim() || null;
    if (dto.tags !== undefined) data.tags = dto.tags;
    if (dto.visibility !== undefined) {
      if (!CIRCLE_VISIBILITY.includes(dto.visibility as (typeof CIRCLE_VISIBILITY)[number])) {
        throw err422({ code: 'INVALID_PARAMS', message: `可见范围必须是 ${CIRCLE_VISIBILITY.join('/')}` });
      }
      data.visibility = dto.visibility;
    }
    if (dto.collectFieldDefs !== undefined) {
      data.collectFieldDefs = this.resolveCollectDefs(dto.collectFieldDefs) as unknown as object[];
    }
    const updated = await this.prisma.socialCircle.update({
      where: { id },
      data,
      include: { _count: { select: { members: true } } },
    });
    return this.toView(updated, 'CREATOR', 'JOINED');
  }

  /** 软删（回收站语义，可恢复） */
  async remove(scope: OwnerScope, id: string) {
    await this.mustOwn(scope, id);
    await this.prisma.socialCircle.update({ where: { id }, data: { deletedAt: new Date() } });
    return { id, deleted: true };
  }

  /* ────────────────── 回收站（软删闭环：入站 / 恢复 / 彻底删除） ────────────────── */

  /**
   * 回收站列表：本作用域下已软删的社交圈。
   * 成员数据随圈完整保留（软删不碰 CircleMember 行），恢复即整体回归。
   */
  async listRecycleBin(scope: OwnerScope) {
    const rows = await this.prisma.socialCircle.findMany({
      where: { ...this.ownerWhere(scope), deletedAt: { not: null } },
      orderBy: { deletedAt: 'desc' },
      include: {
        _count: { select: { members: true } },
        members: { orderBy: [{ isCreator: 'desc' }, { createdAt: 'asc' }] },
      },
    });
    return { items: rows.map((c) => this.toRecycleView(c)) };
  }

  /**
   * 回收站视图（圈主视角：成员含敏列，phone 已脱敏）。
   * 供前端「查看名单」只读展示被隐藏的成员；无需单独恢复成员。
   */
  private toRecycleView(
    c: {
      id: string;
      name: string;
      type: string;
      description: string | null;
      tags: string[];
      visibility: string;
      archivedAt: Date | null;
      deletedAt: Date | null;
      createdAt: Date;
      _count?: { members: number };
      members: Array<Parameters<SocialCircleService['toMemberView']>[0]>;
    },
  ) {
    return {
      id: c.id,
      name: c.name,
      type: c.type,
      description: c.description,
      tags: c.tags,
      visibility: c.visibility,
      archivedAt: c.archivedAt,
      // 查询已过滤 deletedAt != null，运行时必为非空
      deletedAt: c.deletedAt as Date,
      createdAt: c.createdAt,
      memberCount: c._count?.members ?? 0,
      members: this.toMemberViews(c.members, true),
    };
  }

  /** 从回收站恢复：仅复位 deletedAt；archivedAt 是正交状态机，不随恢复改动 */
  async restore(scope: OwnerScope, id: string) {
    const c = await this.prisma.socialCircle.findFirst({
      where: { id, ...this.ownerWhere(scope), deletedAt: { not: null } },
    });
    if (!c) throw err404();
    const updated = await this.prisma.socialCircle.update({
      where: { id },
      data: { deletedAt: null },
      include: { _count: { select: { members: true } } },
    });
    return { circle: this.toView(updated, 'CREATOR', 'JOINED') };
  }

  /**
   * 彻底删除（仅回收站内）：物理级联真删，无保留期自动清理之外的唯一入口。
   * 未软删的圈 / 不属于本 scope → 404（对齐总台「回收站外无物理删除入口」）。
   */
  async purge(scope: OwnerScope, id: string) {
    const c = await this.prisma.socialCircle.findFirst({
      where: { id, ...this.ownerWhere(scope), deletedAt: { not: null } },
    });
    if (!c) throw err404();
    await this.prisma.$transaction([
      // 对齐 schema 的 InvitationActivity.circle onDelete: SetNull 语义
      this.prisma.invitationActivity.updateMany({ where: { circleId: id }, data: { circleId: null } }),
      // DB 无 FK 级联（迁移里没有外键 DDL），必须显式清理成员行
      this.prisma.circleMember.deleteMany({ where: { circleId: id } }),
      this.prisma.socialCircle.delete({ where: { id } }),
    ]);
    return { id, purged: true };
  }

  async archive(scope: OwnerScope, id: string) {
    await this.mustOwn(scope, id);
    const c = await this.prisma.socialCircle.update({
      where: { id },
      data: { archivedAt: new Date() },
      include: { _count: { select: { members: true } } },
    });
    return this.toView(c, 'CREATOR', 'JOINED');
  }

  async unarchive(scope: OwnerScope, id: string) {
    await this.mustOwn(scope, id);
    const c = await this.prisma.socialCircle.update({
      where: { id },
      data: { archivedAt: null },
      include: { _count: { select: { members: true } } },
    });
    return this.toView(c, 'CREATOR', 'JOINED');
  }

  /* ────────────────── 成员 ────────────────── */

  async addMembers(scope: OwnerScope, circleId: string, dto: AddMembersDto): Promise<{ added: number; skipped: number }> {
    await this.mustOwn(scope, circleId);
    const list = dto.members ?? [];
    if (!list.length) throw err422({ code: 'INVALID_PARAMS', message: 'members 不能为空' });
    if (list.length > 500) throw err422({ code: 'INVALID_PARAMS', message: '单次最多添加 500 人' });

    let added = 0;
    let skipped = 0;
    for (const m of list) {
      const name = (m.name ?? '').trim();
      if (!m.userId && !name) {
        skipped += 1;
        continue;
      }
      // 幂等锚点：userId 命中则更新而非重复插入
      const existing = m.userId
        ? await this.prisma.circleMember.findFirst({ where: { circleId, userId: m.userId } })
        : await this.prisma.circleMember.findFirst({
            where: { circleId, identity: m.phone?.trim() || null, userId: null },
          });
      if (existing) {
        skipped += 1;
        continue;
      }
      try {
        const extraRes = sanitizeMemberExtra(m.extra);
        if (!extraRes.ok) throw err422({ code: 'INVALID_PARAMS', message: extraRes.error });
        await this.prisma.circleMember.create({
          data: {
            circleId,
            userId: m.userId ?? null,
            identity: m.userId ? null : (m.phone?.trim() || name),
            memberName: name || '待完善',
            memberTitle: m.memberTitle?.trim() || null,
            relation: m.relation ?? null,
            gender: m.gender ?? null,
            phoneEnc: m.phone?.trim() || null,
            unit: m.unit?.trim() || null,
            wechat: m.wechat?.trim() || null,
            qq: m.qq?.trim() || null,
            address: m.address?.trim() || null,
            remark: m.remark?.trim() || null,
            extra: extraRes.extra as unknown as object,
            joinSource: 'MANUAL',
            status: 'PENDING',
          },
        });
        added += 1;
      } catch (e) {
        // 唯一约束冲突（并发加入）→ 视为已存在；其余为参数校验失败，直接抛
        if (e instanceof BadRequestException) throw e;
        skipped += 1;
      }
    }
    await this.prisma.socialCircle.update({ where: { id: circleId }, data: { updatedAt: new Date() } });
    return { added, skipped };
  }

  async updateMember(
    scope: OwnerScope,
    circleId: string,
    memberId: string,
    dto: {
      memberName?: string;
      memberTitle?: string | null;
      relation?: string | null;
      status?: string;
      remark?: string | null;
      gender?: string | null;
      phone?: string | null;
      unit?: string | null;
      wechat?: string | null;
      qq?: string | null;
      address?: string | null;
      extra?: Record<string, string> | null;
    },
  ) {
    await this.mustOwn(scope, circleId);
    const member = await this.prisma.circleMember.findFirst({ where: { id: memberId, circleId } });
    if (!member) throw err404();

    const data: Record<string, unknown> = {};
    if (dto.memberName !== undefined) {
      const nm = dto.memberName.trim();
      if (!nm) throw err422({ code: 'INVALID_PARAMS', message: '圈内姓名不能为空' });
      data.memberName = nm;
    }
    if (dto.memberTitle !== undefined) data.memberTitle = dto.memberTitle?.trim() || null;
    if (dto.relation !== undefined) {
      if (dto.relation !== null && !MEMBER_RELATIONS.includes(dto.relation as (typeof MEMBER_RELATIONS)[number])) {
        throw err422({ code: 'INVALID_PARAMS', message: `关系必须是 ${MEMBER_RELATIONS.join('/')}` });
      }
      data.relation = dto.relation;
    }
    if (dto.gender !== undefined) {
      if (dto.gender !== null && !MEMBER_GENDERS.includes(dto.gender as (typeof MEMBER_GENDERS)[number])) {
        throw err422({ code: 'INVALID_PARAMS', message: `性别必须是 ${MEMBER_GENDERS.join('/')}` });
      }
      data.gender = dto.gender;
    }
    if (dto.phone !== undefined) data.phoneEnc = dto.phone?.trim() || null;
    if (dto.unit !== undefined) data.unit = dto.unit?.trim() || null;
    if (dto.wechat !== undefined) data.wechat = dto.wechat?.trim() || null;
    if (dto.qq !== undefined) data.qq = dto.qq?.trim() || null;
    if (dto.address !== undefined) data.address = dto.address?.trim() || null;
    if (dto.remark !== undefined) data.remark = dto.remark?.trim() || null;
    if (dto.extra !== undefined) {
      const extraRes = sanitizeMemberExtra(dto.extra);
      if (!extraRes.ok) throw err422({ code: 'INVALID_PARAMS', message: extraRes.error });
      data.extra = extraRes.extra as unknown as object;
    }
    if (dto.status !== undefined) {
      if (!MEMBER_STATUS.includes(dto.status as (typeof MEMBER_STATUS)[number])) {
        throw err422({ code: 'INVALID_PARAMS', message: `成员状态必须是 ${MEMBER_STATUS.join('/')}` });
      }
      data.status = dto.status;
      // 状态与时间戳同笔落库，避免双写不一致
      if (dto.status === 'JOINED' && !member.joinedAt) data.joinedAt = new Date();
      if (dto.status === 'LEFT') data.leftAt = new Date();
    }
    const updated = await this.prisma.circleMember.update({ where: { id: memberId }, data });
    return this.toMemberView(updated, true);
  }

  async removeMember(scope: OwnerScope, circleId: string, memberId: string) {
    await this.mustOwn(scope, circleId);
    const member = await this.prisma.circleMember.findFirst({ where: { id: memberId, circleId } });
    if (!member) throw err404();
    if (member.isCreator) throw err409('CREATOR_LOCKED', '不能移除社交圈发起人');
    await this.prisma.circleMember.delete({ where: { id: memberId } });
    return { id: memberId, deleted: true };
  }

  /** 我接受邀请（PENDING → JOINED） */
  async join(scope: OwnerScope, circleId: string) {
    const circle = await this.prisma.socialCircle.findFirst({ where: { id: circleId, deletedAt: null } });
    if (!circle) throw err404();
    const membership = await this.prisma.circleMember.findFirst({
      where: { circleId, userId: scope.userId },
    });
    if (!membership) throw err404();
    if (membership.status === 'JOINED') return { circleId, status: 'JOINED' };
    if (membership.status === 'REJECTED') throw err409('MEMBER_REJECTED', '该邀请已被拒绝，无法重复加入');
    const updated = await this.prisma.circleMember.update({
      where: { id: membership.id },
      data: { status: 'JOINED', joinedAt: new Date(), leftAt: null },
    });
    return { circleId, status: updated.status, joinedAt: updated.joinedAt };
  }

  /** 我拒绝邀请（PENDING → REJECTED） */
  async reject(scope: OwnerScope, circleId: string) {
    const membership = await this.prisma.circleMember.findFirst({
      where: { circleId, userId: scope.userId },
    });
    if (!membership) throw err404();
    if (membership.status !== 'PENDING') throw err409('MEMBER_STATUS_INVALID', '仅待加入状态可拒绝');
    const updated = await this.prisma.circleMember.update({
      where: { id: membership.id },
      data: { status: 'REJECTED' },
    });
    return { circleId, status: updated.status };
  }

  /**
   * 我自助申请加入「可加入」区的共享圈（无邀请关系时走这条）。
   * 落 PENDING（joinSource=REQUEST）等待发起人确认；LEFT 历史关系可复活重申请，
   * REJECTED 必须由发起人重新发邀请（防止被拒后反复自助申请）。
   */
  async requestJoin(scope: OwnerScope, circleId: string) {
    const circle = await this.prisma.socialCircle.findFirst({
      where: { id: circleId, deletedAt: null, archivedAt: null },
    });
    if (!circle) throw err404();
    if (circle.visibility !== 'SHARED') {
      throw err409('CIRCLE_NOT_SHARED', '该社交圈未共享给他人，无法自助加入');
    }
    if (circle.ownerId === scope.userId && circle.ownerType === 'SELF') {
      throw err409('CIRCLE_OWNED', '你已经是该社交圈的发起人');
    }
    const existing = await this.prisma.circleMember.findFirst({
      where: { circleId, userId: scope.userId },
    });
    if (existing && existing.status === 'JOINED') return { circleId, status: 'JOINED' };
    if (existing && existing.status === 'PENDING') return { circleId, status: 'PENDING' };
    if (existing && existing.status === 'REJECTED') {
      throw err409('MEMBER_REJECTED', '你的加入申请已被拒绝，请联系发起人重新邀请');
    }
    if (existing) {
      const revived = await this.prisma.circleMember.update({
        where: { id: existing.id },
        data: { status: 'PENDING', joinSource: 'REQUEST', leftAt: null, joinedAt: null },
      });
      return { circleId, status: revived.status };
    }
    const me = await this.prisma.user.findUnique({
      where: { id: scope.userId },
      select: { realName: true, nickname: true },
    });
    const created = await this.prisma.circleMember.create({
      data: {
        circleId,
        userId: scope.userId,
        memberName: (me?.realName || me?.nickname || '新成员').trim(),
        joinSource: 'REQUEST',
        status: 'PENDING',
      },
    });
    return { circleId, status: created.status };
  }

  /** 我撤销自己发出的加入申请（仅 REQUEST 来源的 PENDING 可撤销） */
  async cancelRequest(scope: OwnerScope, circleId: string) {
    const membership = await this.prisma.circleMember.findFirst({
      where: { circleId, userId: scope.userId },
    });
    if (!membership) throw err404();
    if (membership.joinSource === 'INVITE_LINK') {
      throw err409('INVITE_LOCKED', '该待加入来自发起人邀请，请改用拒绝');
    }
    if (membership.status !== 'PENDING') {
      throw err409('MEMBER_STATUS_INVALID', '仅待确认的申请可撤销');
    }
    await this.prisma.circleMember.delete({ where: { id: membership.id } });
    return { circleId, status: 'CANCELLED' };
  }

  /** 我退出社交圈（JOINED → LEFT） */
  async leave(scope: OwnerScope, circleId: string) {
    const circle = await this.prisma.socialCircle.findFirst({ where: { id: circleId, deletedAt: null } });
    if (!circle) throw err404();
    const membership = await this.prisma.circleMember.findFirst({
      where: { circleId, userId: scope.userId },
    });
    if (!membership) throw err404();
    if (membership.isCreator) throw err409('CREATOR_LOCKED', '发起人不能退出自己创建的社交圈，请先转让或删除');
    if (membership.status !== 'JOINED') throw err409('MEMBER_STATUS_INVALID', '当前状态不可退出');
    const updated = await this.prisma.circleMember.update({
      where: { id: membership.id },
      data: { status: 'LEFT', leftAt: new Date() },
    });
    return { circleId, status: updated.status, leftAt: updated.leftAt };
  }

  /* ────────────────── 推荐（一期：关系链 + 类型/标签） ────────────────── */

  async recommend(scope: OwnerScope) {
    const me = scope.userId;
    // 我的关系标签（来自已加入圈的 relation）
    const myRelations = await this.prisma.circleMember.findMany({
      where: { userId: me, status: 'JOINED', relation: { not: null } },
      select: { relation: true },
      distinct: ['relation'],
    });
    const relationSet = myRelations.map((r) => r.relation!).filter(Boolean);
    const myTypes = await this.prisma.circleMember.findMany({
      where: { userId: me, status: 'JOINED' },
      select: { circle: { select: { type: true, tags: true } } },
    });
    const typeSet = [...new Set(myTypes.map((m) => m.circle?.type).filter(Boolean))] as string[];
    const tagSet = [...new Set(myTypes.flatMap((m) => m.circle?.tags ?? []))];

    if (!relationSet.length && !typeSet.length && !tagSet.length) return [];

    return this.prisma.socialCircle.findMany({
      where: {
        visibility: 'SHARED',
        archivedAt: null,
        deletedAt: null,
        ownerId: { not: me },
        members: { none: { userId: me, status: { in: ['JOINED', 'PENDING'] } } },
        OR: [
          ...(relationSet.length
            ? [{ members: { some: { relation: { in: relationSet }, status: 'JOINED' } } }]
            : []),
          ...(typeSet.length ? [{ type: { in: typeSet } }] : []),
          ...(tagSet.length ? [{ tags: { hasSome: tagSet } }] : []),
        ],
      },
      include: { _count: { select: { members: true } } },
      orderBy: { updatedAt: 'desc' },
      take: 20,
    }).then((rows) => rows.map((c) => this.toView(c, null, null)));
  }

  /* ────────────────── 内部工具 ────────────────── */

  private async mustOwn(scope: OwnerScope, id: string) {
    const c = await this.prisma.socialCircle.findFirst({ where: { id, ...this.isolationWhere(scope) } });
    if (!c) throw err404();
    return c;
  }

  private toView(
    c: { id: string; ownerId: string; name: string; type: string; description: string | null; tags: string[]; visibility: string; archivedAt: Date | null; createdAt: Date; updatedAt: Date; collectFieldDefs?: unknown; _count?: { members: number } },
    myRole: 'CREATOR' | 'MEMBER' | null,
    myStatus: string | null,
    myJoinSource?: string | null,
    activity: CircleActivityRef | null = null,
  ): CircleView {
    return {
      id: c.id,
      ownerId: c.ownerId,
      name: c.name,
      type: c.type,
      description: c.description,
      tags: c.tags,
      visibility: c.visibility,
      collectFieldDefs: Array.isArray(c.collectFieldDefs) ? (c.collectFieldDefs as CollectFieldDef[]) : [],
      archivedAt: c.archivedAt,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      myRole,
      myStatus,
      myJoinSource: myJoinSource ?? null,
      activity,
      memberCount: c._count?.members ?? 0,
    };
  }

  /**
   * 批量取一批圈子的活动摘要（一票一活动）。
   * 同一圈存在多条活动时（历史数据）优先取**圈归属人**发起的那条，其次取最近更新的，
   * 保证圈主点「活动详情」落到的必然是自己的活动。
   */
  private async activityRefsByCircle(circleIds: string[], ownerOf: (id: string) => string | undefined): Promise<Map<string, CircleActivityRef>> {
    const out = new Map<string, CircleActivityRef>();
    /** circleId → 是否已锁定「圈归属人发起」的活动（锁定后其余活动不再参选） */
    const locked = new Set<string>();
    if (!circleIds.length) return out;
    const rows = await this.prisma.invitationActivity.findMany({
      where: { circleId: { in: circleIds } },
      select: { id: true, circleId: true, title: true, status: true, ownerId: true, updatedAt: true },
      orderBy: { updatedAt: 'desc' },
    });
    for (const a of rows) {
      if (!a.circleId) continue;
      if (locked.has(a.circleId)) continue;
      const isCircleOwner = a.ownerId === ownerOf(a.circleId);
      if (out.has(a.circleId) && !isCircleOwner) continue; // 已有更近的活动且当前非圈属主 → 跳过
      out.set(a.circleId, { id: a.id, title: a.title, status: a.status });
      if (isCircleOwner) locked.add(a.circleId);
    }
    return out;
  }

  private toMemberView(m: {
    id: string; userId: string | null; memberName: string; memberTitle: string | null;
    relation: string | null; status: string; joinSource: string; joinedAt: Date | null;
    isCreator: boolean; remark: string | null;
    gender?: string | null; phoneEnc?: string | null; unit?: string | null;
    wechat?: string | null; qq?: string | null; address?: string | null;
    extra?: unknown;
  }, includeSensitive: boolean): MemberView {
    const view: MemberView = {
      id: m.id,
      userId: m.userId,
      memberName: m.memberName,
      memberTitle: m.memberTitle,
      relation: m.relation,
      status: m.status,
      joinSource: m.joinSource,
      joinedAt: m.joinedAt,
      isCreator: m.isCreator,
      gender: m.gender ?? null,
      phoneMasked: m.phoneEnc ? maskPhone(m.phoneEnc) : null,
      unit: m.unit ?? null,
    };
    // 敏列（微信号 / QQ / 家庭住址）与内部备注只对圈主/管理员下发
    if (includeSensitive) {
      view.wechat = m.wechat ?? null;
      view.qq = m.qq ?? null;
      view.address = m.address ?? null;
      view.remark = m.remark;
      view.extra = toExtraRecord(m.extra);
    }
    return view;
  }

  /** 成员列表：仅圈主可见 remark（发起人内部备注） */
  private toMemberViews(
    members: Array<Parameters<SocialCircleService['toMemberView']>[0]>,
    includeSensitive: boolean,
  ): MemberView[] {
    return members.map((m) => this.toMemberView(m, includeSensitive));
  }
}
