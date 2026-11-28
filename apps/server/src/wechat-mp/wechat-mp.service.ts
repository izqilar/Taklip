import {
  Injectable,
  NotFoundException,
  BadRequestException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { FieldFormatService } from '../common/field-format.service';
import { personalizeSchema, applyElementBindings, type Project, type GuestData, type ElementBindings } from '@h5design/core';
import { validateInteractionInput, type InteractionType } from '../activity-interaction/interaction-validate';

/** 小程序会话载荷形状（与 MpSessionGuard 约定一致） */
interface MpSession {
  gid: string;
  oid: string;
  uid: string | null;
}

const MP_TOKEN_TTL = '7d';

/**
 * 宾客端小程序服务（规范 §5.3 `WechatMpModule`）。
 *
 * 链路：宾客扫码/点卡片 → `login(code, inviteCode)` 经 `code2Session` 换 openid/unionid，
 * 绑定 `ActivityGuest` 并下发会话令牌；随后 `entry/rsvp/subscribe` 与公开请柬页 `/i/` 均凭该令牌定位宾客。
 *
 * 身份匹配顺序（⑤）：unionid → 既有 User.unionid；openid → 回访时命中既有 ActivityGuest.wxOpenid；
 * 均未命中 → 预备用户（userId=null，采集信息仅写 provisionalProfile，不建 User 行）。
 */
@Injectable()
export class WechatMpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly fieldFormat: FieldFormatService,
  ) {}

  /**
   * 小程序登录凭证校验（jscode2session）。
   * 生产环境需配置 `WX_MP_APPID` + `WX_MP_SECRET` 走微信官方接口；
   * 未配置时进入开发态 mock，便于本地与 E2E 免凭证验证：
   *  - 普通 dev code（如 `dev_guest1`）→ 派生确定性 openid，unionid 留空；
   *  - `devu.<unionid>` 形式 → 同时派生 unionid，用于身份匹配路径验证。
   */
  async code2Session(code: string): Promise<{ openid: string; unionid: string | null }> {
    const appid = process.env.WX_MP_APPID;
    const secret = process.env.WX_MP_SECRET;
    if (appid && secret) {
      const url =
        `https://api.weixin.qq.com/sns/jscode2session?appid=${encodeURIComponent(appid)}` +
        `&secret=${encodeURIComponent(secret)}&js_code=${encodeURIComponent(code)}&grant_type=authorization_code`;
      const res = await fetch(url);
      const j = (await res.json()) as { errcode?: number; errmsg?: string; openid?: string; unionid?: string };
      if (j.errcode) {
        throw new BadRequestException({
          code: 'WX_CODE2SESSION_FAILED',
          message: `微信登录凭证校验失败：${j.errmsg ?? j.errcode}`,
        });
      }
      return { openid: j.openid ?? '', unionid: j.unionid ?? null };
    }
    // —— 开发态 mock ——
    const openid = 'oMP_' + createHash('sha1').update(code).digest('hex').slice(0, 20);
    const unionid = code.startsWith('devu.') ? code.slice(5) : null;
    return { openid, unionid };
  }

  /**
   * 小程序登录：绑定宾客 + 身份匹配 + 下发会话令牌。
   * 返回 `isSelf` 标记该宾客是否已命中平台账户（unionid/手机号）。
   */
  async login(code: string, inviteCode: string) {
    const code2 = (code ?? '').trim();
    const ic = (inviteCode ?? '').trim();
    if (!code2) throw new BadRequestException({ code: 'INVALID_PARAMS', message: '缺少登录凭证 code' });
    if (!ic) throw new BadRequestException({ code: 'INVALID_PARAMS', message: '缺少邀请码 inviteCode' });

    const guest = await this.prisma.activityGuest.findUnique({ where: { inviteCode: ic } });
    if (!guest) {
      throw new NotFoundException({ code: 'INVITE_CODE_INVALID', message: '邀请码无效或对应宾客不存在' });
    }

    const { openid, unionid } = await this.code2Session(code2);

    // —— 身份匹配：unionid 命中既有 User ——
    let userId = guest.userId;
    if (unionid) {
      const u = await this.prisma.user.findUnique({ where: { unionid } });
      if (u) userId = u.id;
    }

    await this.prisma.activityGuest.update({
      where: { id: guest.id },
      data: {
        wxOpenid: openid,
        ...(unionid ? { unionid } : {}),
        ...(userId ? { userId } : {}),
      },
    });

    const token = this.jwt.sign(
      { gid: guest.id, oid: openid, uid: userId ?? null, typ: 'mp' },
      { expiresIn: MP_TOKEN_TTL },
    );
    return {
      token,
      guestId: guest.id,
      activityId: guest.activityId,
      inviteCode: ic,
      isSelf: !!userId,
    };
  }

  /** 校验会话中的宾客与 (activityId, inviteCode) 一致，返回宾客 + 活动 */
  private async resolveGuestForSession(session: MpSession, activityId: string, inviteCode: string) {
    const guest = await this.prisma.activityGuest.findUnique({ where: { id: session.gid } });
    if (!guest || guest.activityId !== activityId || guest.inviteCode !== inviteCode) {
      throw new NotFoundException({ code: 'INVITE_CODE_INVALID', message: '邀请凭证不匹配' });
    }
    const activity = await this.prisma.invitationActivity.findUnique({ where: { id: activityId } });
    if (!activity) throw new NotFoundException({ code: 'NOT_FOUND', message: '活动不存在' });
    return { guest, activity };
  }

  /** 请柬入口信息：活动公开信息 + 宾客摘要 + 是否本人 */
  async entry(session: MpSession, activityId: string, inviteCode: string) {
    const { guest, activity } = await this.resolveGuestForSession(session, activityId, inviteCode);
    return {
      activity: this.toActivityPublic(activity),
      guest: {
        guestId: guest.id,
        guestName: guest.guestName,
        isSelf: !!guest.userId,
        rsvpSubmitted: guest.rsvpSubmitted,
        pushStatus: guest.pushStatus,
      },
      isSelf: !!guest.userId,
    };
  }

  /** 提交回执 / 采集信息：写 rsvpData + rsvpSubmitted + rsvpAt（§5.3） */
  async rsvp(
    session: MpSession,
    activityId: string,
    inviteCode: string,
    dto: { attend?: boolean; companions?: number; note?: string; phone?: string; ext?: Record<string, unknown> },
  ) {
    const { guest, activity } = await this.resolveGuestForSession(session, activityId, inviteCode);

    const attend = dto.attend === true;
    const companions = Number.isFinite(Number(dto.companions)) ? Math.max(0, Math.floor(Number(dto.companions))) : 0;
    const note = (dto.note ?? '').toString().slice(0, 500);

    // —— 手机号命中既有 User 升格（③ 的补充：rsvp 阶段采集手机号后回填）——
    let userId = guest.userId;
    const phone = (dto.phone ?? '').toString().trim();
    if (!userId && phone) {
      const u = await this.prisma.user.findUnique({ where: { phone } });
      if (u) userId = u.id;
    }

    const rsvpData: Record<string, unknown> = { attend, companions, note };
    if (dto.ext && typeof dto.ext === 'object') {
      for (const [k, v] of Object.entries(dto.ext)) rsvpData[k] = v;
    }

    const data: Record<string, unknown> = {
      rsvpSubmitted: true,
      rsvpAt: new Date(),
      rsvpData,
      joinedCircleAt: new Date(),
      ...(userId ? { userId } : {}),
    };

    // —— 命中 User 且活动挂社交圈 → 建/更新圈成员（joinSource=INVITE_LINK）——
    if (userId && activity.circleId) {
      await this.upsertCircleMember(activity.circleId, userId, guest.guestName);
    }

    const updated = await this.prisma.activityGuest.update({ where: { id: guest.id }, data });
    return {
      guestId: updated.id,
      rsvpSubmitted: updated.rsvpSubmitted,
      rsvpAt: updated.rsvpAt,
      rsvpData: updated.rsvpData,
      isSelf: !!updated.userId,
      joinedCircleAt: updated.joinedCircleAt,
    };
  }

  /** 记录订阅授权（§5.3）：subscribeAuth + subscribeTplId + subscribeGrantedAt */
  async subscribe(session: MpSession, activityId: string, inviteCode: string, dto: { templateId?: string }) {
    const { guest } = await this.resolveGuestForSession(session, activityId, inviteCode);
    await this.prisma.activityGuest.update({
      where: { id: guest.id },
      data: {
        subscribeAuth: true,
        subscribeTplId: (dto.templateId ?? '').toString().trim() || null,
        subscribeGrantedAt: new Date(),
      },
    });
    return { ok: true, subscribeAuth: true };
  }

  /**
   * 专属请柬页数据（公开入口 `/i/`）。返回活动公开信息 + 模板 schema（已按宾客数据个性化）
   * + 宾客变量映射，供小程序端渲染。
   */
  async invitation(session: MpSession, activityId: string, inviteCode: string) {
    const { guest, activity } = await this.resolveGuestForSession(session, activityId, inviteCode);

    let schema: Project | null = null;
    let variables: Record<string, unknown> = {};
    let variableMapping: Record<string, string> = {};
    let elementBindings: ElementBindings | undefined;

    // —— P5 占位符贯通：活动绑定了渲染项目（renderProjectId）→ 复用其 variableMapping + elementBindings ——
    // 与批量渲染管线（invitation.service.ts runJob）同源：effectiveBase = applyElementBindings(base, elementBindings)，
    // 再 personalizeSchema(effectiveBase, { data }, variableMapping)。活动级 templateId 作为回退（恒等映射）。
    let schemaSource: Project | null = null;
    if (activity.renderProjectId) {
      const rp = await this.prisma.batchRenderProject.findUnique({
        where: { id: activity.renderProjectId },
        select: { templateId: true, variableMapping: true, elementBindings: true },
      });
      if (rp) {
        variableMapping = (rp.variableMapping ?? {}) as Record<string, string>;
        elementBindings = (rp.elementBindings ?? {}) as unknown as ElementBindings;
        if (rp.templateId) {
          const tpl = await this.prisma.template.findUnique({ where: { id: rp.templateId }, select: { schema: true } });
          if (tpl?.schema) schemaSource = tpl.schema as unknown as Project;
        }
      }
    }
    if (!schemaSource && activity.templateId) {
      const tpl = await this.prisma.template.findUnique({ where: { id: activity.templateId }, select: { schema: true } });
      if (tpl?.schema) schemaSource = tpl.schema as unknown as Project;
    }

    variables = await this.buildGuestVariables(guest.id, activity);

    if (schemaSource) {
      const effectiveBase = elementBindings ? applyElementBindings(schemaSource, elementBindings) : schemaSource;
      try {
        const fmtCtx = await this.fieldFormat.context();
        schema = personalizeSchema(
          effectiveBase,
          { id: guest.id, data: variables as GuestData },
          variableMapping,
          { ctx: fmtCtx, locale: 'zh-CN' },
        );
      } catch {
        schema = schemaSource; // 个性化失败则回退基础 schema（变量映射仍随响应下发）
      }
    }

    return {
      activity: this.toActivityPublic(activity),
      template: { schema },
      guest: {
        guestId: guest.id,
        guestName: guest.guestName,
        isSelf: !!guest.userId,
        firstViewedAt: guest.firstViewedAt,
      },
      variables,
      viewed: !!guest.firstViewedAt,
    };
  }

  /** 首次查看：写 firstViewedAt（**幂等**：已有值不覆盖，§5.3） */
  async view(session: MpSession, activityId: string, inviteCode: string) {
    const { guest } = await this.resolveGuestForSession(session, activityId, inviteCode);
    if (!guest.firstViewedAt) {
      await this.prisma.activityGuest.update({
        where: { id: guest.id },
        data: { firstViewedAt: new Date() },
      });
    }
    const fresh = await this.prisma.activityGuest.findUnique({ where: { id: guest.id } });
    return { firstViewedAt: fresh?.firstViewedAt ?? null };
  }

  /**
   * P6 互动层 · 宾客提交互动（祝福 / 随礼 / 签到）。
   * 凭小程序会话定位 ActivityGuest，互动优先挂宾客；金额以分存整数。
   */
  async createInteraction(
    session: MpSession,
    activityId: string,
    inviteCode: string,
    dto: { type?: unknown; content?: unknown; amountCents?: unknown; isAnonymous?: unknown },
  ): Promise<{ id: string; type: string; content: string | null; amountCents: number | null; isAnonymous: boolean; createdAt: Date }> {
    const { guest } = await this.resolveGuestForSession(session, activityId, inviteCode);
    const input = validateInteractionInput(dto);
    const created = await this.prisma.activityInteraction.create({
      data: {
        activityId,
        guestId: guest.id,
        userId: guest.userId,
        type: input.type as InteractionType,
        content: input.content,
        amountCents: input.amountCents,
        isAnonymous: input.isAnonymous,
      },
    });
    return {
      id: created.id, type: created.type, content: created.content,
      amountCents: created.amountCents, isAnonymous: created.isAnonymous, createdAt: created.createdAt,
    };
  }

  /**
   * P6 互动层 · 宾客查看祝福墙 + 自己的互动记录。
   * 匿名他人的祝福在墙上显示「匿名」，本人自己的祝福始终显示真实姓名。
   */
  async listBlessings(session: MpSession, activityId: string, inviteCode: string) {
    const { guest } = await this.resolveGuestForSession(session, activityId, inviteCode);
    const blessings = await this.prisma.activityInteraction.findMany({
      where: { activityId, type: 'BLESSING' }, orderBy: { createdAt: 'desc' },
    });
    const guestIds = blessings.map((b) => b.guestId).filter(Boolean) as string[];
    const guests = guestIds.length
      ? await this.prisma.activityGuest.findMany({ where: { id: { in: guestIds } }, select: { id: true, guestName: true } })
      : [];
    const nameOf = new Map(guests.map((g) => [g.id, g.guestName]));

    const mine = await this.prisma.activityInteraction.findMany({
      where: { activityId, guestId: guest.id }, orderBy: { createdAt: 'desc' },
    });

    return {
      blessings: blessings.map((b) => ({
        id: b.id,
        content: b.content,
        isAnonymous: b.isAnonymous,
        guestName: b.isAnonymous && b.guestId !== guest.id ? '匿名' : (b.guestId ? (nameOf.get(b.guestId) ?? '宾客') : '宾客'),
        createdAt: b.createdAt,
      })),
      mine: mine.map((m) => ({ id: m.id, type: m.type, content: m.content, amountCents: m.amountCents, createdAt: m.createdAt })),
    };
  }

  /* ────────────────── 内部工具 ────────────────── */

  /** 组装宾客级个性化变量映射（嘉宾记录数据 + 预备档案 + 活动级新人常量 + 本人姓名） */
  private async buildGuestVariables(
    guestId: string,
    activity: { groomName: string | null; brideName: string | null; hostName: string | null; type: string },
  ): Promise<Record<string, unknown>> {
    const guest = await this.prisma.activityGuest.findUnique({ where: { id: guestId } });
    const data: Record<string, unknown> = {};
    if (guest?.recordId) {
      const rec = await this.prisma.guestRecord.findUnique({
        where: { id: guest.recordId },
        select: { data: true },
      });
      if (rec?.data && typeof rec.data === 'object') {
        Object.assign(data, rec.data as Record<string, unknown>);
      }
    }
    if (guest?.provisionalProfile && typeof guest.provisionalProfile === 'object') {
      Object.assign(data, guest.provisionalProfile as Record<string, unknown>);
    }
    data.guest_name = guest?.guestName ?? '';
    if (activity.groomName) data.groom_name = activity.groomName;
    if (activity.brideName) data.bride_name = activity.brideName;
    if (activity.hostName) data.host_name = activity.hostName;
    return data;
  }

  /** 命中 User 且活动挂社交圈时，建/更新圈成员（INVITE_LINK 来源，JOINED 状态） */
  private async upsertCircleMember(circleId: string, userId: string, memberName: string) {
    const existing = await this.prisma.circleMember.findFirst({ where: { circleId, userId } });
    if (existing) {
      await this.prisma.circleMember.update({
        where: { id: existing.id },
        data: { status: 'JOINED', joinSource: 'INVITE_LINK', joinedAt: new Date(), leftAt: null },
      });
    } else {
      await this.prisma.circleMember.create({
        data: {
          circleId,
          userId,
          memberName: memberName || '宾客',
          joinSource: 'INVITE_LINK',
          status: 'JOINED',
          joinedAt: new Date(),
        },
      });
    }
  }

  private toActivityPublic(a: {
    id: string; title: string; type: string; groomName: string | null; brideName: string | null;
    activityDate: Date; ceremonyAt: Date | null; banquetAt: Date | null; venueName: string | null;
    venueAddress: string | null; hostName: string | null; status: string;
  }) {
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
      hostName: a.hostName,
      status: a.status,
    };
  }
}
