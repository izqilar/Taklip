import {
  Injectable,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { JwtUser } from '../common/types/jwt-user';
import type { Prisma } from '../../prisma/prisma-client';
import { CreateMessageDto, AuditMessageDto } from './dto/message.dto';

const messageInclude = {
  author: { select: { id: true, nickname: true, phone: true, role: true } },
} as const;

/**
 * 消息通道：两条互斥的收件箱通道。
 *  - announcement：通知公告（权威公告 ANNOUNCEMENT）
 *  - business    ：业务消息（非权威公告：一般消息 / 诉求 / 系统通知）
 */
export type MessageChannel = 'announcement' | 'business';

@Injectable()
export class MessageService {
  constructor(private readonly prisma: PrismaService) {}

  async create(user: JwtUser, dto: CreateMessageDto) {
    // 角色发布约束
    if (user.role === 'SERVICE_PROVIDER' && dto.type !== 'NOTICE') {
      throw new BadRequestException('服务商仅可发送一般消息');
    }
    if (user.role === 'AGENT' && !['ANNOUNCEMENT', 'NOTICE'].includes(dto.type)) {
      throw new BadRequestException('代理商仅可发送一般消息或权威公告');
    }
    if (user.role === 'USER') {
      throw new ForbiddenException('Web 端用户中心发布消息，管理后台不接受用户直发');
    }

    let regionPath: string | null = null;
    if (dto.scope === 'REGION') {
      if (user.role === 'AGENT') {
        regionPath = user.regionPath ?? null; // 代理商强制自身辖区
      } else if (user.role === 'ADMIN') {
        regionPath = dto.regionPath ?? null;
      } else {
        throw new BadRequestException('无权发布区域消息');
      }
    }

    if (dto.scope === 'OWN' && !dto.targetRole) {
      throw new BadRequestException('指定接收对象需选择目标角色');
    }

    // 代理商发的权威公告 → 进入待审；其余直发
    const isPending = user.role === 'AGENT' && dto.type === 'ANNOUNCEMENT';

    return this.prisma.message.create({
      data: {
        type: dto.type as Prisma.MessageCreateInput['type'],
        scope: dto.scope as Prisma.MessageCreateInput['scope'],
        title: dto.title,
        content: dto.content,
        authorId: user.id,
        authorRole: user.role,
        regionPath,
        targetRole: dto.scope === 'OWN' ? (dto.targetRole as Prisma.MessageCreateInput['targetRole']) : null,
        status: isPending ? 'PENDING' : 'PUBLISHED',
      },
      include: messageInclude,
    });
  }

  /**
   * 收件箱：返回对当前用户可见的已发布消息。
   *
   * channel 用于切分两条**互斥**的消息通道（不传 = 全量，仅供总台「消息中心」综合视图使用）：
   *  - 'announcement'：通知公告 —— 仅 ANNOUNCEMENT（权威公告）
   *  - 'business'    ：业务消息 —— 非 ANNOUNCEMENT（一般消息 / 诉求 / 系统通知）
   * 二者互斥且并集 = 可见全量，与侧栏角标 noticeUnread / messagePending 口径严格一致。
   */
  async inbox(user: JwtUser, channel?: MessageChannel) {
    const where: Prisma.MessageWhereInput = { status: 'PUBLISHED' };
    if (channel === 'announcement') {
      where.type = 'ANNOUNCEMENT';
    } else if (channel === 'business') {
      // 业务消息通道 =「已发布的业务消息收件箱」+「辖区待审 REGION 业务消息」。
      // 后者与侧栏角标 agentMessages 同口径（见 console-dashboard），保证气泡数 = 列表数；
      // 且该代理商可在业务消息页直接看到等待自己初审的辖区业务消息。
      // 注：ANNOUNCEMENT 一律排除——待审权威公告归「通知公告 / 发布记录」，不占业务消息气泡。
      const rp = user.regionPath && user.regionPath.length ? user.regionPath : '∅';
      where.OR = [
        { status: 'PUBLISHED', type: { not: 'ANNOUNCEMENT' } },
        { status: 'PENDING', scope: 'REGION', type: { not: 'ANNOUNCEMENT' }, regionPath: { startsWith: rp } },
      ];
    }
    const raw = await this.prisma.message.findMany({
      where,
      include: messageInclude,
      orderBy: { createdAt: 'desc' },
    });
    // 防御性去重（按主键 id）：杜绝任何关系 JOIN 笛卡尔积或重复推送导致的同记录多行，
    // 确保每条消息在收件箱仅出现一次（与「每条已发布记录仅显示一次」约束一致）。
    const seen = new Set<string>();
    const all = raw.filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
    if (user.role === 'ADMIN') return all.filter((m) => m.scope !== 'USER'); // 总台不显示定向个人通知
    return all.filter((m) => this.visibleTo(user, m));
  }

  /**
   * 系统通知（平台自动发送，无真实作者）。直接以 PUBLISHED 入库跳过审批流，
   * 经 scope=USER + recipientId 定向投递给指定用户，出现在其收件箱（未读）。
   * content 建议传结构化 JSON（如 {kind:'tier_change',role,old,new}），便于前端按语言渲染。
   */
  async sendSystemNotice(
    recipientId: string,
    payload: { title: string; content: string; bizType?: string; bizId?: string },
  ): Promise<void> {
    await this.prisma.message.create({
      data: {
        type: 'NOTICE',
        scope: 'USER',
        title: payload.title,
        content: payload.content,
        authorId: null,
        authorRole: 'ADMIN',
        recipientId,
        status: 'PUBLISHED',
        bizType: payload.bizType ?? 'SYSTEM',
        bizId: payload.bizId ?? recipientId,
      },
    });
  }

  /** 管理总台：待审权威公告队列 */
  async pending(user: JwtUser) {
    if (user.role !== 'ADMIN') throw new ForbiddenException('仅管理总台可审核');
    return this.prisma.message.findMany({
      where: { status: 'PENDING' },
      include: messageInclude,
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * 我的发布记录（发布管理页签数据源）。
   *
   * 此前发布管理页签错误地复用「待审队列 pending()」（仅返回 PENDING 状态，且前端还把
   * PENDING 过滤掉），导致 AGENT 直发的业务消息（PUBLISHED）与自己的待审公告都看不到，
   * 出现「发布后记录列表无新增」。此处严格按作者本人查全状态（含待审公告 / 已发布），
   * 由前端按状态展示。
   */
  async mine(user: JwtUser) {
    return this.prisma.message.findMany({
      where: { authorId: user.id },
      include: messageInclude,
      orderBy: { createdAt: 'desc' },
    });
  }

  async approve(user: JwtUser, id: string) {
    if (user.role !== 'ADMIN') throw new ForbiddenException('仅管理总台可审核');
    const msg = await this.prisma.message.findUnique({ where: { id } });
    if (!msg || msg.status !== 'PENDING') throw new ConflictException('该消息不在待审状态，无法重复审核（STATE_CONFLICT）');
    return this.prisma.message.update({
      where: { id },
      data: { status: 'PUBLISHED', approvedBy: user.id, approvedAt: new Date() },
      include: messageInclude,
    });
  }

  async reject(user: JwtUser, id: string, dto: AuditMessageDto) {
    if (user.role !== 'ADMIN') throw new ForbiddenException('仅管理总台可审核');
    const msg = await this.prisma.message.findUnique({ where: { id } });
    if (!msg || msg.status !== 'PENDING') throw new ConflictException('该消息不在待审状态，无法重复审核（STATE_CONFLICT）');
    return this.prisma.message.update({
      where: { id },
      data: { status: 'REJECTED', rejectNote: dto.note ?? null },
      include: messageInclude,
    });
  }

  private visibleTo(
    user: JwtUser,
    m: { scope: string; regionPath: string | null; targetRole: string | null; recipientId: string | null },
  ): boolean {
    if (m.scope === 'GLOBAL') return true;
    if (m.scope === 'REGION') {
      // 双向辖区可见：上级发布到更宽泛区域的消息可被下级看到（user.regionPath 是 m.regionPath 前缀），
      // 下级提交到本辖区的待审消息也可被上级看到（m.regionPath 是 user.regionPath 前缀）。
      // 与侧栏角标 agentMessages（msg.regionPath startsWith user.regionPath）保持同一辖区口径，
      // 避免出现「气泡计数了、列表却因反向过滤而看不见」的不一致。
      return (
        !!user.regionPath &&
        !!m.regionPath &&
        (user.regionPath.startsWith(m.regionPath) || m.regionPath.startsWith(user.regionPath))
      );
    }
    if (m.scope === 'OWN') {
      return m.targetRole === user.role;
    }
    if (m.scope === 'USER') {
      return m.recipientId === user.id;
    }
    return false;
  }
}
