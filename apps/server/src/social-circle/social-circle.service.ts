import { Injectable, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { GuestListService, type OwnerScope } from '../guest-list/guest-list.service';
import type { JwtUser } from '../common/types/jwt-user';
import {
  sanitizeCollectFieldDefs,
  MEMBER_FIELD_BY_COLLECT_KEY,
  normalizeGuestData,
  validateGuestData,
  type CollectFieldDef,
  type GuestData,
  type GuestFieldDef,
} from '@h5design/core';
import { recordRecycleItem, clearRecycleItem } from '../recycle/recycle-writer';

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

// ── 社交圈共享（Feature A/B）相关类型 ──
export type CircleShareKind = 'PROVIDER' | 'GUEST';
type CircleShareRow = {
  id: string;
  circleId: string;
  shareKind: string;
  targetId: string;
  ownerId: string;
  ownerType: string;
  orgId: string | null;
  clientId: string | null;
  fieldKeys: string[];
  memberIds: string[];
  sharedAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};
export interface CircleShareView {
  id: string;
  circleId: string;
  shareKind: string;
  targetId: string;
  targetName: string;
  fieldKeys: string[];
  memberIds: string[];
  sharedAt: Date;
  revokedAt: Date | null;
}
export interface UserSearchView {
  id: string;
  realName: string | null;
  nickname: string | null;
  phoneMasked: string | null;
  role: string;
  providerStatus: string | null;
}
export interface SharedCircleView {
  shareId: string;
  shareKind: string;
  sharedAt: Date;
  owner: { id: string; realName: string | null; nickname: string | null } | null;
  circle: {
    id: string;
    name: string;
    type: string;
    description: string | null;
    visibility: string;
    collectFieldDefs: unknown;
  };
  members: MemberView[];
  readOnly: boolean;
}
/** 圈主全局视角：我发起的某条有效共享（含社交圈名称，供「社交圈名单共享」详情页） */
export interface MyShareView {
  id: string;
  circleId: string;
  circleName: string;
  shareKind: string;
  targetId: string;
  targetName: string;
  fieldKeys: string[];
  memberIds: string[];
  sharedAt: Date;
}

/**
 * 手机号脱敏（与运营端 user-console.controller.ts 同口径）：保留前 3 位与后 4 位。
 * 圈内联系资料一律脱敏下发，明文仅在后续短信/订阅推送瞬间使用。
 */
export function maskPhone(phone: string | null | undefined): string | null {
  const v = (phone ?? '').trim();
  if (!v) return null;
  if (/^1\d{10}$/.test(v)) return v.slice(0, 3) + '*'.repeat(7) + v.slice(-4);
  // 非标准格式（国际号 / 带分隔符 / 位数异常）：保守脱敏，绝不明文下发。
  // 成员手机号入口只 trim 不校验格式，任何「原样返回」都等于在共享链路
  // （shared-with-me / 检索结果）把接收方不该看的号码明文泄露出去。
  if (v.length <= 6) return '*'.repeat(v.length);
  return v.slice(0, 3) + '*'.repeat(v.length - 6) + v.slice(-3);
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
  /** Feature B：是否对宾客共享可见（仅 circle.visibility=SHARED 生效；圈主勾选，宾客端按此过滤） */
  guestVisible: boolean;
  /** 成员隐藏（2026-10-24）：勾选后在所有下游场景不可见且不参与选择；仅圈主编辑页下发与管理 */
  hidden: boolean;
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
   * effectiveUser 的异步版：ADMIN 监督窗口额外按被视察者**真实角色**落主。
   * shared-with-me 的 PROVIDER 校验依赖 role，仅改 id 会把 ADMIN+subject 误拒
   * （FORBIDDEN_KIND）→ 运营端服务商视角看不到用户共享的社交圈名单（两端管线不同步）。
   * 被视察用户不存在时保持 id 改写，由下游查询自然落空。
   */
  async effectiveUserAsRole(user: JwtUser, subject?: string): Promise<JwtUser> {
    if (user.role !== 'ADMIN' || !subject) return user;
    const target = await this.prisma.user.findUnique({ where: { id: subject }, select: { role: true } });
    return target ? { ...user, id: subject, role: target.role } : { ...user, id: subject };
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
        // 成员隐藏（2026-10-24）：重组新圈不搬运源圈已隐藏的成员
        where: { circleId: src.id, status: { in: ['JOINED', 'PENDING'] }, hidden: false },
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
            // 成员隐藏（2026-10-24）：列表人数按「下游可见」口径统计（剔除 hidden）
            include: { _count: { select: { members: { where: { hidden: false } } } } },
            orderBy: { updatedAt: 'desc' },
          })
        : [],
      pendingIds.length
        ? this.prisma.socialCircle.findMany({
            where: { id: { in: pendingIds }, deletedAt: null, archivedAt: null },
            include: { _count: { select: { members: { where: { hidden: false } } } } },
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
        include: { _count: { select: { members: { where: { hidden: false } } } } },
        orderBy: { updatedAt: 'desc' },
        take: 50,
      }),
    ]);

    // 一票一活动：批量附加各圈已绑定的活动摘要（前端按钮据此切换「发起活动 / 活动详情」）
    const ownerById = new Map<string, string>();
    for (const c of [...joinedCircles, ...pendingCircles, ...available]) ownerById.set(c.id, c.ownerId);
    const activityByCircle = await this.activityRefsByCircle([...ownerById.keys()], (id) => ownerById.get(id));

    // 契约级去重（2026-10-24）：三个分区按圈 id 唯一，杜绝「同一可加入项被重复返回/展示」。
    // 查询本身（id in 单表 / none 子查询）不会产生重复行，此处为不变量保证：
    // 即便未来查询条件演进（如引入 relation join），接口契约仍保持「一个圈最多出现一次」。
    const dedupeById = <T extends { id: string }>(rows: T[]): T[] => [...new Map(rows.map((r) => [r.id, r])).values()];

    return {
      joined: dedupeById(joinedCircles).map((c) =>
        this.toView(c, byStatus.get(c.id)?.isCreator ? 'CREATOR' : 'MEMBER', 'JOINED', undefined, activityByCircle.get(c.id) ?? null),
      ),
      pending: dedupeById(pendingCircles).map((c) =>
        this.toView(c, byStatus.get(c.id)?.isCreator ? 'CREATOR' : 'MEMBER', 'PENDING', byStatus.get(c.id)?.joinSource, activityByCircle.get(c.id) ?? null),
      ),
      available: dedupeById(available).map((c) => this.toView(c, null, null, undefined, activityByCircle.get(c.id) ?? null)),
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
        // 成员隐藏（2026-10-24）：选取器人数按「可选」口径统计（剔除 hidden）
        include: { _count: { select: { members: { where: { hidden: false } } } } },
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

  /**
   * 详情 + 成员名单。
   *
   * 成员隐藏（2026-10-24）：`hidden=true` 的成员在所有下游场景不可见且不参与选择，
   * 过滤统一在本查询接口完成（非仅前端隐藏）：
   *  - 圈主编辑页传 `includeHidden=true` → 下发全员（含隐藏，带 hidden 标记），供勾选/取消隐藏；
   *  - 其余调用方（共享详情页 / 从圈建名单弹窗 / 人员选取器）缺省 → 过滤隐藏成员；
   *  - 非圈主的圈成员视角一律过滤隐藏成员（发起人记录同样生效）。
   * includeHidden 仅在归属隔离命中（圈主/代客归属人）时生效，成员视角不放大。
   */
  async detail(scope: OwnerScope, id: string, opts?: { includeHidden?: boolean }): Promise<{ circle: CircleView; members: MemberView[] }> {
    const includeHidden = opts?.includeHidden === true;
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
      // Feature B 接收侧：SHARED 圈的非圈主视角，仅下发 guestVisible=true 的成员（圈主勾选了「共享」的记录）；
      // 成员隐藏对普通成员与发起人记录同样生效：hidden 一律滤除（含 PRIVATE 圈的成员视角）。
      const visibleMembers = shared.members
        .filter((m) => !m.hidden)
        .filter((m) => (shared.visibility === 'SHARED' ? (m.guestVisible ?? false) : true));
      const view = this.toView(shared, membership.isCreator ? 'CREATOR' : 'MEMBER', membership.status, membership.joinSource, activity);
      view.memberCount = visibleMembers.length;
      return {
        circle: view,
        members: this.toMemberViews(visibleMembers, membership.isCreator),
      };
    }
    const activity = (await this.activityRefsByCircle([id], () => circle.ownerId)).get(id) ?? null;
    // 圈主/归属人视角：编辑页要看到隐藏成员（带标记）才能取消隐藏；其余调用方过滤。
    const ownerMembers = includeHidden ? circle.members : circle.members.filter((m) => !m.hidden);
    const view = this.toView(circle, 'CREATOR', 'JOINED', undefined, activity);
    view.memberCount = ownerMembers.length;
    return {
      circle: view,
      members: this.toMemberViews(ownerMembers, true),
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

  /** 软删（回收站语义，可恢复）；同事务写通用回收站登记行（2026-10-23） */
  async remove(scope: OwnerScope, id: string) {
    await this.mustOwn(scope, id);
    const memberCount = await this.prisma.circleMember.count({ where: { circleId: id } });
    const circle = await this.prisma.socialCircle.findFirst({
      where: { id },
      select: { name: true, type: true, visibility: true, ownerId: true, ownerType: true, orgId: true, clientId: true },
    });
    await this.prisma.$transaction(async (tx) => {
      await tx.socialCircle.update({ where: { id }, data: { deletedAt: new Date() } });
      await recordRecycleItem(tx, {
        contentType: 'CIRCLE',
        contentId: id,
        contentName: circle?.name ?? '',
        owner: {
          userId: circle?.ownerId ?? scope.userId,
          ownerType: circle?.ownerType ?? scope.ownerType,
          orgId: circle?.orgId ?? null,
          clientId: circle?.clientId ?? null,
        },
        meta: { memberCount, type: circle?.type ?? 'OTHER', visibility: circle?.visibility ?? 'PRIVATE' },
      });
    });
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

  /** 从回收站恢复：仅复位 deletedAt；archivedAt 是正交状态机，不随恢复改动。
   *  通用回收站登记行同事务清除（2026-10-23） */
  async restore(scope: OwnerScope, id: string) {
    const c = await this.prisma.socialCircle.findFirst({
      where: { id, ...this.ownerWhere(scope), deletedAt: { not: null } },
      select: { id: true },
    });
    if (!c) throw err404();
    await this.prisma.$transaction(async (tx) => {
      await tx.socialCircle.update({ where: { id }, data: { deletedAt: null } });
      await clearRecycleItem(tx, 'CIRCLE', id);
    });
    const updated = await this.prisma.socialCircle.findFirstOrThrow({
      where: { id },
      include: { _count: { select: { members: true } } },
    });
    return { circle: this.toView(updated, 'CREATOR', 'JOINED') };
  }

  /**
   * 彻底删除（仅回收站内）：物理级联真删，无保留期自动清理之外的唯一入口。
   * 未软删的圈 / 不属于本 scope → 404（对齐总台「回收站外无物理删除入口」）。
   * 通用回收站登记行同事务清除；源圈已缺失时幂等清理僵尸登记行。
   */
  async purge(scope: OwnerScope, id: string) {
    const c = await this.prisma.socialCircle.findFirst({
      where: { id, ...this.ownerWhere(scope) },
      select: { id: true, deletedAt: true },
    });
    if (c && !c.deletedAt) throw err404();
    await this.prisma.$transaction(async (tx) => {
      if (c) {
        // 对齐 schema 的 InvitationActivity.circle onDelete: SetNull 语义
        await tx.invitationActivity.updateMany({ where: { circleId: id }, data: { circleId: null } });
        // DB 无 FK 级联（迁移里没有外键 DDL），必须显式清理成员行
        await tx.circleMember.deleteMany({ where: { circleId: id } });
        // 共享行同需显式清理：schema 虽标 onDelete: Cascade，但库里无外键 DDL，
        // 遗漏会残留孤儿 CircleShare（接收方读时虽被滤除，但数据不清、且圈 id 可被复用撞唯一键）
        await tx.circleShare.deleteMany({ where: { circleId: id } });
        await tx.socialCircle.delete({ where: { id } });
      }
      await clearRecycleItem(tx, 'CIRCLE', id);
    });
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

  /**
   * 「圈内名单」外部导入（2026-10-22）：从既有宾客名单批量导入为圈成员。
   *
   * 背景：圈内名单是**两类人员**的合流处 —— ① 活动分享采集（宾客自助提交，见
   * SocialActivityService.submitInvite）；② 外部名单导入（本方法）。导入入口已从
   * 「活动详情·宾客」移至「社交圈详情·圈内名单」（导入宾客按钮）。
   *
   * 口径：与创建页 `sourceListId` 分支完全一致（同一套键映射），并用身份三键
   * （userId / 手机号 identity / 姓名）去重；返回 added / skipped 供前端明确提示。
   */
  async importMembers(
    scope: OwnerScope,
    circleId: string,
    dto: { listId?: string },
  ): Promise<{ added: number; skipped: number }> {
    await this.mustOwn(scope, circleId);
    const listId = (dto.listId ?? '').trim();
    if (!listId) throw err422({ code: 'INVALID_PARAMS', message: '请选择要导入的宾客名单' });
    const list = await this.prisma.guestList.findFirst({
      where: { id: listId, ...this.guestListIsolation(scope) },
      select: { id: true },
    });
    if (!list) throw err404();

    const records = await this.prisma.guestRecord.findMany({
      where: { listId: list.id, deletedAt: null },
      select: { data: true },
      orderBy: { seq: 'asc' },
      take: 5000,
    });

    const existing = await this.prisma.circleMember.findMany({
      where: { circleId },
      select: { userId: true, identity: true, memberName: true },
    });
    const seenUser = new Set(existing.map((m) => m.userId).filter(Boolean) as string[]);
    const seenIdentity = new Set(existing.map((m) => m.identity).filter(Boolean) as string[]);
    const nameKey = (s: string) => s.replace(/[\s\u2764\uFE0F]+/g, '');
    const seenName = new Set(existing.map((m) => nameKey(m.memberName)).filter(Boolean));

    let added = 0;
    let skipped = 0;
    for (const r of records) {
      const m = this.memberFromRecord(r.data);
      if (!m) {
        skipped += 1;
        continue;
      }
      const nk = nameKey(m.memberName);
      if ((m.identity && seenIdentity.has(m.identity)) || (nk && seenName.has(nk))) {
        skipped += 1;
        continue;
      }
      const extraRes = sanitizeMemberExtra(m.extra);
      if (!extraRes.ok) {
        skipped += 1;
        continue;
      }
      try {
        await this.prisma.circleMember.create({
          data: {
            circleId,
            userId: null,
            identity: m.identity,
            memberName: m.memberName,
            memberTitle: m.memberTitle,
            relation: m.relation,
            gender: m.gender,
            phoneEnc: m.phoneEnc,
            unit: m.unit,
            wechat: m.wechat,
            qq: m.qq,
            address: m.address,
            extra: extraRes.extra as unknown as object,
            // 圈主手工导入 ≠ 待审批：直接视为已加入（来源仍是 MANUAL，不参与邀请流）
            joinSource: 'MANUAL',
            status: 'JOINED',
            joinedAt: new Date(),
          },
        });
        if (m.identity) seenIdentity.add(m.identity);
        if (nk) seenName.add(nk);
        added += 1;
      } catch {
        // 唯一约束冲突（并发导入同一人）→ 计为跳过，不中断整批
        skipped += 1;
      }
    }
    await this.prisma.socialCircle.update({ where: { id: circleId }, data: { updatedAt: new Date() } });
    return { added, skipped };
  }

  /**
   * 「从社交圈创建名单」（2026-10-22）：把圈内成员按用户勾选的字段导出为**新宾客名单**。
   *
   * 与 `importMembers`（名单 → 圈）互为反向，键映射共用同一套真值（`memberFromRecord`
   * 的逆映射），保证两个方向往返不丢字段、不产生第二套口径。
   *
   * 边界（与 detail() 同口径，不新造规则）：
   *  - 访问权：圈主或已加入（JOINED/PENDING）成员；越权 / 不存在一律 404；
   *  - 敏字段（微信号 / QQ / 家庭住址 / 备注 / extra）：仅圈主可导出——成员端勾选这些
   *    字段会在白名单校验处被 422 挡下（服务端不静默丢弃，避免"以为导出了其实没有"）；
   *  - 手机号：圈内视图恒脱敏下发，但名单 `phone` 字段本身即明文存储，故读库与映射
   *    **全部在服务端完成**；前端只传 circleId + 勾选字段 + 勾选成员，永不经手明文；
   *  - 先内存校验后落库：任一行过不了校验即整批不建名单（422），不产生空头名单。
   */
  async createGuestListFromCircle(
    scope: OwnerScope,
    circleId: string,
    dto: { fieldKeys?: string[]; memberIds?: string[]; name?: string },
  ): Promise<{ id: string; name: string; created: number; skipped: number }> {
    // 1. 读圈 + 成员（owner 走归属隔离；非 owner 但为圈成员也可访问，与 detail() 同一套判定）
    let circle = await this.prisma.socialCircle.findFirst({
      where: { id: circleId, ...this.isolationWhere(scope) },
      include: { members: { orderBy: [{ isCreator: 'desc' }, { createdAt: 'asc' }] } },
    });
    /**
     * 服务商代客共享路径（2026-10-24）：SP 既非圈主也非圈成员，凭有效 PROVIDER 共享记录
     * 把圈内成员物化为名下代客名单（批量生成②「宾客名单选择」弹窗选共享名单确认时用）。
     *  - 字段白名单 = 该条共享的 fieldKeys（圈主授权范围，与 sharedWithMe 脱敏口径同源）；
     *  - 手机号一律剔除：接收方视野只有脱敏号，且共享可撤销而物化名单会长期残留，不能落明文；
     *  - 成员口径与 sharedWithMe 对齐：滤 hidden + 仅 JOINED/PENDING。
     */
    let sharedWhitelist: Set<string> | null = null;
    if (!circle) {
      const membership = await this.prisma.circleMember.findFirst({
        where: { circleId, userId: scope.userId, status: { in: ['JOINED', 'PENDING'] } },
      });
      if (membership) {
        circle = await this.prisma.socialCircle.findFirst({
          where: { id: circleId, deletedAt: null },
          include: { members: { orderBy: [{ isCreator: 'desc' }, { createdAt: 'asc' }] } },
        });
        if (!circle) throw err404();
      } else {
        const share = await this.prisma.circleShare.findFirst({
          where: { circleId, targetId: scope.userId, shareKind: 'PROVIDER', revokedAt: null },
        });
        if (share) {
          const shared = await this.prisma.socialCircle.findFirst({
            where: { id: circleId, deletedAt: null },
            include: { members: { orderBy: [{ isCreator: 'desc' }, { createdAt: 'asc' }] } },
          });
          if (shared) {
            circle = shared;
            sharedWhitelist = new Set(
              (Array.isArray(share.fieldKeys) ? share.fieldKeys : []).filter(
                (k): k is string => typeof k === 'string' && k.length > 0 && k !== 'phone',
              ),
            );
          }
        }
        if (!circle) throw err404();
      }
    }
    const isCreator = circle.ownerId === scope.userId;
    // 成员隐藏（2026-10-24）：hidden 成员不参与「从圈建名单」——全员缺省与显式勾选
    // （含前端过期状态）一律以滤除后的集合为准，避免仅前端隐藏造成遗漏。
    // 共享路径额外对齐 sharedWithMe 的成员口径（仅 JOINED/PENDING）。
    const allMembers = circle.members;
    const members = sharedWhitelist
      ? allMembers.filter((m) => !m.hidden && (m.status === 'JOINED' || m.status === 'PENDING'))
      : allMembers.filter((m) => !m.hidden);
    if (!allMembers.length) {
      throw err422({ code: 'EMPTY_MEMBERS', message: '该社交圈暂无成员，无法创建名单' });
    }
    if (!members.length) {
      throw err422({ code: 'ALL_MEMBERS_HIDDEN', message: '该社交圈成员均已隐藏，暂无可选成员（可在编辑页取消隐藏）' });
    }

    // 2. 字段白名单：本圈「已使用」的字段（成员字段有真实值 / extra 键非空），非圈主剔除敏字段。
    //    共享路径以圈主授权范围（sharedWhitelist）为唯一白名单——敏字段是圈主主动共享给该 SP 的，
    //    与「非圈主剔除敏字段」不构成同一语义，故不并入 usedCircleFieldKeys(_, false)。
    const universe = sharedWhitelist ?? this.usedCircleFieldKeys(members, isCreator);
    // 共享路径的 extra 自定义字段同样来自圈主授权白名单，按圈主口径放行
    // （否则婚礼圈最常共享的桌号 table_no 会被 isCreator 门控丢掉，物化名单缺列）。
    const includeExtra = !!sharedWhitelist;
    const fieldKeys = [
      ...new Set((dto.fieldKeys ?? []).filter((k): k is string => typeof k === 'string' && k.length > 0)),
    ];
    if (!fieldKeys.length) throw err422({ code: 'EMPTY_FIELDS', message: '请至少勾选 1 个字段' });
    const unknownKeys = fieldKeys.filter((k) => !universe.has(k));
    if (unknownKeys.length) {
      throw err422({
        code: 'INVALID_FIELDS',
        message: `字段不存在或未在圈内使用：${unknownKeys.join('、')}`,
      });
    }

    // 3. 成员勾选：前端传勾选的 memberIds；缺省（undefined）= 全员，空数组 = 一个都没选（422）
    let picked = members;
    if (Array.isArray(dto.memberIds)) {
      const sel = new Set(dto.memberIds.filter((v): v is string => typeof v === 'string' && v.length > 0));
      picked = members.filter((m) => sel.has(m.id));
    }
    if (!picked.length) throw err422({ code: 'EMPTY_SELECTION', message: '请至少勾选 1 位成员' });

    // 4. 列定义 + 记录（成员字段 → 名单键；仅含勾选字段，normalizeGuestData 会剔除其余键）
    const collectDefs = (circle.collectFieldDefs ?? []) as unknown as CollectFieldDef[];
    const defs = fieldKeys.map((k) => this.memberFieldToGuestDef(k, collectDefs));
    const records: GuestData[] = [];
    let skipped = 0;
    for (const m of picked) {
      const data = this.memberToGuestData(m, fieldKeys, defs, isCreator, includeExtra);
      if (!data) {
        skipped += 1;
        continue;
      }
      records.push(data);
    }
    if (!records.length) {
      throw err422({ code: 'EMPTY_RECORDS', message: '所选成员按勾选字段均无可用数据，无法创建名单' });
    }

    // 5. 建名单（列定义快照 = 勾选字段，完全取代默认模板快照）+ 批量写记录。
    //    记录已在内存过 normalizeGuestData + validateGuestData，batchRecords 不会失败。
    //    sourceCircleId = 来源圈（2026-10-24 物化溯源）：批量生成②弹窗据此把物化名单
    //    从「自建代客名单」分组剔除（共享圈仍有效时仅出现在「共享名单」分组）。
    const listName = (dto.name ?? '').trim() || circle.name;
    const list = await this.guestLists.createList(scope, listName, undefined, defs, circle.id);
    await this.guestLists.batchRecords(scope, list.id, records, 'append', defs);
    return { id: list.id, name: list.name, created: records.length, skipped };
  }

  /**
   * 本圈「已使用」的字段集合（弹窗字段下拉的数据源；服务端同口径校验前端勾选，防篡改）：
   * 有真实数据的成员字段 + 非空 extra 键。非圈主剔除敏字段（与 toMemberView 下发口径一致）。
   */
  private usedCircleFieldKeys(
    members: Array<{
      memberName: string;
      memberTitle: string | null;
      gender: string | null;
      relation: string | null;
      phoneEnc: string | null;
      unit: string | null;
      wechat?: string | null;
      qq?: string | null;
      address?: string | null;
      remark?: string | null;
      extra?: unknown;
    }>,
    isCreator: boolean,
  ): Set<string> {
    const used = new Set<string>();
    for (const m of members) {
      if ((m.memberName ?? '').trim()) used.add('memberName');
      if ((m.memberTitle ?? '').trim()) used.add('memberTitle');
      if (m.gender) used.add('gender');
      if (m.relation) used.add('relation');
      if ((m.phoneEnc ?? '').trim()) used.add('phone');
      if ((m.unit ?? '').trim()) used.add('unit');
      if (isCreator) {
        if ((m.wechat ?? '').trim()) used.add('wechat');
        if ((m.qq ?? '').trim()) used.add('qq');
        if ((m.address ?? '').trim()) used.add('address');
        if ((m.remark ?? '').trim()) used.add('remark');
        for (const [k, v] of Object.entries(toExtraRecord(m.extra))) {
          if (v.trim()) used.add(k);
        }
      }
    }
    return used;
  }

  /** 成员字段 → 名单字段 key（memberFromRecord 的逆映射；extra 键原样透传） */
  private static readonly MEMBER_TO_GUEST_KEY: Record<string, string> = {
    memberName: 'guest_name',
    memberTitle: 'guest_title',
    gender: 'gender',
    relation: 'relationship',
    phone: 'phone',
    unit: 'work_unit',
    wechat: 'wechat',
    qq: 'qq',
    address: 'address',
    remark: 'remark',
  };

  /**
   * 共享字段 key → MemberView 键名。
   * 绝大多数一致；唯 phone 的视图键是脱敏后的 phoneMasked（maskPhone 输出），
   * 缺此映射会让「勾选了联系电话却看不到」——共享字段勾选形同虚设。
   */
  private static readonly SHARE_FIELD_VIEW_KEY: Record<string, string> = {
    phone: 'phoneMasked',
  };

  /** extra 键中文标签兜底（「活动设计」快照缺失时；与前端弹窗同口径） */
  private static readonly EXTRA_LABEL_FALLBACK: Record<string, string> = {
    husband_name: '丈夫姓名',
    wife_name: '夫人姓名',
    table_no: '桌号',
  };

  /** 圈内字段 → 名单列定义（GuestFieldDef）；extra 键标签优先取「活动设计」设计期快照 label */
  private memberFieldToGuestDef(key: string, collectDefs: CollectFieldDef[]): GuestFieldDef {
    switch (key) {
      case 'memberName':
        return { key: 'guest_name', label: '姓名', type: 'string', required: true, maxLen: 20, example: '张三' };
      case 'memberTitle':
        return { key: 'guest_title', label: '称谓', type: 'string', required: false, maxLen: 10, example: '' };
      case 'gender':
        return { key: 'gender', label: '性别', type: 'enum', required: false, values: ['M', 'F', 'U'], example: 'M' };
      case 'relation':
        return { key: 'relationship', label: '社交关系', type: 'string', required: false, maxLen: 20, example: '' };
      case 'phone':
        return {
          key: 'phone',
          label: '手机号',
          type: 'string',
          required: false,
          pattern: '^1[3-9]\\d{9}$',
          example: '13900001001',
        };
      case 'unit':
        return { key: 'work_unit', label: '工作单位', type: 'string', required: false, maxLen: 50, example: '' };
      case 'wechat':
        return { key: 'wechat', label: '微信号', type: 'string', required: false, maxLen: 40, example: '' };
      case 'qq':
        return { key: 'qq', label: 'QQ 号', type: 'string', required: false, maxLen: 20, example: '' };
      case 'address':
        return { key: 'address', label: '家庭住址', type: 'string', required: false, maxLen: 100, example: '' };
      case 'remark':
        return { key: 'remark', label: '备注', type: 'string', required: false, maxLen: 100, example: '' };
      default: {
        // extra 键（丈夫姓名 / 夫人姓名 / 桌号 / 运营端自定义占位符）
        const def = (collectDefs ?? []).find((d) => d.key === key);
        const label = def?.label || SocialCircleService.EXTRA_LABEL_FALLBACK[key] || key;
        return { key, label, type: 'string', required: false, maxLen: MEMBER_EXTRA_VALUE_MAX, example: '' };
      }
    }
  }

  /**
   * 圈成员 → 名单行（仅含勾选字段）。
   * 校验不过时优先把问题字段置空挽救整行（如手机号格式不符 → 该列留空，不影响整行入库）；
   * 仍不过（如必填姓名为空）或整行全空 → 返回 null（调用方计 skipped）。
   */
  private memberToGuestData(
    m: {
      memberName: string;
      memberTitle: string | null;
      gender: string | null;
      relation: string | null;
      phoneEnc: string | null;
      unit: string | null;
      wechat?: string | null;
      qq?: string | null;
      address?: string | null;
      remark?: string | null;
      extra?: unknown;
    },
    fieldKeys: string[],
    defs: GuestFieldDef[],
    isCreator: boolean,
    // extra 自定义字段放行口径：缺省 = isCreator（圈主路径）；共享路径显式传 true
    // （extra 键来自圈主授权白名单 sharedWhitelist，与敏字段门控不构成同一语义）。
    includeExtra: boolean = isCreator,
  ): GuestData | null {
    const raw: Record<string, unknown> = {
      guest_name: m.memberName,
      guest_title: m.memberTitle,
      gender: m.gender,
      relationship: m.relation,
      phone: m.phoneEnc,
      work_unit: m.unit,
      wechat: m.wechat,
      qq: m.qq,
      address: m.address,
      remark: m.remark,
    };
    if (includeExtra) Object.assign(raw, toExtraRecord(m.extra));
    const picked: Record<string, unknown> = {};
    for (const k of fieldKeys) {
      const gk = SocialCircleService.MEMBER_TO_GUEST_KEY[k] ?? k;
      picked[gk] = raw[gk];
    }
    let data = normalizeGuestData(picked, defs);
    let errs = validateGuestData(data, defs);
    if (errs.length) {
      // 挽救：问题字段置空后重试；仍不过（必填为空等）→ 整行跳过
      for (const e of errs) data[e.field] = null;
      errs = validateGuestData(data, defs);
      if (errs.length) return null;
    }
    // 整行全空（勾选字段对该成员均无值）→ 无入库价值
    if (Object.values(data).every((v) => v == null)) return null;
    return data;
  }

  /** 名单行 → 圈成员字段（创建页导入与详情页导入共用同一映射，避免两套口径） */
  private memberFromRecord(raw: unknown): {
    memberName: string;
    identity: string | null;
    memberTitle: string | null;
    relation: string | null;
    gender: string | null;
    phoneEnc: string | null;
    unit: string | null;
    wechat: string | null;
    qq: string | null;
    address: string | null;
    extra: Record<string, string>;
  } | null {
    const d = (raw ?? {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
    const guestName = str(d.guest_name);
    const husband = str(d.husband_name);
    const wife = str(d.wife_name);
    const memberName = guestName || [husband, wife].filter(Boolean).join(' ');
    if (!memberName) return null;

    // 无专属列的键（桌号 / 夫妻姓名 / 自定义占位符）统一进 extra；已映射到专属列的一律不入 extra
    const extra: Record<string, string> = {};
    for (const [k, v] of Object.entries(d)) {
      if (!MEMBER_EXTRA_KEY_RE.test(k)) continue;
      if (MEMBER_FIELD_BY_COLLECT_KEY[k]) continue;
      const val = str(v);
      if (!val) continue;
      if (Object.keys(extra).length >= MEMBER_EXTRA_KEY_MAX) break;
      extra[k] = val.slice(0, MEMBER_EXTRA_VALUE_MAX);
    }
    const phone = str(d.phone);
    return {
      memberName,
      identity: phone || memberName,
      memberTitle: str(d.guest_title) || null,
      // relationship（关系）落 relation 列；旧键 guest_relation 兼容
      relation: str(d.relationship) || str(d.guest_relation) || null,
      gender: str(d.gender) || null,
      phoneEnc: phone || null,
      unit: str(d.work_unit) || str(d.unit) || null,
      wechat: str(d.wechat) || null,
      qq: str(d.qq) || null,
      address: str(d.address) || null,
      extra,
    };
  }

  /**
   * 批量删除圈成员（2026-10-22「批量删除」按钮）。
   * - 发起人不可删除（409 CREATOR_LOCKED，与单条移除同口径）；
   * - deleteMany 必带 circleId，防跨圈误删；查不到的 id 容忍（与批量移除宾客一致）。
   */
  async removeMembers(scope: OwnerScope, circleId: string, memberIds: string[]) {
    await this.mustOwn(scope, circleId);
    const ids = [...new Set((memberIds ?? []).filter((v): v is string => typeof v === 'string' && !!v))];
    if (!ids.length) throw err422({ code: 'EMPTY_SELECTION', message: '请至少勾选 1 位成员' });
    if (ids.length > 200) throw err422({ code: 'TOO_MANY_SELECTION', message: '单次最多删除 200 位成员' });
    const creators = await this.prisma.circleMember.findMany({
      where: { id: { in: ids }, circleId, isCreator: true },
      select: { id: true, memberName: true },
    });
    if (creators.length) {
      throw err409('CREATOR_LOCKED', `不能删除社交圈发起人：${creators.map((c) => c.memberName).join('、')}`);
    }
    const { count } = await this.prisma.circleMember.deleteMany({
      where: { id: { in: ids }, circleId, isCreator: false },
    });
    await this.prisma.socialCircle.update({ where: { id: circleId }, data: { updatedAt: new Date() } });
    return { deleted: count };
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
      guestVisible?: boolean;
      /** 成员隐藏（2026-10-24）：勾选后在所有下游场景不可见且不参与选择；可再次取消 */
      hidden?: boolean;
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
    if (dto.guestVisible !== undefined) {
      if (typeof dto.guestVisible !== 'boolean') throw err422({ code: 'INVALID_PARAMS', message: 'guestVisible 必须为布尔' });
      data.guestVisible = dto.guestVisible;
    }
    if (dto.hidden !== undefined) {
      if (typeof dto.hidden !== 'boolean') throw err422({ code: 'INVALID_PARAMS', message: 'hidden 必须为布尔' });
      data.hidden = dto.hidden;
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

  // ─────────────────────────────────────────────────────────────
  // 社交圈共享（Feature A：共享给服务商 / Feature B：共享给他人）
  // ─────────────────────────────────────────────────────────────

  private static readonly SHARE_KINDS = ['PROVIDER', 'GUEST'] as const;

  /**
   * 圈主把圈内名单共享给服务商(PROVIDER)或宾客(GUEST)。
   * - PROVIDER：targetId=服务商 userId（须 SERVICE_PROVIDER 且已入驻 APPROVED），fieldKeys 控制可见字段（隐私），服务商视角只读不可编辑/克隆。
   * - GUEST：targetId=宾客 userId（须 USER），memberIds 控制对宾客可见的成员子集。
   * 同一圈对同一目标只保留一条（upsert）；重复共享覆盖 fieldKeys/memberIds 并清除 revokedAt（可恢复）。
   */
  async shareCircle(
    scope: OwnerScope,
    circleId: string,
    dto: { shareKind: string; targetId: string; fieldKeys?: string[]; memberIds?: string[] },
  ): Promise<CircleShareView> {
    await this.mustOwn(scope, circleId);
    const shareKind = dto.shareKind;
    if (!shareKind || !((SocialCircleService.SHARE_KINDS as readonly string[]).includes(shareKind))) {
      throw err422({ code: 'INVALID_SHARE_KIND', message: 'shareKind 必须是 PROVIDER 或 GUEST' });
    }
    const targetId = (dto.targetId ?? '').trim();
    if (!targetId) throw err422({ code: 'INVALID_TARGET', message: '请选择共享目标' });

    const circle = await this.prisma.socialCircle.findFirst({
      where: { id: circleId, deletedAt: null },
      include: { members: { orderBy: [{ isCreator: 'desc' }, { createdAt: 'asc' }] } },
    });
    if (!circle) throw err404();
    const isCreator = circle.ownerId === scope.userId;
    // 成员隐藏（2026-10-24）：hidden 成员不参与共享——fieldKeys  universe 与 GUEST 的
    // 成员勾选（含前端过期 memberIds）一律以滤除后的集合为准。
    const allMembers = circle.members;
    const members = allMembers.filter((m) => !m.hidden);
    if (!allMembers.length) {
      throw err422({ code: 'EMPTY_MEMBERS', message: '该社交圈暂无成员，无法共享' });
    }
    if (!members.length) {
      throw err422({ code: 'ALL_MEMBERS_HIDDEN', message: '该社交圈成员均已隐藏，暂无可共享成员（可在编辑页取消隐藏）' });
    }

    // 目标合法性 + 角色校验
    const target = await this.prisma.user.findUnique({ where: { id: targetId } });
    if (!target) throw err404();
    if (shareKind === 'PROVIDER') {
      if (target.role !== 'SERVICE_PROVIDER') throw err422({ code: 'TARGET_NOT_PROVIDER', message: '共享目标必须是服务商' });
      if (target.providerStatus !== 'APPROVED') throw err422({ code: 'PROVIDER_NOT_APPROVED', message: '该服务商尚未通过入驻审核' });
    } else {
      if (target.role !== 'USER') throw err422({ code: 'TARGET_NOT_USER', message: '宾客共享目标必须是普通用户' });
    }

    // fieldKeys 校验（PROVIDER 核心：隐私保护）：⊆ 本圈 usedCircleFieldKeys
    let fieldKeys: string[] = [];
    if (shareKind === 'PROVIDER') {
      const universe = this.usedCircleFieldKeys(members, isCreator);
      const picked = [...new Set((dto.fieldKeys ?? []).filter((k): k is string => typeof k === 'string' && k.length > 0))];
      if (!picked.length) throw err422({ code: 'EMPTY_FIELDS', message: '请至少勾选 1 个可共享字段' });
      const unknown = picked.filter((k) => !universe.has(k));
      if (unknown.length) throw err422({ code: 'INVALID_FIELDS', message: `字段不存在或未在圈内使用：${unknown.join('、')}` });
      fieldKeys = picked;
    }

    // memberIds 校验（GUEST 核心）：⊆ 本圈成员；缺省 = 全员
    let memberIds: string[] = [];
    if (shareKind === 'GUEST') {
      const allIds = members.map((m) => m.id);
      const sel = new Set((dto.memberIds ?? []).filter((v): v is string => typeof v === 'string' && v.length > 0));
      memberIds = sel.size ? allIds.filter((id) => sel.has(id)) : allIds;
      if (!memberIds.length) throw err422({ code: 'EMPTY_MEMBERS', message: '请至少选择 1 位可见成员' });
    }

    const existing = await this.prisma.circleShare.findUnique({
      where: { circleId_shareKind_targetId: { circleId, shareKind, targetId } },
    });
    const base = {
      shareKind,
      targetId,
      ownerId: scope.userId,
      ownerType: scope.ownerType ?? 'SELF',
      orgId: scope.orgId ?? null,
      clientId: scope.clientId ?? null,
      fieldKeys,
      memberIds,
      revokedAt: null,
    };
    let share: CircleShareRow;
    if (existing) {
      share = await this.prisma.circleShare.update({ where: { id: existing.id }, data: base });
    } else {
      share = await this.prisma.circleShare.create({
        data: { ...base, circleId, sharedAt: new Date() },
      });
    }
    return this.toShareView(share, target);
  }

  /** 圈主取消共享（逻辑删除，可恢复） */
  async revokeShare(scope: OwnerScope, circleId: string, shareId: string): Promise<{ id: string; revoked: boolean }> {
    await this.mustOwn(scope, circleId);
    const share = await this.prisma.circleShare.findFirst({ where: { id: shareId, circleId } });
    if (!share) throw err404();
    await this.prisma.circleShare.update({ where: { id: shareId }, data: { revokedAt: new Date() } });
    return { id: shareId, revoked: true };
  }

  /** 圈主视角：本圈 active 共享清单（含目标昵称/姓名） */
  async listShares(scope: OwnerScope, circleId: string): Promise<CircleShareView[]> {
    await this.mustOwn(scope, circleId);
    const shares = await this.prisma.circleShare.findMany({
      where: { circleId, revokedAt: null },
      orderBy: [{ shareKind: 'asc' }, { sharedAt: 'desc' }],
    });
    const targetIds = shares.map((s) => s.targetId);
    const targets = targetIds.length ? await this.prisma.user.findMany({ where: { id: { in: targetIds } } }) : [];
    const byId = new Map(targets.map((t) => [t.id, t]));
    return shares.map((s) => this.toShareView(s, byId.get(s.targetId) ?? null));
  }

  /**
   * 圈主全局视角：我发起的全部有效共享（跨圈，含圈子名称）。
   * 供「社交圈名单共享」详情页的共享列表使用——列表不限当前上下文圈子，
   * 展示当前用户（ADMIN+subject 时为被视察用户）作为 ownerId 的所有 active 共享；
   * 已软删的圈子其共享记录一并滤除（避免出现点不开的圈子名）。
   */
  async listMyShares(user: JwtUser): Promise<MyShareView[]> {
    const shares = await this.prisma.circleShare.findMany({
      where: { ownerId: user.id, revokedAt: null },
      orderBy: { sharedAt: 'desc' },
      include: { circle: { select: { name: true, deletedAt: true } } },
    });
    const targetIds = [...new Set(shares.map((s) => s.targetId))];
    const targets = targetIds.length ? await this.prisma.user.findMany({ where: { id: { in: targetIds } } }) : [];
    const byId = new Map(targets.map((t) => [t.id, t]));
    return shares
      .filter((s) => s.circle && !s.circle.deletedAt)
      .map((s) => ({
        id: s.id,
        circleId: s.circleId,
        circleName: s.circle?.name ?? '',
        shareKind: s.shareKind,
        targetId: s.targetId,
        targetName: byId.get(s.targetId)?.realName || byId.get(s.targetId)?.nickname || s.targetId,
        fieldKeys: s.fieldKeys,
        memberIds: s.memberIds,
        sharedAt: s.sharedAt,
      }));
  }

  /**
   * 接收方视角（只读）：返回共享给我的社交圈。
   * - PROVIDER：服务商视角，返回发起用户(realName)作为归属，成员按 fieldKeys 过滤，只读不可编辑/克隆。
   * - GUEST：宾客视角，返回共享给我的圈（圈主把成员 guestVisible 勾选）在「已加入」中可见，成员按 guestVisible 过滤。
   */
  async sharedWithMe(
    user: JwtUser,
    kind: 'PROVIDER' | 'GUEST',
  ): Promise<SharedCircleView[]> {
    if (kind === 'PROVIDER' && user.role !== 'SERVICE_PROVIDER') {
      throw err422({ code: 'FORBIDDEN_KIND', message: '仅服务商可查看代客共享名单' });
    }
    const shares = await this.prisma.circleShare.findMany({
      where: { targetId: user.id, shareKind: kind, revokedAt: null },
      orderBy: { sharedAt: 'desc' },
      include: { circle: { include: { members: { orderBy: [{ isCreator: 'desc' }, { createdAt: 'asc' }] } } } },
    });
    const ownerIds = [...new Set(shares.map((s) => s.ownerId))];
    const owners = ownerIds.length ? await this.prisma.user.findMany({ where: { id: { in: ownerIds } } }) : [];
    const ownerById = new Map(owners.map((o) => [o.id, o]));
    const out: SharedCircleView[] = [];
    for (const s of shares) {
      const circle = s.circle;
      if (!circle || circle.deletedAt) continue;
      const owner = ownerById.get(s.ownerId) ?? null;
      let members: MemberView[];
      if (kind === 'PROVIDER') {
        // 按 fieldKeys 过滤可见字段：脱敏 + 仅保留勾选字段；
        // 成员隐藏对接收方实时生效：hidden 一律滤除（共享后再隐藏，对方立即可见性同步消失）
        const keys = new Set(s.fieldKeys);
        members = circle.members
          .filter((m) => !m.hidden && (m.status === 'JOINED' || m.status === 'PENDING'))
          .map((m) => this.toMemberView(m, true))
          .map((m) => this.redactMemberByFields(m, keys));
      } else {
        // GUEST：仅下发 guestVisible=true 的成员；hidden 一律滤除
        members = circle.members
          .filter((cm) => !cm.hidden && (cm.guestVisible ?? false) && (cm.status === 'JOINED' || cm.status === 'PENDING'))
          .map((cm) => this.toMemberView(cm, true));
      }
      out.push({
        shareId: s.id,
        shareKind: s.shareKind,
        sharedAt: s.sharedAt,
        owner: owner ? { id: owner.id, realName: owner.realName, nickname: owner.nickname } : null,
        circle: {
          id: circle.id,
          name: circle.name,
          type: circle.type,
          description: circle.description,
          visibility: circle.visibility,
          collectFieldDefs: circle.collectFieldDefs,
        },
        members,
        readOnly: true,
      });
    }
    return out;
  }

  /** 按勾选字段脱敏成员视图（PROVIDER 共享隐私保护） */
  private redactMemberByFields(m: MemberView, keys: Set<string>): MemberView {
    const next: Record<string, unknown> = { ...m };
    // extra 自定义字段（丈夫姓名 / 桌号等）：视图键是聚合对象 'extra'，按勾选键过滤内部条目
    const extraSrc = (m.extra && typeof m.extra === 'object' ? m.extra : {}) as Record<string, unknown>;
    const extraPicked: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(extraSrc)) if (keys.has(k)) extraPicked[k] = v;
    next.extra = Object.keys(extraPicked).length ? extraPicked : null;
    // 仅保留 fieldKeys 内的字段，其余抹除；敏字段一律脱敏
    // （phone 的视图键是脱敏后的 phoneMasked，须经 SHARE_FIELD_VIEW_KEY 映射，否则勾了也看不到）
    const allowed = new Set([
      'id',
      'circleId',
      'status',
      'joinSource',
      'isCreator',
      ...(Object.keys(extraPicked).length ? ['extra'] : []),
      ...[...keys].map((k) => SocialCircleService.SHARE_FIELD_VIEW_KEY[k] ?? k),
    ]);
    for (const k of Object.keys(next)) {
      if (!allowed.has(k)) next[k] = null;
    }
    return next as unknown as MemberView;
  }

  private toShareView(s: CircleShareRow, target: { id: string; realName: string | null; nickname: string | null } | null): CircleShareView {
    return {
      id: s.id,
      circleId: s.circleId,
      shareKind: s.shareKind,
      targetId: s.targetId,
      targetName: target?.realName || target?.nickname || target?.id || '',
      fieldKeys: s.fieldKeys,
      memberIds: s.memberIds,
      sharedAt: s.sharedAt,
      revokedAt: s.revokedAt,
    };
  }

  /**
   * 检索用户（服务商 / 宾客）——模糊匹配：
   *  - 姓名 / 昵称：大小写不敏感包含（PG 的 contains 默认大小写敏感，须显式 mode:'insensitive'）；
   *  - 手机号：完整 11 位走精确（最快路径），否则按数字片段包含（≥3 位，避免 1~2 位噪声）；
   *  - ID：≥3 位的片段包含（覆盖 cuid 与 dev_provider_001 这类非 cuid 种子 ID）。
   */
  async searchUsers(_user: JwtUser, q: string, role: 'SERVICE_PROVIDER' | 'USER' | 'AGENT'): Promise<UserSearchView[]> {
    const term = (q ?? '').trim();
    if (!term) return [];
    const where: Record<string, unknown> = { role, isZombie: false, status: 'ACTIVE' };
    const isFullPhone = /^1\d{10}$/.test(term);
    if (isFullPhone) {
      where.phone = term;
    } else {
      const or: Record<string, unknown>[] = [
        { realName: { contains: term, mode: 'insensitive' } },
        { nickname: { contains: term, mode: 'insensitive' } },
      ];
      if (/^\d{3,}$/.test(term)) or.push({ phone: { contains: term } });
      if (term.length >= 3) or.push({ id: { contains: term, mode: 'insensitive' } });
      where.OR = or;
    }
    const users = await this.prisma.user.findMany({
      where,
      take: 20,
      select: { id: true, realName: true, nickname: true, phone: true, role: true, providerStatus: true },
    });
    return users.map((u) => ({
      id: u.id,
      realName: u.realName,
      nickname: u.nickname,
      phoneMasked: maskPhone(u.phone),
      role: u.role,
      providerStatus: u.providerStatus,
    }));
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
    isCreator: boolean; remark: string | null; guestVisible?: boolean | null; hidden?: boolean | null;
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
      guestVisible: m.guestVisible ?? false,
      hidden: m.hidden ?? false,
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
