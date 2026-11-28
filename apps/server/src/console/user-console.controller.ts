import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Delete,
  Query,
  Req,
  UseGuards,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { PrismaService } from '../prisma/prisma.service';
import type { JwtUser } from '../common/types/jwt-user';
import { QualificationPipelineService } from '../qualification/qualification-pipeline.service';
import type { StageCheckInput } from '../qualification/qualification-pipeline.service';
import { QualificationSettleService } from '../qualification/qualification-settle.service';
import { QualificationTimeoutService } from '../qualification/qualification-timeout.service';
import { qualificationConfig as qualificationCfg } from '../qualification/qualification.config';
import { QualificationDowngradeService } from '../qualification/qualification-downgrade.service';
import { TeamJoinPipelineService } from '../qualification/team-join-pipeline.service';
import { joinAppCode } from '../qualification/join-app-code';
import { composeResultNotice, legacyDecision, statusMeta } from '@h5design/qualification';
import type { ActorRole, TransitionAction, TransitionRecord, DowngradeReason } from '@h5design/qualification';
import { AuditService } from '../audit/audit.service';
import { isValidIdCard } from '../auth/auth.service';
import { resolveSuperiorInfo } from '../common/identity/superior-org';

type ReqUser = Express.Request & { user: JwtUser };

/**
 * 「业务申请表单 / 主体资质材料」→「账户详情 / 身份认证资料」输入契约。
 *
 * 单一数据源铁律：这两个板块是**同一份 User 表资料的两个视图**，字段名与 User 模型一一对应；
 * 前端只提交本对象，服务端在同事务内写入 User 表，QualificationApplication 的材料列
 * 仅作为「提交时刻的审计快照」由服务端派生，**禁止前端再传一份副本、禁止另建资料表**。
 */
interface IdentityMaterialInput {
  realName?: string;
  gender?: string;
  nation?: string;
  idCard?: string;
  idCardAddress?: string;
  idCardExpire?: string;
  idCardLongTerm?: boolean;
  idCardFront?: string;
  idCardBack?: string;
}

/** 由「身份认证资料」派生的申请单材料快照（供审核链 / 唯一性预检使用，不暴露给用户编辑） */
interface MaterialSnapshot {
  applicantName: string;
  phone: string;
  certType: string;
  certNo: string;
  certExpire: string;
  certLongTerm: boolean;
  issuer: string;
  idCardFront: string;
  idCardBack: string;
  gender: string;
  nation: string;
  idCardAddress: string;
}

/** 用户视角监督镜像的默认演示用户（种子数据 phone）。无 userId 时回落到此用户。 */
const DEMO_USER_PHONE = '13900001001';

/**
 * 手机号脱敏（审查 L5）：保留前 3 位与后 4 位，中间以 * 填充，
 * 用于业务反馈/工单中向他方展示他人手机号时降低信息暴露。
 */
function maskPhone(phone: string): string {
  const v = (phone ?? '').trim();
  if (!v) return '';
  if (/^1\d{10}$/.test(v)) return v.slice(0, 3) + '*'.repeat(7) + v.slice(-4);
  // 非标准格式（国际号 / 带分隔符 / 位数异常）：保守脱敏，绝不明文下发
  // （与 social-circle.service.ts maskPhone 同口径）
  if (v.length <= 6) return '*'.repeat(v.length);
  return v.slice(0, 3) + '*'.repeat(v.length - 6) + v.slice(-3);
}

/**
 * 入驻材料是否强制齐全 —— **已迁移到配置常量**，不再硬编码。
 * 取值见 `apps/server/src/qualification/qualification.config.ts` 的 `materialsRequired`
 * （支持环境变量 `QUALIFICATION_MATERIALS_REQUIRED` 覆盖，默认 true）。
 * 无论开关如何，只要请求带了任一材料字段，就按「填了必须填全」校验。
 */

/**
 * 用户视角业务编号生成器 —— 与 UI_Design/index.html 原型样例编号格式严格对齐。
 *  订单 QD…0316（存 QD202608270316，展示取尾 4 位）
 *  服务商 SP001 / 优惠券 CP-2001 / 钱包流水 W-1001
 *  业务消息 M-1001 / 通知公告 N-901 / 我的反馈 FB-2713（递减）
 */
const CODE = {
  orderNo: (d: Date, seq: number) =>
    `QD${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}${String(seq).padStart(4, '0')}`,
  provider: (seq: number) => 'SP' + String(seq).padStart(3, '0'),
  coupon: (i: number) => 'CP-' + (2001 + i),
  wallet: (i: number) => 'W-' + (1001 + i),
  message: (i: number) => 'M-' + (1001 + i),
  notice: (i: number) => 'N-' + (901 + i),
  feedback: (seq: number) => 'FB-' + seq,
};

/** 原型 u-messages 筛选 chip 的状态取值集合（待处理 / 已处理） */
const MSG_TODO_STATUS = ['未读', '待支付', '待确认收货', '待评价', '待回复', '处理中'];
const MSG_DONE_STATUS = ['已读', '已完成', '已到账', '已退款', '已取消'];

/** 订单履约态（用户视角「我的订单」状态列） */
const SERVICE_STATUS: Record<string, { text: string }> = {
  pending_service: { text: '待服务' },
  in_service: { text: '履约中' },
  completed: { text: '已完成' },
  refunded: { text: '已退款' },
};

const USER_SELECT = {
  id: true,
  phone: true,
  nickname: true,
  avatar: true,
  realName: true,
  role: true,
  providerStatus: true,
  status: true,
  regionPath: true,
  createdAt: true,
} as const;

/**
 * 用户视角（USER · 运营端监督镜像）作用域端点。
 * ADMIN / AGENT = 监督镜像（可指定 userId 看他人，AGENT 受辖区 regionPath 约束）；
 * USER = 自助视角（userId 一律忽略，恒取本人，见 resolveUserId / resolveTarget）。
 * 注意：平台当前无 Coupon / 用户钱包(UserWallet) 模型，故
 *  - coupons 恒为 0（字段保留以便后续接入，不伪造数据）
 *  - wallet 对普通 USER 返回 isProvider:false 且余额全 0（诚实空态）
 */
@Controller('api/user')
@UseGuards(AuthGuard('jwt'))
export class UserConsoleController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly qualificationPipeline: QualificationPipelineService,
    private readonly qualificationSettle: QualificationSettleService,
    private readonly qualificationTimeout: QualificationTimeoutService,
    private readonly downgrade: QualificationDowngradeService,
    private readonly teamJoinPipeline: TeamJoinPipelineService,
    private readonly audit: AuditService,
  ) {}

  /** 把监督目标落在当前操作者可见范围内（AGENT 限辖区） */
  private async resolveTarget(id: string, user: JwtUser) {
    const target = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        role: true,
        regionPath: true,
        // 工作台资料卡所需字段（原型 .ucard）
        nickname: true,
        realName: true,
        phone: true,
        vipLevel: true,
        createdAt: true,
        region: { select: { name: true } },
        // 账户详情「身份认证资料 / 账号安全」所需字段
        email: true,
        avatar: true,
        status: true,
        idCard: true,
        idCardFront: true,
        idCardBack: true,
        // 「完善个人资料」页回显：缺了 gender / contactAddress 会在刷新后把已保存
        // 的通讯地址与性别显示为空，再次保存还会以空串覆盖 DB（静默数据丢失）。
        gender: true,
        contactAddress: true,
        regionId: true,
        bio: true,
        // 账户详情「身份认证资料」六字段回显：缺了会在刷新后被空串覆盖（静默数据丢失）
        nation: true,
        idCardBirthDate: true,
        idCardAddress: true,
        // 「主体资质材料」与「身份认证资料」共用同表字段：缺了会导致表单回显为空、保存时空串覆盖 DB
        idCardExpire: true,
        idCardLongTerm: true,
        realNameStatus: true,
        realNameVerifiedAt: true,
        lastLoginAt: true,
        // —— 贡献等级（代理商/服务商经营分级，供 web 账户详情展示本人牌级）——
        agentTier: true,
        providerTier: true,
        tierScore: true,
        tierUpdatedAt: true,
      },
    });
    if (!target) throw new NotFoundException('目标用户不存在');
    // 普通 USER 登录运营端是「自助视角」：只看自己，不能指定他人
    if (user.role === 'USER' && target.id !== user.id) {
      throw new ForbiddenException('普通用户只能查看自己的数据');
    }
    if (user.role === 'AGENT') {
      if (!user.regionPath || !(target.regionPath ?? '').startsWith(user.regionPath)) {
        throw new ForbiddenException('该用户不在你的辖区内');
      }
    }
    return target;
  }

  /**
   * 解析监督目标 id：
   *  - USER / SERVICE_PROVIDER / AGENT 登录运营端为「自助视角」，未显式指定 userId 时恒取本人
   *    （修复：升级后的 SP/AGENT 打开「我的资格申请」须看到本人全部申请，含升级前以 USER 提交的）
   *  - ADMIN 为监督视角，未指定 userId 时回落种子演示用户（监督镜像）
   *  - 任一角色显式传入 userId 时按监督视角校验辖区/权限后返回
   */
  private async resolveUserId(userId: string | undefined, user: JwtUser): Promise<string> {
    // 普通 USER 登录运营端是「自助视角」：忽略 userId，一律取自己
    if (user.role === 'USER') return user.id;
    // 显式 userId：监督视角，校验辖区/权限后返回
    if (userId) {
      await this.resolveTarget(userId, user);
      return userId;
    }
    // 未指定 userId：SP/AGENT 回落本人；ADMIN 回落演示用户（监督镜像）
    if (user.role === 'ADMIN') {
      const demo = await this.prisma.user.findFirst({
        where: { phone: DEMO_USER_PHONE },
        select: { id: true },
      });
      if (!demo) throw new NotFoundException('未指定 userId 且默认演示用户不存在');
      return demo.id;
    }
    return user.id;
  }

  /** 用户可见消息判定（复用 MessageService.inbox 的可见性规则） */
  /**
   * 把 JWT 用户转成管线操作人（含展示名快照，防止人员改名后流转记录失真）。
   */
  private toActor(user: JwtUser): { id: string; role: 'USER' | 'AGENT' | 'ADMIN'; name: string | null } {
    const role = (['ADMIN', 'AGENT'] as string[]).includes(String(user.role))
      ? (String(user.role) as 'ADMIN' | 'AGENT')
      : 'USER';
    return {
      id: user.id,
      role,
      name: user.realName || user.nickname || (user.phone ? maskPhone(user.phone) : null),
    };
  }

  private visibleToUser(
    regionPath: string | null,
    m: { scope: string; regionPath: string | null; targetRole: string | null; recipientId?: string | null },
    userId?: string,
  ): boolean {
    if (m.scope === 'GLOBAL') return true;
    if (m.scope === 'REGION') {
      return !!regionPath && !!m.regionPath && regionPath.startsWith(m.regionPath);
    }
    if (m.scope === 'OWN') return m.targetRole === 'USER';
    // 指定接收人（加入团队申请的接收 / 拒绝回执）
    if (m.scope === 'USER') return !!m.recipientId && !!userId && m.recipientId === userId;
    return false;
  }

  /** 对象视角检索：按 ID / 用户名(昵称) / 姓名 / 手机号模糊检索用户；可指定 role 限定视图对象类型（AGENT 仅辖区） */
  @Get('resolve')
  @Roles('ADMIN', 'AGENT')
  @UseGuards(RolesGuard)
  async resolve(
    @Req() req: ReqUser,
    @Query('phone') phone?: string,
    @Query('keyword') keyword?: string,
    @Query('role') role?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const rp = user_role_regionPrefix(req.user);
    // 回收站（isZombie）账号不参与视察检索：其详情接口本就返回 404，
    // 让检索结果与「可打开」集合一致，避免超管选中后落到空态。
    const where: any = { isZombie: false };
    if (rp) where.regionPath = { startsWith: rp };
    // 视察窗口按当前视角限定对象类型：服务商视角只出服务商、用户视角只出用户……
    if (role) where.role = role;
    if (phone) {
      where.phone = { contains: phone };
    } else if (keyword) {
      where.OR = [
        { id: { contains: keyword } },
        { nickname: { contains: keyword } },
        { realName: { contains: keyword } },
        { phone: { contains: keyword } },
      ];
    }
    const p = page ? Number(page) : 1;
    const ps = Math.min(pageSize ? Number(pageSize) : 20, 100);
    const [items, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        skip: (p - 1) * ps,
        take: ps,
        orderBy: { createdAt: 'desc' },
        select: USER_SELECT,
      }),
      this.prisma.user.count({ where }),
    ]);
    return { items, total, page: p, pageSize: ps };
  }

  /** 用户工作台概览（监督镜像） */
  @Get('dashboard')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async dashboard(@Req() req: ReqUser, @Query('userId') userId?: string) {
    const id = await this.resolveUserId(userId, req.user);
    const target = await this.resolveTarget(id, req.user);
    const [
      orderTotal,
      dealOrders,
      refundedOrders,
      payAgg,
      refundAgg,
      provRows,
      feedbackCount,
      wallet,
      msgRows,
    ] = await this.prisma.$transaction([
      this.prisma.templateOrder.count({ where: { buyerId: id } }),
      this.prisma.templateOrder.count({ where: { buyerId: id, status: 'paid' } }),
      this.prisma.templateOrder.count({ where: { buyerId: id, status: 'refunded' } }),
      // 全量支付金额（退款率金额口径分母）
      this.prisma.templateOrder.aggregate({ where: { buyerId: id }, _sum: { amount: true } }),
      // 退款金额（退款率分子）
      this.prisma.templateOrder.aggregate({
        where: { buyerId: id, status: 'refunded' },
        _sum: { amount: true },
      }),
      this.prisma.templateOrder.findMany({
        where: { buyerId: id },
        distinct: ['templateId'],
        select: { templateId: true },
      }),
      this.prisma.ticket.count({ where: { reporterId: id } }),
      this.prisma.providerWallet.findUnique({ where: { providerId: id } }),
      this.prisma.message.findMany({
        where: { status: 'PUBLISHED' },
        select: { type: true, scope: true, regionPath: true, targetRole: true },
      }),
    ]);
    const providers = provRows.length;
    // KPI「业务消息」同列表口径：排除权威公告（归通知公告页）
    const messages = msgRows.filter(
      (m) => m.type !== 'ANNOUNCEMENT' && this.visibleToUser(target.regionPath, m, id),
    ).length;
    const totalPayCents = payAgg._sum.amount ?? 0;
    const refundCents = refundAgg._sum.amount ?? 0;
    // 工作台 KPI：积分 / 钱包余额 / 待评价订单（已支付且未评价）
    const me = await this.prisma.user.findUnique({
      where: { id },
      select: { points: true, userBalance: true, lastLoginAt: true, followingProviderCount: true },
    });
    const paidOrders = await this.prisma.templateOrder.findMany({
      where: { buyerId: id, status: 'paid' },
      select: { id: true },
    });
    // KPI 副标题：本月充值 / 待服务 / 履约中（原型 .kpi .d）
    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);
    const [monthRecharge, pendingServiceOrders, inServiceOrders, myCoupons, activeOrders] =
      await this.prisma.$transaction([
      this.prisma.walletLog.aggregate({
        where: { userId: id, type: 'RECHARGE', status: 'SUCCESS', createdAt: { gte: monthStart } },
        _sum: { amount: true },
      }),
      this.prisma.templateOrder.count({ where: { buyerId: id, serviceStatus: 'pending_service' } }),
      this.prisma.templateOrder.count({ where: { buyerId: id, serviceStatus: 'in_service' } }),
      this.prisma.userCoupon.count({ where: { userId: id } }),
      // 进行中订单：近 30 天已支付订单（与运营端 /auth/me 的 activeOrders 口径一致）
      this.prisma.templateOrder.count({
        where: { buyerId: id, status: 'paid', createdAt: { gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } },
      }),
    ]);
    const reviewedOrderIds = new Set(
      (
        await this.prisma.review.findMany({
          where: { userId: id, orderId: { in: paidOrders.map((o) => o.id) } },
          select: { orderId: true },
        })
      ).map((r) => r.orderId),
    );
    const pendingReviewOrders = paidOrders.filter((o) => !reviewedOrderIds.has(o.id)).length;
    // 🔴 账户详情「归属与作用域」派生字段（2026-11-26）：完整区域路径 + 按 region 匹配的主管部门。
    //   非关键路径，解析失败降级为空，不影响工作台/档案主体。
    let superior: Awaited<ReturnType<typeof resolveSuperiorInfo>> = {
      regionNamePath: null,
      superiorOrg: null,
    };
    try {
      superior = await resolveSuperiorInfo(
        this.prisma,
        { role: target.role, regionPath: target.regionPath },
        (rp) => this.qualificationPipeline.resolveAgentId(rp),
      );
    } catch {
      // 降级：前端显示「—」/「管理总台」
    }
    return {
      userId: id,
      ...superior,
      // 资料卡：原型 ucard 展示姓名 / 手机 / 城市 / 注册时间 / 会员等级
      profile: {
        id: target.id,
        // 平台角色：web 端「资格申请」的申请人角色标签 / 运营端视察身份卡同源取此字段。
        // 历史缺陷：本接口此前不返回 role，运营端服务商视角回落成「普通用户」，
        // 与 web 端（取登录态 role）显示不一致。
        role: target.role ?? 'USER',
        nickname: target.nickname ?? null,
        realName: target.realName ?? null,
        phone: target.phone ?? null,
        email: target.email ?? null,
        avatar: target.avatar ?? null,
        status: target.status ?? 'ACTIVE',
        vipLevel: target.vipLevel ?? 0,
        regionPath: target.regionPath ?? null,
        regionId: target.regionId ?? null,
        regionName: target.region?.name ?? null,
        // 「完善个人资料」页回显（与保存字段一一对应，避免刷新后再保存被空串覆盖）
        bio: target.bio ?? null,
        gender: target.gender ?? null,
        contactAddress: target.contactAddress ?? null,
        createdAt: target.createdAt,
        // —— 身份认证资料（账户详情新增区块）——
        idCard: target.idCard ?? null,
        idCardFront: target.idCardFront ?? null,
        idCardBack: target.idCardBack ?? null,
        nation: target.nation ?? null,
        idCardBirthDate: target.idCardBirthDate ?? null,
        idCardAddress: target.idCardAddress ?? null,
        idCardExpire: target.idCardExpire ?? null,
        idCardLongTerm: target.idCardLongTerm ?? false,
        realNameStatus: target.realNameStatus ?? 'UNVERIFIED',
        realNameVerifiedAt: target.realNameVerifiedAt ?? null,
        // —— 贡献等级（代理商/服务商经营分级）——
        agentTier: target.agentTier ?? 0,
        providerTier: target.providerTier ?? 0,
        tierScore: target.tierScore ?? 0,
        tierUpdatedAt: target.tierUpdatedAt ?? null,
      },
      orders: orderTotal,
      dealOrders,
      refundedOrders,
      dealRate: orderTotal ? Math.round((dealOrders / orderTotal) * 1000) / 10 : 0,
      returnRate: orderTotal ? Math.round((refundedOrders / orderTotal) * 1000) / 10 : 0,
      refundRate: totalPayCents ? Math.round((refundCents / totalPayCents) * 1000) / 10 : 0,
      providers,
      coupons: myCoupons,
      // 累计消费 = 已支付 − 已退款（净额，与成交口径一致）
      totalSpentCents: Math.max(0, totalPayCents - refundCents),
      hasWallet: !!wallet,
      balanceCents: wallet?.balance ?? me?.userBalance ?? 0,
      totalIncomeCents: wallet?.totalIncome ?? 0,
      withdrawnCents: wallet?.withdrawn ?? 0,
      points: me?.points ?? 0,
      // 账户详情对齐运营端：最后登录 / 关注服务商数
      lastLoginAt: me?.lastLoginAt ?? null,
      followingProviderCount: me?.followingProviderCount ?? 0,
      // 进行中订单（近 30 天已支付）与其中待评价的数
      activeOrders,
      pendingReviewOrders,
      reviewCount: reviewedOrderIds.size,
      feedback: feedbackCount,
      messages,
      // —— KPI 副标题所需（原型：+ ¥500 本月充值 / 可兑换 8 张券 / 待服务 1 · 待评价 1 / 共 12 笔）——
      monthRechargeCents: monthRecharge._sum.amount ?? 0,
      pendingServiceOrders,
      inServiceOrders,
      // 积分兑券：每 400 积分可兑 1 张券（原型 3260 分 → 8 张）
      exchangeableCoupons: Math.floor((me?.points ?? 0) / 400),
    };
  }

  /** 我的订单（买家视角）：附带评价状态，供「评价 / 追评」判定 */
  @Get('orders')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async orders(
    @Req() req: ReqUser,
    @Query('userId') userId?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('status') status?: string,
    @Query('serviceStatus') serviceStatus?: string,
  ) {
    const id = await this.resolveUserId(userId, req.user);
    await this.resolveTarget(id, req.user);
    const where: any = { buyerId: id };
    if (status) where.status = status;
    // 用户视角按履约态筛选（待服务 / 履约中 / 已完成 / 已退款）
    if (serviceStatus) where.serviceStatus = serviceStatus;
    const p = page ? Number(page) : 1;
    const ps = Math.min(pageSize ? Number(pageSize) : 10, 100);
    const [rows, total, reviews] = await this.prisma.$transaction([
      this.prisma.templateOrder.findMany({
        where,
        skip: (p - 1) * ps,
        take: ps,
        orderBy: { createdAt: 'desc' },
        include: {
          buyer: { select: { id: true, nickname: true, phone: true } },
          template: {
            select: {
              id: true,
              name: true,
              category: true,
              cover: true,
              author: { select: { id: true, nickname: true, realName: true } },
            },
          },
        },
      }),
      this.prisma.templateOrder.count({ where }),
      this.prisma.review.findMany({ where: { userId: id } }),
    ]);
    const rvByOrder = new Map(reviews.filter((r) => !!r.orderId).map((r) => [r.orderId as string, r]));
    const items = rows.map((o) => {
      const rv = rvByOrder.get(o.id);
      return {
        ...o,
        // 业务单号（原型 QD…0316）：无单号时按创建时间稳定派生
        orderNo: o.orderNo ?? CODE.orderNo(o.createdAt, Number(o.id.slice(-4).replace(/\D/g, '')) || 0),
        serviceStatusText: SERVICE_STATUS[o.serviceStatus]?.text ?? o.serviceStatus,
        // 原型：订单详情在「已评价」时追加评价等级与评价内容
        reviewed: !!rv,
        rating: rv?.rating ?? null,
        reviewContent: rv?.content ?? null,
      };
    });
    return { items, total, page: p, pageSize: ps };
  }

  /**
   * 我的作品（原型 u-works）：前端编辑器设计的个人请柬作品。
   * 监督镜像：ADMIN / AGENT 可指定 userId 看他人，USER 恒取本人（resolveUserId）。
   * 返回精简字段（含 publishCode / viewCount），并附带完整 schema，
   * 供运营端用统一渲染器（@h5design/render 的 SchemaThumbnail）真实渲染首屏缩略图，
   * 与 web 端「我的作品」像素一致。注意：schema 已按监督权限在服务端正确解析，
   * 不依赖 web 的 /api/projects/:id（该接口按请求者自身 id 取数，监督视角取不到他人作品）。
   */
  @Get('works')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async works(@Req() req: ReqUser, @Query('userId') userId?: string) {
    const id = await this.resolveUserId(userId, req.user);
    await this.resolveTarget(id, req.user);
    const rows = await this.prisma.project.findMany({
      where: { userId: id },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        title: true,
        cover: true,
        status: true,
        publishCode: true,
        viewCount: true,
        createdAt: true,
        updatedAt: true,
        schema: true,
        draftSchema: true,
      },
    });
    // 返回完整 schema（含 version / pages / elements），由前端统一渲染器消费。
    // 草稿优先：draftSchema ?? schema，与编辑器（loadProject draftSchema ?? schema）及 web 端 findAll 对齐。
    // 冻结标记（批量生成期）：一次批量查询覆盖全部行；运营端用户视角「编辑」按钮
    // 据此先弹编辑提示对话框（编辑 / 创建副本 / 取消），与 web 端行为一致。
    const frozenIds = new Set(
      (
        await this.prisma.batchRenderProject.findMany({
          where: { templateId: { in: rows.map((r) => r.id) }, state: { not: 'DRAFT' } },
          select: { templateId: true },
        })
      ).map((r) => r.templateId),
    );
    const items = rows.map((r) => ({
      ...r,
      schema: (r.draftSchema && typeof r.draftSchema === 'object') ? r.draftSchema : r.schema,
      frozen: frozenIds.has(r.id),
    }));
    return { items, total: items.length };
  }

  /** 我的服务商（我购买过服务的服务商去重列表） */
  @Get('providers')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async providers(
    @Req() req: ReqUser,
    @Query('userId') userId?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const id = await this.resolveUserId(userId, req.user);
    await this.resolveTarget(id, req.user);
    // 「我的服务商」= 我购买过的模板的作者（经 templateId → authorId 一跳），
    // 不能拿 templateId 直接去 User 表匹配 id —— 那样永远查不到。
    const bought = await this.prisma.templateOrder.findMany({
      where: { buyerId: id },
      distinct: ['templateId'],
      select: { templateId: true },
    });
    const tplIds = bought.map((t) => t.templateId);
    const authors = tplIds.length
      ? (
          await this.prisma.template.findMany({
            where: { id: { in: tplIds } },
            select: { authorId: true },
          })
        ).map((t) => t.authorId)
      : [];
    const providerIds = [...new Set(authors.filter((a): a is string => !!a))];
    const p = page ? Number(page) : 1;
    const ps = Math.min(pageSize ? Number(pageSize) : 20, 100);
    const [rows, total, reviews, firstOrders] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where: { id: { in: providerIds }, role: 'SERVICE_PROVIDER' },
        skip: (p - 1) * ps,
        take: ps,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          nickname: true,
          phone: true,
          realName: true,
          providerStatus: true,
          serviceRoles: true,
          regionPath: true,
          // —— 贡献等级（服务商经营分级，供 web 我的服务商列表牌级徽章）——
          providerTier: true,
          tierScore: true,
          tierUpdatedAt: true,
        },
      }),
      this.prisma.user.count({ where: { id: { in: providerIds }, role: 'SERVICE_PROVIDER' } }),
      this.prisma.review.findMany({ where: { userId: id } }),
      // 关注时间：取与该服务商的首次成交时间（平台暂无独立关注模型）
      this.prisma.templateOrder.findMany({
        where: { buyerId: id },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true, template: { select: { authorId: true } } },
      }),
    ]);
    const rvByProvider = new Map(
      reviews.filter((r) => !!r.providerId).map((r) => [r.providerId as string, r]),
    );
    const firstAt = new Map<string, string>();
    for (const o of firstOrders) {
      const aid = o.template?.authorId;
      if (aid && !firstAt.has(aid)) firstAt.set(aid, o.createdAt.toISOString());
    }
    // 原型编号 SP001…：按服务商注册时间生成全局稳定序号（不随分页漂移）
    const allProviders = await this.prisma.user.findMany({
      where: { role: 'SERVICE_PROVIDER' },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    const spSeq = new Map(allProviders.map((u, i) => [u.id, i + 1]));
    const items = rows.map((u) => {
      const rv = rvByProvider.get(u.id);
      return {
        ...u,
        // 原型：编号 SP001（三位序号）
        code: CODE.provider(spSeq.get(u.id) ?? 0),
        rating: rv?.rating ?? null,
        reviewContent: rv?.content ?? null,
        reviewed: !!rv,
        followedAt: firstAt.get(u.id) ?? null,
      };
    });
    return { items, total, page: p, pageSize: ps };
  }

  /** 评价与反馈（本人发起） */
  @Get('feedback')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async feedback(
    @Req() req: ReqUser,
    @Query('userId') userId?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('status') status?: string,
  ) {
    const id = await this.resolveUserId(userId, req.user);
    await this.resolveTarget(id, req.user);
    const where: any = { reporterId: id };
    if (status) where.status = status;
    const p = page ? Number(page) : 1;
    const ps = Math.min(pageSize ? Number(pageSize) : 10, 100);
    const [items, total] = await this.prisma.$transaction([
      this.prisma.ticket.findMany({
        where,
        skip: (p - 1) * ps,
        take: ps,
        orderBy: { createdAt: 'desc' },
        include: {
          reporter: { select: { id: true, nickname: true, phone: true, role: true } },
          target: { select: { id: true, nickname: true, phone: true, role: true } },
        },
      }),
      this.prisma.ticket.count({ where }),
    ]);
    // 审查 L5：反馈/工单中对方（target）手机号属他人敏感信息，响应前脱敏；
    // reporter 为发起者本人，可保留其自身手机号。
    const masked = items.map((it: any) => ({
      ...it,
      target: it.target ? { ...it.target, phone: it.target.phone ? maskPhone(it.target.phone) : it.target.phone } : it.target,
    }));
    return { items: masked, total, page: p, pageSize: ps };
  }

  /** 消息中心（用户可见的已发布消息） */
  @Get('messages')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async messages(
    @Req() req: ReqUser,
    @Query('userId') userId?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const id = await this.resolveUserId(userId, req.user);
    const target = await this.resolveTarget(id, req.user);
    const all = await this.prisma.message.findMany({
      where: { status: 'PUBLISHED' },
      orderBy: { createdAt: 'desc' },
      include: { author: { select: { id: true, nickname: true, phone: true, role: true } } },
    });
    // 业务消息不含权威公告（ANNOUNCEMENT 归「通知公告」页），与侧栏气泡 messagePending 口径一致
    const visible = all.filter(
      (m) => m.type !== 'ANNOUNCEMENT' && this.visibleToUser(target.regionPath, m, id),
    );
    const reads = await this.prisma.messageRead.findMany({ where: { userId: id } });
    const readSet = new Set(reads.map((r) => r.messageId));
    const p = page ? Number(page) : 1;
    const ps = Math.min(pageSize ? Number(pageSize) : 10, 100);
    const start = (p - 1) * ps;
    const items = visible.slice(start, start + ps).map((m, i) => {
      // 状态由已读回执判定（原型状态取值含 待支付/待确认收货/待评价/待回复/处理中 …，
      // 平台 Message 模型目前只有已读回执，故真实状态只有 未读 / 已读）
      const status = readSet.has(m.id) ? '已读' : '未读';
      return {
        ...m,
        code: CODE.message(start + i),
        read: readSet.has(m.id),
        status,
        // 供「待处理 / 已处理」chip 判定（取值集合对齐原型 v:[] 配置）
        pending: MSG_TODO_STATUS.includes(status),
      };
    });
    return {
      items,
      total: visible.length,
      page: p,
      pageSize: ps,
    };
  }

  /**
   * 业务消息详情（web MessageDetail 弹窗取数）。
   * 2026-09-24 E2E 发现：前端一直调 GET /api/user/messages/:id，但服务端从未实现该路由
   * （404 Not Found），详情弹窗永远停在「加载中…」。与列表同口径过滤（含 scope=USER 定向投递），
   * 编号按其在可见列表中的序号生成，保证与列表行 M-10xx 一致。
   */
  @Get('messages/:id')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async messageDetail(
    @Req() req: ReqUser,
    @Param('id') mid: string,
    @Query('userId') userId?: string,
  ) {
    const id = await this.resolveUserId(userId, req.user);
    const target = await this.resolveTarget(id, req.user);
    const all = await this.prisma.message.findMany({
      where: { status: 'PUBLISHED' },
      orderBy: { createdAt: 'desc' },
      include: { author: { select: { id: true, nickname: true, phone: true, role: true } } },
    });
    const visible = all.filter(
      (m) => m.type !== 'ANNOUNCEMENT' && this.visibleToUser(target.regionPath, m, id),
    );
    const idx = visible.findIndex((m) => m.id === mid);
    // 不可见 / 不存在一律 404：不给越权探测空间
    if (idx < 0) throw new NotFoundException('消息不存在或不可见');
    const m = visible[idx];
    const readRow = await this.prisma.messageRead.findUnique({
      where: { messageId_userId: { messageId: mid, userId: id } },
    });
    return { ...m, code: CODE.message(idx), read: !!readRow, status: readRow ? '已读' : '未读' };
  }

  /** 我的钱包（诚实：普通 USER 无钱包，isProvider=false 且余额为 0） */
  @Get('wallet')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async wallet(@Req() req: ReqUser, @Query('userId') userId?: string) {
    const id = await this.resolveUserId(userId, req.user);
    await this.resolveTarget(id, req.user);
    const u = await this.prisma.user.findUnique({
      where: { id },
      select: { userBalance: true, points: true },
    });
    const [w, payAgg, refundAgg] = await this.prisma.$transaction([
      this.prisma.providerWallet.findUnique({ where: { providerId: id } }),
      this.prisma.templateOrder.aggregate({ where: { buyerId: id }, _sum: { amount: true } }),
      this.prisma.templateOrder.aggregate({
        where: { buyerId: id, status: 'refunded' },
        _sum: { amount: true },
      }),
    ]);
    return {
      isProvider: !!w,
      balanceCents: w?.balance ?? u?.userBalance ?? 0,
      totalIncomeCents: w?.totalIncome ?? 0,
      withdrawnCents: w?.withdrawn ?? 0,
      // 累计消费与工作台 KPI 同口径：已支付 − 已退款
      totalSpentCents: Math.max(0, (payAgg._sum.amount ?? 0) - (refundAgg._sum.amount ?? 0)),
      points: u?.points ?? 0,
    };
  }

  /* ══════════ 我的评价（Review） ══════════ */

  /**
   * 我的评价列表。
   * 表头：订单编号 / 服务 / 评分 / 评价内容 / 时间 / 状态（原型 u-feedback）
   */
  @Get('reviews')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async reviews(
    @Req() req: ReqUser,
    @Query('userId') userId?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const id = await this.resolveUserId(userId, req.user);
    await this.resolveTarget(id, req.user);
    const p = page ? Number(page) : 1;
    const ps = Math.min(pageSize ? Number(pageSize) : 10, 100);
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.review.findMany({
        where: { userId: id },
        skip: (p - 1) * ps,
        take: ps,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.review.count({ where: { userId: id } }),
    ]);
    const orderIds = [...new Set(rows.map((r) => r.orderId).filter((x): x is string => !!x))];
    const orders = orderIds.length
      ? await this.prisma.templateOrder.findMany({
          where: { id: { in: orderIds } },
          select: { id: true, orderNo: true, createdAt: true, template: { select: { name: true } } },
        })
      : [];
    const nameByOrder = new Map(orders.map((o) => [o.id, o.template?.name ?? '—']));
    const noByOrder = new Map(
      orders.map((o) => [
        o.id,
        o.orderNo ?? CODE.orderNo(o.createdAt, Number(o.id.slice(-4).replace(/\D/g, '')) || 0),
      ]),
    );
    const items = rows.map((r) => ({
      id: r.id,
      orderId: r.orderId,
      orderNo: r.orderId ? noByOrder.get(r.orderId) ?? null : null,
      serviceName: r.orderId ? nameByOrder.get(r.orderId) ?? '—' : '—',
      rating: r.rating,
      content: r.content,
      createdAt: r.createdAt,
      status: '已发布',
    }));
    return { items, total, page: p, pageSize: ps };
  }

  /**
   * 提交 / 追评。同一用户对同一订单（或同一服务商）只保留一条评价：
   * 已存在则覆盖星级与评语（即「追评」语义）。
   */
  @Post('reviews')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async createReview(
    @Req() req: ReqUser,
    @Body() body: { orderId?: string; providerId?: string; rating: number; content: string; userId?: string },
  ) {
    const id = await this.resolveUserId(body.userId, req.user);
    await this.resolveTarget(id, req.user);
    const rating = Number(body.rating);
    if (!rating || rating < 1 || rating > 5) throw new BadRequestException('评分应为 1~5 星');
    const content = String(body.content ?? '').trim();
    if (!content) throw new BadRequestException('请填写评语');
    if (!body.orderId && !body.providerId) throw new BadRequestException('缺少评价对象');

    if (body.orderId) {
      const order = await this.prisma.templateOrder.findUnique({ where: { id: body.orderId } });
      if (!order || order.buyerId !== id) throw new ForbiddenException('订单不属于该用户');
    }
    const existing = await this.prisma.review.findFirst({
      where: body.orderId ? { userId: id, orderId: body.orderId } : { userId: id, providerId: body.providerId! },
    });
    if (existing) {
      return this.prisma.review.update({
        where: { id: existing.id },
        data: { rating, content },
      });
    }
    return this.prisma.review.create({
      data: {
        userId: id,
        orderId: body.orderId ?? null,
        providerId: body.providerId ?? null,
        rating,
        content,
      },
    });
  }

  /* ══════════ 我的反馈（Ticket） ══════════ */

  /**
   * 我的反馈列表（原型 u-complaints）。
   * 表头：编号 / 主题 / 类型 / 对象 / 时间 / 状态；数据源为本人发起的工单。
   */
  @Get('complaints')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async complaints(
    @Req() req: ReqUser,
    @Query('userId') userId?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('status') status?: string,
  ) {
    const id = await this.resolveUserId(userId, req.user);
    await this.resolveTarget(id, req.user);
    const where: any = { reporterId: id };
    if (status) where.status = status;
    const p = page ? Number(page) : 1;
    const ps = Math.min(pageSize ? Number(pageSize) : 10, 100);
    const [rows, total, allSameUser] = await this.prisma.$transaction([
      this.prisma.ticket.findMany({
        where,
        skip: (p - 1) * ps,
        take: ps,
        orderBy: { createdAt: 'desc' },
        include: {
          reporter: { select: { id: true, nickname: true, phone: true, role: true } },
          target: { select: { id: true, nickname: true, phone: true, role: true } },
        },
      }),
      this.prisma.ticket.count({ where }),
      // 编号需跨页稳定：按该用户全部反馈的时间倒序推全局序号（原型 FB_SEQ 自增语义）
      this.prisma.ticket.findMany({
        where: { reporterId: id },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      }),
    ]);
    const seqOf = new Map(allSameUser.map((t, i) => [t.id, 2713 - i]));
    const items = rows.map((t) => ({ ...t, code: 'FB-' + (seqOf.get(t.id) ?? 0) }));
    return { items, total, page: p, pageSize: ps };
  }

  /** 新增反馈（原型 pg-fbnew 提交） */
  @Post('complaints')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async createComplaint(
    @Req() req: ReqUser,
    @Body()
    body: {
      userId?: string;
      title: string;
      type?: string;
      dept?: string;
      targetId?: string;
      content: string;
      draft?: boolean;
    },
  ) {
    const id = await this.resolveUserId(body.userId, req.user);
    const target = await this.resolveTarget(id, req.user);
    const title = String(body.title ?? '').trim();
    const content = String(body.content ?? '').trim();
    if (!title) throw new BadRequestException('请填写反馈主题');
    if (!content) throw new BadRequestException('请填写反馈内容');
    const type = (body.type ?? 'CONSULT').toUpperCase();
    // 原型 FB_TYPES：售后 / 建议 / 咨询 / 投诉 / 其他
    const allowed = [
      'COMPLAINT',
      'PRAISE',
      'SUGGESTION',
      'CONSULT',
      'APPEAL',
      'AFTERSALE',
      'OTHER',
    ];
    return this.prisma.ticket.create({
      data: {
        type: (allowed.includes(type) ? type : 'CONSULT') as any,
        title,
        content,
        status: (body.draft ? 'OPEN' : 'OPEN') as any,
        regionPath: target.regionPath ?? null,
        reporterId: id,
        reporterRole: 'USER' as any,
        targetId: body.targetId || null,
      },
    });
  }

  /** 反馈详情（原型 pg-fbdetail：左信息 + 右处理流程 + 回复日志） */
  @Get('complaints/:id')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async complaint(@Req() req: ReqUser, @Param('id') id: string) {
    const t = await this.prisma.ticket.findUnique({
      where: { id },
      include: {
        reporter: { select: { id: true, nickname: true, phone: true, role: true } },
        target: { select: { id: true, nickname: true, phone: true, role: true } },
        assignee: { select: { id: true, nickname: true, role: true } },
      },
    });
    if (!t) throw new NotFoundException('反馈不存在');
    await this.resolveTarget(t.reporterId, req.user);
    const seq = await this.prisma.ticket.count({
      where: { reporterId: t.reporterId, createdAt: { gt: t.createdAt } },
    });
    return { ...t, code: 'FB-' + (2713 - seq) };
  }

  /* ══════════ 通知公告 / 已读回执 ══════════ */

  /**
   * 通知公告（原型 u-notices）：本人可见的权威公告（ANNOUNCEMENT）。
   * 状态由 MessageRead 回执判定：已读 / 未读。
   * kind='qualification' 的资格通知由资格申请初审通过（FIRST_PASSED）派生，
   * 可继续进入「填写资料」页补充完整资料。
   */
  @Get('notices')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async notices(
    @Req() req: ReqUser,
    @Query('userId') userId?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const id = await this.resolveUserId(userId, req.user);
    const target = await this.resolveTarget(id, req.user);
    const [all, reads, apps] = await this.prisma.$transaction([
      this.prisma.message.findMany({
        where: { status: 'PUBLISHED' },
        orderBy: { createdAt: 'desc' },
        include: { author: { select: { id: true, nickname: true, role: true } } },
      }),
      this.prisma.messageRead.findMany({ where: { userId: id } }),
      this.prisma.qualificationApplication.findMany({ where: { userId: id, status: 'FIRST_PASSED' } }),
    ]);
    const readSet = new Set(reads.map((r) => r.messageId));
    const anns = all.filter(
      (m) => m.type === 'ANNOUNCEMENT' && this.visibleToUser(target.regionPath, m, id),
    );
    const rows: any[] = anns.map((m) => ({
      id: m.id,
      kind: 'message',
      title: m.title,
      type: '公告',
      content: m.content,
      createdAt: m.createdAt,
      author: m.author,
      status: readSet.has(m.id) ? '已读' : '未读',
    }));
    // 资格通知（初审通过 → 可填写资料）
    for (const a of apps) {
      rows.push({
        id: a.id,
        kind: 'qualification',
        fillKind: a.kind === 'agent' ? 'agent' : 'provider',
        title: `${a.kind === 'agent' ? '代理商' : '服务商'}入驻资格初审通过`,
        type: '资格通知',
        content: '初审已通过，请补充完整资料后进入管理总台终审。',
        createdAt: a.updatedAt,
        author: null,
        status: '初审通过',
      });
    }
    rows.sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
    const p = page ? Number(page) : 1;
    const ps = Math.min(pageSize ? Number(pageSize) : 10, 100);
    const start = (p - 1) * ps;
    const items = rows.slice(start, start + ps).map((r, i) => ({
      ...r,
      code: CODE.notice(start + i),
    }));
    return { items, total: rows.length, page: p, pageSize: ps };
  }

  /** 标记已读（原型：查看公告后状态由未读 → 已读） */
  @Post('notices/:id/read')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async readNotice(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Body() body: { userId?: string },
  ) {
    const uid = await this.resolveUserId(body?.userId, req.user);
    await this.resolveTarget(uid, req.user);
    await this.prisma.messageRead.upsert({
      where: { messageId_userId: { messageId: id, userId: uid } },
      create: { messageId: id, userId: uid },
      update: {},
    });
    return { ok: true };
  }

  /** 业务消息标记已读 */
  @Post('messages/:id/read')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async readMessage(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Body() body: { userId?: string },
  ) {
    const uid = await this.resolveUserId(body?.userId, req.user);
    await this.resolveTarget(uid, req.user);
    await this.prisma.messageRead.upsert({
      where: { messageId_userId: { messageId: id, userId: uid } },
      create: { messageId: id, userId: uid },
      update: {},
    });
    return { ok: true };
  }

  /* ══════════ 优惠与权益（Coupon / UserCoupon） ══════════ */

  /**
   * 我的优惠券（原型 u-coupons）。
   * 表头：编号 / 优惠券 / 面额 / 有效期 / 使用条件 / 状态
   * 编号沿用券种自身 code（CP-2001…），跨页稳定。
   */
  @Get('coupons')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async coupons(
    @Req() req: ReqUser,
    @Query('userId') userId?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const id = await this.resolveUserId(userId, req.user);
    await this.resolveTarget(id, req.user);
    const p = page ? Number(page) : 1;
    const ps = Math.min(pageSize ? Number(pageSize) : 10, 100);
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.userCoupon.findMany({
        where: { userId: id },
        skip: (p - 1) * ps,
        take: ps,
        orderBy: { receivedAt: 'desc' },
        include: { coupon: true },
      }),
      this.prisma.userCoupon.count({ where: { userId: id } }),
    ]);
    const items = rows.map((uc) => ({
      id: uc.id,
      code: uc.coupon.code,
      name: uc.coupon.name,
      amountCents: uc.coupon.amount,
      benefit: uc.coupon.benefit ?? null,
      // 面额展示：0 元券展示权益描述（如「免排期」）
      amountText: uc.coupon.amount > 0 ? uc.coupon.amount : uc.coupon.benefit ?? '—',
      condition:
        uc.coupon.condition ??
        (uc.coupon.minSpend > 0 ? `满 ${(uc.coupon.minSpend / 100).toFixed(0)} 元可用` : '无门槛'),
      validUntil: uc.coupon.validUntil,
      receivedAt: uc.receivedAt,
      usedAt: uc.usedAt,
      status: uc.status === 'USED' ? '已使用' : uc.status === 'EXPIRED' ? '已过期' : '未使用',
    }));
    return { items, total, page: p, pageSize: ps, hasModel: true };
  }

  /**
   * 我的钱包流水（原型 u-wallet）。
   * 表头：流水号 / 时间 / 类型 / 金额 / 变动后余额 / 状态
   * 流水号 W-1001 起，按展示序（最新在前）分配，跨页稳定。
   */
  @Get('wallet/logs')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async walletLogs(
    @Req() req: ReqUser,
    @Query('userId') userId?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const id = await this.resolveUserId(userId, req.user);
    await this.resolveTarget(id, req.user);
    const p = page ? Number(page) : 1;
    const ps = Math.min(pageSize ? Number(pageSize) : 10, 100);
    const [all, total] = await this.prisma.$transaction([
      this.prisma.walletLog.findMany({
        where: { userId: id },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.walletLog.count({ where: { userId: id } }),
    ]);
    const seqOf = new Map(all.map((l, i) => [l.id, i]));
    const items = all.slice((p - 1) * ps, (p - 1) * ps + ps).map((l) => ({
      id: l.id,
      code: CODE.wallet(seqOf.get(l.id) ?? 0),
      createdAt: l.createdAt,
      // 类型：RECHARGE 充值 / CONSUME 消费 / REFUND 退款 / GIFT 权益赠送
      type:
        l.type === 'RECHARGE'
          ? '充值'
          : l.type === 'CONSUME'
            ? '消费'
            : l.type === 'REFUND'
              ? '退款'
              : '权益',
      amountCents: l.amount,
      balanceCents: l.balanceAfter,
      status: l.status === 'SUCCESS' ? '成功' : l.status === 'PENDING' ? '处理中' : '失败',
      note: l.note ?? null,
    }));
    return { items, total, page: p, pageSize: ps, hasModel: true };
  }

  /* ══════════ 调整用户数据（原型 #uAdjModal） ══════════ */

  @Post('adjust')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  async adjust(
    @Req() req: ReqUser,
    @Body() body: { userId?: string; vipLevel?: number; balance?: number; points?: number },
  ) {
    const id = await this.resolveUserId(body.userId, req.user);
    await this.resolveTarget(id, req.user);
    const data: any = {};
    if (body.vipLevel != null) data.vipLevel = Number(body.vipLevel);
    if (body.balance != null) data.userBalance = Math.max(0, Math.round(Number(body.balance) * 100));
    if (body.points != null) data.points = Math.max(0, Math.round(Number(body.points)));
    if (!Object.keys(data).length) throw new BadRequestException('没有需要调整的字段');
    const u = await this.prisma.user.update({
      where: { id },
      data,
      select: { id: true, vipLevel: true, userBalance: true, points: true, totalSpent: true },
    });
    return { ...u, balanceCents: u.userBalance };
  }

  /* ══════════ 资格申请（成为代理商 / 成为服务商 + 填写资料） ══════════ */

  /**
   * 我的资格申请列表。
   * 增强：每项增补 `code`（申请单号）与 `progress`（五步进度），
   * 列表走轻量装配（不查流转记录与阶段校验），避免 N+1。
   */
  @Get('qualifications')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async qualifications(@Req() req: ReqUser, @Query('userId') userId?: string) {
    const id = await this.resolveUserId(userId, req.user);
    await this.resolveTarget(id, req.user);
    const items = await this.prisma.qualificationApplication.findMany({
      where: { userId: id },
      orderBy: { createdAt: 'desc' },
    });
    return Promise.all(
      items.map((it) =>
        this.qualificationPipeline.assemble(it, {
          includeTransitions: false,
          includeStageChecks: false,
          sanitize: req.user.role === 'USER',
          persistCode: false,
        }),
      ),
    );
  }

  /**
   * 资格申请详情（申请端）。
   * 返回：材料 + 进度 + 流转记录 + 阶段校验 + 往期次数（双端与总台详情同构）。
   */
  @Get('qualifications/:id')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async getQualification(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Query('userId') userId?: string,
  ) {
    const uid = await this.resolveUserId(userId, req.user);
    await this.resolveTarget(uid, req.user);
    const app = await this.prisma.qualificationApplication.findFirst({ where: { id, userId: uid } });
    if (!app) throw new NotFoundException('申请不存在或无权查看');
    const historyCount = await this.prisma.qualificationApplication.count({
      where: { userId: uid, status: { in: ['REJECTED', 'WITHDRAWN'] } },
    });
    return this.qualificationPipeline.assemble(app, {
      sanitize: req.user.role === 'USER',
      historyCount,
    });
  }

  /** 催办（T14）：向当前环节责任方发提醒；受冷却期限制 */
  @Post('qualifications/:id/remind')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async remindQualification(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Body() body: { userId?: string; note?: string },
  ) {
    const uid = await this.resolveUserId(body?.userId, req.user);
    await this.resolveTarget(uid, req.user);
    const app = await this.prisma.qualificationApplication.findFirst({
      where: { id, userId: uid },
      select: { id: true },
    });
    if (!app) throw new NotFoundException('申请不存在或无权操作');
    return this.qualificationTimeout.remind(id, this.toActor(req.user), body?.note);
  }

  /**
   * 「主体资质材料」⊕「身份认证资料」单一数据源同步（create / resubmit 共用）。
   *
   * ① 有效值优先级：前端 identity > 旧 body 兼容字段 > User 表已存资料（资料不全时自动兜底）；
   * ② 身份证号服务端二次验真；
   * ③ 返回「User 表写入补丁」+「申请单材料快照」，由调用方在**同一事务**内写入；
   * ④ 证件三件套（号 / 人像面 / 国徽面）任一值变化 → 撤销材料合法性校验结论（与账户详情同口径）。
   *
   * ⚠️ 申请单材料列只是提交时刻的只读审计快照（审核留痕 / 证件唯一性预检），
   * 真正的数据源恒为 User 表；详情展示由 `QualificationPipelineService.assemble` 从 User 表投影覆盖。
   */
  private buildIdentitySync(
    target: Record<string, any>,
    identity: IdentityMaterialInput | undefined,
    legacy: {
      applicantName?: string;
      phone?: string;
      certType?: string;
      certNo?: string;
      certExpire?: string;
      certLongTerm?: boolean;
      issuer?: string;
    },
  ): { snapshot: MaterialSnapshot; patch: Record<string, unknown> | null } {
    const s = (v: unknown) => String(v ?? '').trim();
    const snapshot: MaterialSnapshot = {
      applicantName: s(identity?.realName ?? legacy.applicantName ?? target.realName),
      phone: s(legacy.phone ?? target.phone),
      certType: s(legacy.certType) || 'ID_CARD',
      certNo: s(identity?.idCard ?? legacy.certNo ?? target.idCard),
      certExpire: s(identity?.idCardExpire ?? legacy.certExpire ?? target.idCardExpire),
      certLongTerm: identity?.idCardLongTerm ?? legacy.certLongTerm ?? target.idCardLongTerm ?? false,
      issuer: s(legacy.issuer),
      idCardFront: s(identity?.idCardFront ?? target.idCardFront),
      idCardBack: s(identity?.idCardBack ?? target.idCardBack),
      gender: s(identity?.gender ?? target.gender),
      nation: s(identity?.nation ?? target.nation),
      idCardAddress: s(identity?.idCardAddress ?? target.idCardAddress),
    };
    // 前端未提交 identity（JOIN 隧道 / 旧入口 / 注册即入驻）→ 只走兼容路径，不写 User 表
    if (!identity) return { snapshot, patch: null };
    if (snapshot.certNo && !isValidIdCard(snapshot.certNo)) {
      throw new BadRequestException('身份证号校验失败：应为 18 位，末位可为 X，校验位不正确');
    }
    const patch: Record<string, unknown> = {
      realName: snapshot.applicantName || null,
      gender: snapshot.gender || null,
      nation: snapshot.nation || null,
      idCard: snapshot.certNo || null,
      idCardAddress: snapshot.idCardAddress || null,
      idCardExpire: snapshot.certLongTerm ? '' : snapshot.certExpire || null,
      idCardLongTerm: !!snapshot.certLongTerm,
      idCardFront: snapshot.idCardFront || null,
      idCardBack: snapshot.idCardBack || null,
    };
    const materialChanged =
      snapshot.certNo !== s(target.idCard) ||
      snapshot.idCardFront !== s(target.idCardFront) ||
      snapshot.idCardBack !== s(target.idCardBack);
    if (materialChanged) {
      patch.identityMaterialVerified = false;
      patch.identityMaterialVerifiedAt = null;
      patch.identityMaterialCheckStatus = 'NONE';
      patch.identityMaterialCheckMessage = null;
      if (snapshot.certNo !== s(target.idCard)) {
        patch.realNameStatus = 'PENDING';
        patch.realNameVerifiedAt = null;
      }
    }
    return { snapshot, patch };
  }

  @Post('qualifications')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async createQualification(
    @Req() req: ReqUser,
    @Body()
    body: {
      userId?: string;
      kind: string;
      reason: string;
      serviceScopes?: string[];
      regionPath?: string;
      regionLabel?: string;
      // —— M3：材料前置 —— 允许在提交申请时即带上真实资质材料，
      // 使代理商第一闸口审的是真材料（原流程材料只能在一审通过后补填）。
      applicantName?: string;
      phone?: string;
      certType?: string;
      certNo?: string;
      certExpire?: string;
      certLongTerm?: boolean;
      issuer?: string;
      attachments?: string[];
      /** 「主体资质材料」=「身份认证资料」同一份 User 表资料；前端只传本对象，不再传材料副本 */
      identity?: IdentityMaterialInput;
      // 驳回 / 撤回后重提：指向上一份申请，保留历史与溯源（重提生成**新申请**，不就地复活旧单）
      resubmitOfId?: string;
    },
  ) {
    const id = await this.resolveUserId(body.userId, req.user);
    const target = await this.resolveTarget(id, req.user);
    // 冻结闸门：降级冻结期禁止发起新资格申请（退场清算期间阻断新业务）
    await this.downgrade.assertNotSuspended(id);
    const kind = body.kind === 'agent' ? 'agent' : 'provider';
    const reason = String(body.reason ?? '').trim();
    if (!reason) throw new BadRequestException('请填写申请理由');
    if (kind === 'provider' && !(body.serviceScopes ?? []).length) {
      throw new BadRequestException('请至少选择一项服务类型');
    }
    // 区域语义：代理商 = 辖区（必填）；服务商 = 开展服务区域（**必填**，决策 7）
    // 服务商区域留空会产出「不落入任何代理商辖区」的孤立主体，无人一审，故改为必填。
    if (!body.regionPath) {
      throw new BadRequestException(
        kind === 'agent' ? '请选择完整的代理辖区（省 / 市 / 区县）' : '请选择开展服务的区域',
      );
    }
    // —— 代理商辖区深度校验：必须选到区县（regionPath = "省/市/区"）——
    // 仅选到省/市会产生「一个代理商罩住整个省」的超大辖区，且与既有市级代理商重叠。
    if (kind === 'agent' && body.regionPath) {
      const depth = String(body.regionPath).split('/').filter(Boolean).length;
      if (depth < 3) {
        throw new BadRequestException('请选择完整的代理辖区（省 / 市 / 区县）');
      }
      // —— 辖区重叠预检（前移）：原实现只在总台终审前拦截，用户要等到终审才知道填错。
      const conflict = await this.qualificationPipeline.findRegionConflict(body.regionPath, id);
      if (conflict) {
        throw new BadRequestException(
          `代理辖区与既有代理商重叠（${conflict.regionPath}），同一辖区仅允许一个代理商`,
        );
      }
    }

    // —— 单一数据源：身份资料恒以 User 表为准（前端仅提交 identity，不再传材料副本）——
    const { snapshot: mat, patch: identityPatch } = this.buildIdentitySync(target, body.identity, body);
    // —— 材料完整性（分级）—— MATERIALS_REQUIRED=true 时强制；否则「填了就须填全」，
    // 旧入口（未提交 identity 且未带材料字段）保持兼容，仅打 MATERIAL_MISSING 风险旗标。
    const attachments = (body.attachments ?? []).filter((x: any) => !!String(x ?? '').trim());
    const certNo = mat.certNo;
    const applicantName = mat.applicantName;
    const certType = mat.certType;
    const certExpire = mat.certExpire;
    const certLongTerm = mat.certLongTerm;
    const hasAnyMaterial = !!body.identity || !!body.applicantName || !!body.certNo || attachments.length > 0;
    const missing: string[] = [];
    if (!applicantName) missing.push('申请人姓名');
    if (!mat.phone) missing.push('联系手机');
    if (!certType) missing.push('证件类型');
    if (!certNo) missing.push('证件号码');
    if (!certLongTerm && !certExpire) missing.push('证件有效期');
    if (!attachments.length) missing.push('资质附件');
    const materialComplete = missing.length === 0;
    if (missing.length && (qualificationCfg.materialsRequired || hasAnyMaterial)) {
      throw new BadRequestException(`资料不完整，请补充：${missing.join('、')}`);
    }

    // —— 风险旗标（提交时自动预检，供总台终审参考）——
    const riskFlags: string[] = [];
    if (!materialComplete) riskFlags.push('MATERIAL_MISSING');
    if (certNo) {
      // —— 主体唯一性（决策 8）——
      // ① 命中**已入驻主体**（APPROVED，即已落地身份的服务商/代理商）→ 直接拦截：
      //    同一证件号已是平台主体，换手机号重开即为重复入驻。
      // ② 仅命中**在途申请** → 不拦截，只打旗标告警：可能是同一主体误重复提交，
      //    也可能是历史脏数据（同号不同主体），交由人工在终审判定，避免误伤。
      const approvedDup = await this.prisma.qualificationApplication.findFirst({
        where: { certNo, userId: { not: id }, status: 'APPROVED' },
        select: { id: true, kind: true },
      });
      if (approvedDup) {
        throw new BadRequestException('该证件号码已是平台入驻主体，不可重复注册');
      }
      const pendingDup = await this.prisma.qualificationApplication.findFirst({
        where: {
          certNo,
          userId: { not: id },
          status: { in: ['FIRST_PENDING', 'FIRST_PASSED', 'FINAL_PENDING'] },
        },
        select: { id: true },
      });
      // 审查 L7：同一证件号已存在**他人**的在途申请 → 直接拦截，避免并发下两个不同用户
      // 各建一份相同证件的资格申请（TOCTOU）。同用户自身的在途单由下方 `dup` 去重复用，
      // 不会落到此分支。已 APPROVED 主体已在上方拦截。
      if (pendingDup) {
        throw new BadRequestException('该证件号码已有在途资格申请，请勿重复提交');
      }
    }
    if (kind === 'provider') {
      const rp = (body.regionPath ?? '').toString().trim();
      if (!rp) riskFlags.push('NO_REGION');
      else if (!(await this.qualificationPipeline.resolveAgentId(rp)))
        riskFlags.push('NO_AGENT_COVERAGE');
    }

    // —— 重提溯源校验（方案 §5-4）——
    // 仅允许基于自己「被驳回 / 已撤回」的申请重提，且层次须一致；
    // 旧单保留为 WITHDRAWN / REJECTED 历史，生成的是新申请，便于统计重提次数。
    const resubmitOfId = (body.resubmitOfId ?? '').toString().trim() || null;
    if (resubmitOfId) {
      const prev = await this.prisma.qualificationApplication.findFirst({
        where: { id: resubmitOfId, userId: id },
        select: { id: true, status: true, kind: true },
      });
      if (!prev) throw new BadRequestException('原申请不存在');
      if (!['REJECTED', 'WITHDRAWN'].includes(prev.status)) {
        throw new BadRequestException('仅被驳回 / 已撤回的申请可重新提交');
      }
      if (prev.kind !== kind) throw new BadRequestException('重新提交的入驻层次须与原申请一致');
    }

    // 身份资料只写 User 表（单一数据源）。必须放在「在途单去重短路」之前：
    // 命中去重时接口直接返回已有申请，但用户在表单里填写 / 修改的身份资料仍须同步回
    // 「身份认证资料」，否则会出现「填了却没保存」的静默丢失。
    if (identityPatch) await this.prisma.user.update({ where: { id }, data: identityPatch as never });

    // —— I1 单一活跃申请：在途单去重复用（幂等：重复点击/网络重试不会建第二单）——
    const dup = await this.prisma.qualificationApplication.findFirst({
      where: { userId: id, kind, status: { in: ['FIRST_PENDING', 'FIRST_PASSED', 'FINAL_PENDING'] } },
    });
    if (dup) {
      const assembled = await this.qualificationPipeline.assemble(dup, {
        includeTransitions: false,
        includeStageChecks: false,
        sanitize: req.user.role === 'USER',
      });
      return { ...assembled, duplicated: true };
    }

    const actor = this.toActor(req.user);
    const stageChecks: StageCheckInput[] = [
      { stage: 'SUBMIT', itemCode: 'SUB_REASON', passed: true, level: 'HIGH', detail: '申请理由已填写' },
      {
        stage: 'SUBMIT',
        itemCode: 'SUB_SCOPES',
        passed: kind !== 'provider' || (body.serviceScopes ?? []).length > 0,
        level: 'HIGH',
        detail: kind === 'provider' ? `已选 ${(body.serviceScopes ?? []).length} 项服务类型` : '代理商无需服务类型',
      },
      {
        stage: 'SUBMIT',
        itemCode: 'SUB_REGION',
        passed: !!body.regionPath,
        level: 'HIGH',
        detail: body.regionPath ? `区域 ${body.regionPath}` : '区域缺失',
      },
      {
        stage: 'SUBMIT',
        itemCode: 'SUB_CERT_UNIQUE',
        passed: true,
        level: 'HIGH',
        detail: certNo ? '证件号唯一性预检通过' : '未填写证件号，待补料阶段复核',
      },
      {
        stage: 'SUBMIT',
        itemCode: 'SUB_MATERIALS',
        passed: materialComplete,
        level: 'HIGH',
        detail: materialComplete ? '材料六项齐全' : `资料不完整：${missing.join('、') || '未填写'}`,
      },
    ];

    // 「创建申请单 + 落流转记录 + 落阶段校验」在同一事务内（不变量 I2）
    const created = await this.prisma.$transaction(async (tx) => {
      // 申请单材料列 = 由 User 表派生的「提交时刻只读审计快照」，供审核留痕 / 证件唯一性预检，
      // 不是用户填写副本；前端不再传 applicantName / certNo 等字段。
      const app = await tx.qualificationApplication.create({
        data: {
          userId: id,
          kind,
          status: 'FIRST_PENDING',
          reason,
          serviceScopes: body.serviceScopes ?? [],
          regionPath: body.regionPath,
          regionLabel: body.regionLabel ?? null,
          applicantName: applicantName || null,
          phone: mat.phone || null,
          certType: certType || null,
          certNo: certNo || null,
          certExpire: certLongTerm ? '' : certExpire || null,
          certLongTerm,
          issuer: mat.issuer || null,
          attachments,
          materialSubmittedAt: materialComplete ? new Date() : null,
          riskFlags,
          stageEnteredAt: new Date(),
          ...(resubmitOfId ? { resubmitOfId } : {}),
        },
      });
      // 单号：id 尾 4 位（撞号时 ensureCode 内已处理随机位兜底）
      // 必须传 tx：本事务尚未提交，外部连接读不到这条新记录
      const code = await this.qualificationPipeline.ensureCode(app, tx);
      await this.qualificationPipeline.transition({
        applicationId: app.id,
        action: resubmitOfId ? 'RESUBMIT' : 'SUBMIT',
        actor,
        reason: resubmitOfId ? `基于原申请 ${resubmitOfId.slice(-6).toUpperCase()} 重新提交` : '提交资格申请',
        toStatus: 'FIRST_PENDING',
        expectStatus: ['FIRST_PENDING'],
        stageChecks,
        idempotencyKey: `${resubmitOfId ? 'RESUBMIT' : 'SUBMIT'}:${app.id}`,
        tx,
        snapshotExtra: { resubmitOfId },
      });
      return { ...app, code };
    });

    // 事务外副作用：向辖区代理商投递一审待办（失败不影响提交结果，只记日志）
    await this.dispatchFirstReviewTodo(created, kind).catch((e: any) =>
      console.error(`[qualification] 一审待办投递失败 app=${created.id}: ${e?.message}`),
    );
    return this.qualificationPipeline.assemble(created, { sanitize: req.user.role === 'USER' });
  }

  /**
   * 驳回 / 撤回后「编辑原申请内容并重新提交」（就地复活，不新建申请）。
   *
   * 与 `POST qualifications` 的 `resubmitOfId`（生成新申请、旧单留历史）不同，本端点
   * **在原单上**合并更新可编辑字段并走 `RESUBMIT` 流转回 `FIRST_PENDING`，
   * 直接命中业务诉求：用户收到上层驳回意见后，依据意见调整内容（如「服务内容描述更详细一点」）
   * 再次提交，恢复跨层流转，且不产生重复申请单。
   *
   * 一致性（双向闭环）：`RESUBMIT` 动作对 USER / AGENT / ADMIN 均开放，故上层角色自身
   * 的申请被驳回时，同样可用本端点编辑并重提；仅校验归属（`app.userId` 须等于操作人，
   * 或操作人为 ADMIN 代位）。
   */
  @Post('qualifications/:id/resubmit')
  // 🔴 2026-11-13 第九轮：漏了 SERVICE_PROVIDER → 运营端侧服务商账号重提自己的
  // 资格申请被 403「权限不足」。同控制器的查看 / 撤回 / 催办等端点均覆盖四角色，此处对齐。
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async resubmitQualificationInPlace(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Body()
    body: {
      userId?: string;
      reason?: string;
      serviceScopes?: string[];
      regionPath?: string;
      regionLabel?: string;
      applicantName?: string;
      phone?: string;
      certType?: string;
      certNo?: string;
      certExpire?: string;
      certLongTerm?: boolean;
      issuer?: string;
      attachments?: string[];
      /** 「主体资质材料」=「身份认证资料」同一份 User 表资料（与 create 同契约） */
      identity?: IdentityMaterialInput;
    },
  ) {
    const uid = await this.resolveUserId(body.userId, req.user);
    const target = await this.resolveTarget(uid, req.user);
    const app = await this.prisma.qualificationApplication.findUnique({ where: { id } });
    if (!app) throw new NotFoundException('申请不存在');
    // 归属校验：仅本人（或 ADMIN 代位）可编辑自己的申请
    if (app.userId !== uid) throw new NotFoundException('申请不存在');

    // 仅「被驳回 / 已撤回」可编辑重提；审核中（FIRST_PENDING 等）不可回退编辑
    if (!['REJECTED', 'WITHDRAWN'].includes(app.status)) {
      throw new BadRequestException('仅被驳回 / 已撤回的申请可编辑并重新提交');
    }

    const kind = app.kind; // 层次必须与原单一致，禁止跨 provider/agent 改层次
    // 单一数据源：身份资料取 User 表（identity > 旧 body > 原单快照 > User 表已存值）
    const { snapshot: identitySnap, patch: identityPatch } = this.buildIdentitySync(target, body.identity, {
      applicantName: body.applicantName ?? app.applicantName ?? undefined,
      phone: body.phone ?? app.phone ?? undefined,
      certType: body.certType ?? app.certType ?? undefined,
      certNo: body.certNo ?? app.certNo ?? undefined,
      certExpire: body.certExpire ?? app.certExpire ?? undefined,
      certLongTerm: body.certLongTerm ?? app.certLongTerm ?? undefined,
      issuer: body.issuer ?? app.issuer ?? undefined,
    });
    // 合并：传入字段优先，未传字段沿用库内已有值（支持「仅补充资料」的局部更新）
    const merged = {
      reason: (body.reason ?? app.reason ?? '').toString().trim(),
      serviceScopes: body.serviceScopes ?? app.serviceScopes ?? [],
      regionPath: body.regionPath ?? app.regionPath ?? null,
      regionLabel: body.regionLabel ?? app.regionLabel ?? null,
      applicantName: identitySnap.applicantName,
      phone: identitySnap.phone,
      certType: identitySnap.certType,
      certNo: identitySnap.certNo,
      certExpire: identitySnap.certExpire,
      certLongTerm: identitySnap.certLongTerm,
      issuer: identitySnap.issuer,
      attachments: (body.attachments ?? app.attachments ?? []).filter((x: any) => !!String(x ?? '').trim()),
    };

    // 校验（对齐 createQualification / fillQualification）
    if (!merged.reason) throw new BadRequestException('请填写申请说明');
    if (kind === 'provider' && merged.serviceScopes.length === 0) {
      throw new BadRequestException('请至少选择一项服务类型');
    }
    if (!merged.regionPath) {
      throw new BadRequestException(kind === 'agent' ? '请选择完整的代理辖区（省 / 市 / 区县）' : '请选择开展服务的区域');
    }
    if (kind === 'agent') {
      const depth = String(merged.regionPath).split('/').filter(Boolean).length;
      if (depth < 3) throw new BadRequestException('请选择完整的代理辖区（省 / 市 / 区县）');
    }
    const mat = this.qualificationPipeline.checkMaterials(merged);
    if (!mat.complete) {
      throw new BadRequestException(`资料不完整，请补充：${mat.missing.join('、')}`);
    }

    // 身份资料只写 User 表（单一数据源）：账户详情「身份认证资料」与表单始终同值
    if (identityPatch) await this.prisma.user.update({ where: { id: uid }, data: identityPatch as never });
    // 同事务：更新内容 + RESUBMIT 流转回 FIRST_PENDING（不新建申请）
    const actor = this.toActor(req.user);
    await this.qualificationPipeline.transition({
      applicationId: id,
      action: 'RESUBMIT',
      actor,
      reason: merged.reason,
      // expectStatus 省略时默认取动作表 from（REJECTED / WITHDRAWN），此处显式声明更清晰
      expectStatus: ['REJECTED', 'WITHDRAWN'],
      data: {
        reason: merged.reason,
        serviceScopes: merged.serviceScopes,
        regionPath: merged.regionPath,
        regionLabel: merged.regionLabel,
        applicantName: merged.applicantName || null,
        phone: merged.phone || null,
        certType: merged.certType || null,
        certNo: merged.certNo || null,
        certExpire: merged.certLongTerm ? '' : merged.certExpire || null,
        certLongTerm: !!merged.certLongTerm,
        issuer: merged.issuer || null,
        attachments: merged.attachments,
        // 材料正式提交时间刷新：区分「草填」与「已提交待审」，并重投一审待办
        materialSubmittedAt: new Date(),
        // 材料齐全 → 清除 MATERIAL_MISSING 旗标
        riskFlags: (app.riskFlags ?? []).filter((f) => f !== 'MATERIAL_MISSING'),
      },
    });

    // 事务外副作用：重新向辖区代理商投递一审待办（失败不影响重提结果）
    const reDispatched = { id, kind, regionPath: merged.regionPath, regionLabel: merged.regionLabel };
    await this.dispatchFirstReviewTodo(reDispatched, kind).catch((e: any) =>
      console.error(`[qualification] 重提后一审待办投递失败 app=${id}: ${e?.message}`),
    );

    const refreshed = await this.prisma.qualificationApplication.findUnique({ where: { id } });
    return this.qualificationPipeline.assemble(refreshed as any, { sanitize: req.user.role === 'USER' });
  }

  /**
   * T1 副作用：向辖区命中的代理商投递一审待办。
   * 幂等：同一申请只保留一条 QUALIFICATION_FIRST 待办（先清后写）。
   */
  private async dispatchFirstReviewTodo(
    app: { id: string; kind: string; regionPath: string | null; regionLabel?: string | null },
    kind: string,
  ) {
    if (!qualificationCfg.dispatchFirstReviewTodo) return;
    if (kind !== 'provider') return; // 代理商入驻由总台一审，不投辖区待办
    const agentId = await this.qualificationPipeline.resolveAgentId(app.regionPath);
    if (!agentId) return;
    const layer = app.kind === 'agent' ? '代理商' : '服务商';
    await this.prisma.message.deleteMany({
      where: { bizType: 'QUALIFICATION_FIRST', bizId: app.id },
    });
    await this.prisma.message.create({
      data: {
        type: 'NOTICE',
        scope: 'USER',
        recipientId: agentId,
        title: `资格申请一审待办 · ${layer}（${app.regionLabel ?? '—'}）`,
        content: `辖区内有新的资格申请待一审，申请编号 ${app.id.slice(-6).toUpperCase()}。`,
        status: 'PUBLISHED',
        // 系统代投（总台署名）：此前缺该必填字段导致待办投递失败、无对象可 reassign（复核 P7）
        authorRole: 'ADMIN',
        bizType: 'QUALIFICATION_FIRST',
        bizId: app.id,
      } as never,
    });
  }

  /* ══════════════════ 角色降级（DOWNGRADE 隧道，用户自愿发起）══════════════════
   * 对称于 SETTLE：用户从「我的申请」主动发起自愿降级，流程与总台代位发起一致。
   * 三步：发起（冻结）→ 指定接管人 / 转交 Admin → 总台审核（撤销+reassign）。
   */

  /** 我的降级申请列表（仅本人） */
  @Get('downgrades')
  @Roles('USER', 'SERVICE_PROVIDER', 'AGENT')
  @UseGuards(RolesGuard)
  async myDowngrades(@Req() req: ReqUser) {
    return this.downgrade.list({ userId: req.user.id });
  }

  /** 我的降级申请详情（含流转记录），仅本人可见 */
  @Get('downgrades/:id')
  @Roles('USER', 'SERVICE_PROVIDER', 'AGENT')
  @UseGuards(RolesGuard)
  async getMyDowngrade(@Req() req: ReqUser, @Param('id') id: string) {
    const app = await this.downgrade.getById(id);
    if (app.userId !== req.user.id) throw new ForbiddenException('无权查看他人的降级申请');
    return this.downgrade.detail(id);
  }

  /** 发起自愿降级：从当前角色降到任意下层角色，须填写原因与接管方式 */
  @Post('downgrades')
  @Roles('USER', 'SERVICE_PROVIDER', 'AGENT')
  @UseGuards(RolesGuard)
  async createDowngrade(
    @Req() req: ReqUser,
    @Body()
    body: {
      targetRole: string;
      reason: DowngradeReason;
      successorId?: string;
      toAdmin?: boolean;
    },
  ) {
    const id = req.user.id;
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: { role: true, suspendedAt: true },
    });
    if (!user) throw new NotFoundException('账户不存在');
    if (user.suspendedAt) throw new BadRequestException('账户已处于冻结态（可能已有在途降级）');
    // 自愿降级：违纪类（DISCIPLINE）不允许用户自助发起，须由总台执行（防滥用）
    if (body.reason === 'DISCIPLINE') {
      throw new ForbiddenException('违纪类降级须由管理总台执行，不可自助发起');
    }
    return this.downgrade.submit({
      userId: id,
      fromRole: user.role,
      targetRole: String(body.targetRole),
      reason: body.reason,
      successorId: body.successorId ?? null,
      toAdmin: !!body.toAdmin,
      operator: { id: req.user.id, role: (req.user.role as ActorRole) ?? 'USER', name: req.user.realName },
    });
  }

  /** 冻结待审期间，用户可改指定接管人 / 转交 Admin */
  @Post('downgrades/:id/successor')
  @Roles('USER', 'SERVICE_PROVIDER', 'AGENT')
  @UseGuards(RolesGuard)
  async setMyDowngradeSuccessor(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Body() body: { successorId?: string | null; toAdmin?: boolean },
  ) {
    const app = await this.downgrade.getById(id);
    if (app.userId !== req.user.id) throw new ForbiddenException('无权操作他人的降级申请');
    return this.downgrade.setSuccessor(id, { id: req.user.id, role: (req.user.role as ActorRole) ?? 'USER', name: req.user.realName }, body);
  }

  /* ══════════════════ 加入团队申请（JOIN 隧道）══════════════════
   * 与「入驻」（QualificationApplication，会变更 User.role）区分：
   * 加入只建立 OrgStaff 员工关系，申请人身份仍是普通用户。
   * 审批方为**目标团队拥有者**（单人审批），回执经「业务消息」投递。
   */

  /** 团队候选检索：按层次（服务商 / 代理商）+ 区域 + 关键词过滤可加入的团队 */
  @Get('join-targets')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async joinTargets(
    @Query('orgType') orgType?: string,
    @Query('regionId') regionId?: string,
    @Query('keyword') keyword?: string,
  ) {
    const wantRole = orgType === 'AGENT' ? 'AGENT' : 'SERVICE_PROVIDER';
    const rows = await this.prisma.user.findMany({
      where: { role: wantRole, status: 'ACTIVE' },
      select: {
        id: true,
        nickname: true,
        realName: true,
        phone: true,
        regionPath: true,
        providerStatus: true,
        region: { select: { name: true } },
      },
      take: 200,
    });

    // 区域过滤：选中区域的 regionPath 前缀与被检索团队互相包含其一都算命中
    // （团队档案可能只登记到市 / 省级，而用户选择了区县，反之亦然）
    let rp: string | null = null;
    if (regionId) {
      const r = await this.prisma.region.findUnique({
        where: { id: regionId },
        select: { regionPath: true },
      });
      rp = r?.regionPath ?? null;
    }
    const kw = (keyword ?? '').toString().trim();

    return rows
      .filter((u) => {
        if (rp) {
          const up = u.regionPath ?? '';
          if (!up) return false;
          if (!(up.startsWith(rp) || rp.startsWith(up))) return false;
        }
        if (kw) {
          const name = u.realName || u.nickname || '';
          if (!name.includes(kw) && !(u.phone ?? '').includes(kw)) return false;
        }
        return true;
      })
      .map((u) => ({
        id: u.id,
        name: u.realName || u.nickname || '未命名团队',
        phone: u.phone ? `${u.phone.slice(0, 3)}****${u.phone.slice(-4)}` : null,
        regionLabel: u.region?.name ?? null,
        regionPath: u.regionPath,
      }));
  }

  /** 提交加入申请 */
  @Post('join-applications')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async createJoinApplication(
    @Req() req: ReqUser,
    @Body()
    body: {
      userId?: string;
      orgType?: string;
      orgId?: string;
      regionPath?: string;
      regionLabel?: string;
      reason?: string;
    },
  ) {
    const id = await this.resolveUserId(body.userId, req.user);
    const target = await this.resolveTarget(id, req.user);
    // 允许普通用户与已认证服务商 / 代理商发起「加入团队」申请（如服务商加入代理商团队）。
    // 管理总台（CONSOLE）为平台自有虚拟团队，orgId 固定 'console'（非真实 User 记录），
    // 普通用户可直接申请加入总台团队；ADMIN 为平台运营角色，不以个人身份加入团队，故仍拒绝。
    if (target.role === 'ADMIN') {
      throw new BadRequestException('当前身份不支持加入团队');
    }

    let orgType: 'PROVIDER' | 'AGENT' | 'CONSOLE';
    if (body.orgType === 'AGENT') {
      orgType = 'AGENT';
    } else if (body.orgType === 'CONSOLE') {
      orgType = 'CONSOLE';
    } else {
      orgType = 'PROVIDER';
    }

    let orgId: string;
    if (orgType === 'CONSOLE') {
      // 管理总台为虚拟组织：固定 orgId = 'console'，跳过「目标须为真实 User」校验
      orgId = 'console';
    } else {
      orgId = (body.orgId ?? '').toString().trim();
      if (!orgId) throw new BadRequestException('请选择要加入的团队');

      const org = await this.prisma.user.findUnique({
        where: { id: orgId },
        select: { id: true, role: true, status: true },
      });
      if (!org) throw new NotFoundException('目标团队不存在');
      if (org.role !== (orgType === 'AGENT' ? 'AGENT' : 'SERVICE_PROVIDER')) {
        throw new BadRequestException('目标团队与所选层次不匹配');
      }
      if (org.status !== 'ACTIVE') throw new BadRequestException('该团队暂不接受新成员');
    }

    // 🔴 单团队约束（入团改造 D-01）：一个账号全局至多一条有效成员关系。
    //    已有 ACTIVE/PENDING 成员身份则不得再发起入团申请（历史 EXITED/DISABLED 不阻断，允许重新入团）。
    const activeMembership = await this.prisma.orgStaff.findFirst({
      where: { userId: id, accountStatus: { in: ['ACTIVE', 'PENDING'] } },
      select: { orgId: true },
    });
    if (activeMembership) {
      throw new BadRequestException('你已加入团队，退出当前团队后才能申请加入其他团队');
    }

    const existed = await this.prisma.orgStaff.findFirst({
      where: { orgType, orgId, userId: id },
      select: { id: true },
    });
    if (existed) throw new BadRequestException('你已是该团队成员');

    const reason = String(body.reason ?? '').trim();
    if (!reason) throw new BadRequestException('请填写申请说明');
    // 冻结闸门（复核 P6 §4.2.3）：降级冻结期禁止发起新的加入团队申请
    await this.downgrade.assertNotSuspended(id);

    const dup = await this.prisma.teamJoinApplication.findFirst({
      where: { userId: id, orgType, orgId, status: 'PENDING' },
    });
    // 与列表接口同口径装饰（补业务编号 / 团队名）：新建回执即可展示单号，
    // 与「原单编辑重提」回执结构一致，避免两端对同一单据的回执字段不一致。
    if (dup) return { ...(await this.decorateJoin(dup)), duplicated: true };

    const created = await this.prisma.teamJoinApplication.create({
      data: {
        userId: id,
        orgType,
        orgId,
        // 管理总台为全球唯一的全域管理员（虚拟团队），不依赖辖区：即使前端残留区域值也不落库
        regionPath: orgType === 'CONSOLE' ? null : body.regionPath ?? null,
        regionLabel: orgType === 'CONSOLE' ? null : body.regionLabel ?? null,
        reason,
      },
    });

    // U5 收编统一管线：写入 INIT→PENDING 流转留痕（与资格申请 SUBMIT 同口径）。
    // 留痕失败不应阻断建单（建单本身成功），仅告警——留痕为可追溯性增强，非关键路径。
    try {
      await this.teamJoinPipeline.submit(created.id, {
        id,
        role: target.role as ActorRole,
        name: target.realName || target.nickname || (target.phone ? maskPhone(target.phone) : null),
      });
    } catch (e) {
      console.warn(`JOIN_SUBMIT 留痕失败 app=${created.id}：${(e as Error)?.message ?? e}`);
    }
    return this.decorateJoin(created);
  }

  /** 我的加入申请（含团队名 + 拒绝详情 + 业务编号） */
  @Get('join-applications')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async myJoinApplications(@Req() req: ReqUser, @Query('userId') userId?: string) {
    const id = await this.resolveUserId(userId, req.user);
    const items = await this.prisma.teamJoinApplication.findMany({
      where: { userId: id },
      orderBy: { createdAt: 'desc' },
    });
    const orgIds = Array.from(new Set(items.map((i) => i.orgId)));
    const orgs = await this.prisma.user.findMany({
      where: { id: { in: orgIds } },
      select: { id: true, nickname: true, realName: true, phone: true },
    });
    const map = new Map(orgs.map((o) => [o.id, o]));
    return items.map((it) => {
      const o = map.get(it.orgId);
      return {
        ...it,
        code: joinAppCode(it.createdAt, it.id),
        orgName: o ? o.realName || o.nickname || `${(o.phone ?? '').slice(0, 3)}****${(o.phone ?? '').slice(-4)}` : '未知团队',
      };
    });
  }

  /**
   * 撤回资格申请（本人自助 / 上层代位）。
   *
   * 撤回窗口（两级守卫）：
   *  ① 状态必须是 FIRST_PENDING（待上层处理）。FIRST_PASSED（一审已通过）、FINAL_PENDING、
   *     APPROVED / REJECTED 均不可撤 —— 上层已作出裁定或已进入终审，申请人不得单方推翻。
   *  ② 当前轮次内不存在上层审理动作（一审 / 终审的通过·驳回·打回）。
   *
   * 撤回后的目标状态 = WITHDRAWN（软终态，保留单据与全部留痕，不物理删除），
   * 且该单不再出现在上层列表（见 `qualificationPipeline.upperVisibleWhere()`）。
   */
  @Delete('qualifications/:id')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async withdrawQualification(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Query('userId') userId?: string,
  ) {
    const uid = await this.resolveUserId(userId, req.user);
    const cur = await this.prisma.qualificationApplication.findFirst({ where: { id, userId: uid } });
    if (!cur) throw new NotFoundException('申请不存在或无权操作');
    if (cur.status === 'WITHDRAWN') throw new BadRequestException('该申请已撤回，无需重复操作');
    if (cur.status !== 'FIRST_PENDING') {
      throw new BadRequestException(
        cur.status === 'FIRST_PASSED'
          ? '该申请已被审批人处理（一审已通过），不可撤回'
          : '仅「待处理」阶段的申请可撤回，当前状态不可撤回',
      );
    }
    // 二级守卫：本轮已被上层审理过（含「重提后上层再次审理」）→ 不可撤
    const handledByUpper = await this.qualificationPipeline.upperHandledInCurrentCycle(id);
    if (handledByUpper) {
      throw new BadRequestException('该申请已被审批人处理，不可撤回');
    }
    const actor = this.toActor(req.user);
    // 幂等键随「重提」轮次自增：重提后再次撤回不应被旧一键静默丢弃
    const reviewCycle = await this.prisma.qualificationTransition.count({
      where: { applicationId: id, action: 'RESUBMIT' },
    });
    // 软删除（原为物理 delete）：保留申请历史与审计留痕，与 JOIN 隧道 WITHDRAWN 语义一致，
    // 同时支撑「驳回后重新提交」的历史溯源（resubmitOfId）。
    // 走管线：保证「状态更新 + 流转留痕」同事务，并自带并发守卫。
    const outcome = await this.qualificationPipeline.transition({
      applicationId: id,
      action: 'WITHDRAW',
      actor,
      reason: actor.role === 'USER' ? '申请人自助撤回' : `由 ${actor.role} 代操作撤回`,
      expectStatus: ['FIRST_PENDING'],
      toStatus: 'WITHDRAWN',
      idempotencyKey: `WITHDRAW:${id}:c${reviewCycle}`,
    });
    // 与 JOIN 隧道同口径的落库核实：管线幂等短路命中时仍可能未改状态，
    // 不核实就回 ok 会让「提示已撤回但状态未变」静默通过（JOIN 隧道曾因此漏修）。
    const afterWithdraw = await this.prisma.qualificationApplication.findUnique({ where: { id } });
    if (afterWithdraw?.status !== 'WITHDRAWN') {
      throw new ConflictException('撤回未生效，请刷新后重试');
    }
    await this.audit.log({
      actor: req.user,
      action: 'QUALIFICATION_WITHDRAWN',
      targetType: 'QUALIFICATION_APPLICATION',
      targetId: id,
      after: { status: 'WITHDRAWN' },
    });
    // 撤回后消解一审待办（该单已终止，待办不应留在代理商收件箱）
    await this.prisma.message
      .deleteMany({ where: { bizType: 'QUALIFICATION_FIRST', bizId: id } })
      .catch(() => undefined);
    return {
      ok: true,
      transitionId: outcome.transitionId,
      duplicated: outcome.duplicated,
      status: 'WITHDRAWN',
      /** 未被上层处理过即撤回 → 上层列表不可见；已被处理过的仍保留可见（审批留痕） */
      hiddenFromUpper: !handledByUpper,
    };
  }

  /**
   * 加入申请单条详情 —— 供「原单编辑重提」回填表单，同时供列表「查看进度」展开区展示状态机。
   *
   * 与入驻隧道 `GET /user/qualifications/:id`（`pipeline.assemble()`）返回**同构**响应体：
   *   `progress` / `stages` / `stageChecks` / `transitions`。
   *
   * 差异说明（前端据此走降级展示，不是另建状态机）：
   *   · JOIN 隧道只有「提交 → 团队接收 → 结果」三态，**没有五步管线** → `progress = null`、
   *     `stageChecks = []`（前端对缺失进度与阶段校验给出空状态提示）；
   *   · JOIN 无 `QualificationTransition` 流转表 → `transitions` 由本记录自身的审计字段
   *     （`createdAt` / `reviewedAt` / `reviewerId` / `reviewNote` / `updatedAt`）装配，
   *     结构与 `TransitionRecord` 完全一致，可直接交给 `TransitionTimeline` 渲染。
   */
  @Get('join-applications/:id')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async joinApplicationDetail(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Query('userId') userId?: string,
  ) {
    const uid = await this.resolveUserId(userId, req.user);
    const it = await this.prisma.teamJoinApplication.findFirst({ where: { id, userId: uid } });
    if (!it) throw new NotFoundException('申请不存在或无权操作');
    const decorated = await this.decorateJoin(it);
    return { ...decorated, progress: null, stages: [], stageChecks: [], transitions: await this.buildJoinTimeline(it, decorated.orgName) };
  }

  /**
   * JOIN 隧道流转留痕装配 —— 复用 `TransitionRecord` 结构（非另建状态机）。
   * 收编统一管线（U5）后，数据来源改为 `teamJoinTransition` 真实流转记录
   * （create 后 submit / staff.accept / staff.reject / 用户 withdraw / 用户 resubmit 各写一条），
   * 与资格申请 `QualificationTransition` 同源，前端 `TransitionTimeline` 直接渲染，无需手工装配。
   */
  private async buildJoinTimeline(it: any, _orgName: string): Promise<TransitionRecord[]> {
    const rows = await this.prisma.teamJoinTransition.findMany({
      where: { applicationId: it.id },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((tr) => ({
      id: tr.id,
      applicationId: tr.applicationId,
      fromStatus: tr.fromStatus,
      toStatus: tr.toStatus,
      action: tr.action,
      actorId: tr.actorId,
      actorRole: tr.actorRole as ActorRole,
      actorName: tr.actorName ?? null,
      reason: tr.reason ?? null,
      // 申请说明 / 特长自述：随「提交 / 重新提交」流转展示（JOIN_SUBMIT / JOIN_RESUBMIT）
      applyContent:
        tr.action === 'JOIN_SUBMIT' || tr.action === 'JOIN_RESUBMIT' ? (it.reason ?? null) : null,
      snapshot: (tr.snapshot as Record<string, unknown> | null) ?? null,
      createdAt: tr.createdAt.toISOString(),
    }));
  }

  /**
   * 加入申请「编辑原申请内容并重新提交」（就地重提，沿用原单号，不新建）。
   *
   * 可编辑状态（与 SETTLE 隧道 `/qualifications/:id/resubmit` 同口径）：
   *  ① WITHDRAWN —— 用户已提交但上层未处理即主动撤回；若不给编辑入口，业务直接卡死
   *  ② REJECTED  —— 上层驳回并给出意见，申请人依意见修改后再次提交
   * 其余状态（PENDING 待接收 / APPROVED 已接收）→ 400，与前端按钮置灰口径一致。
   */
  @Post('join-applications/:id/resubmit')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async resubmitJoinApplication(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Query('userId') userId?: string,
    @Body()
    body?: {
      userId?: string;
      orgType?: string;
      orgId?: string;
      regionPath?: string;
      regionLabel?: string;
      reason?: string;
    },
  ) {
    const uid = await this.resolveUserId(body?.userId ?? userId, req.user);
    // 🔴 2026-11-13 第九轮：本端点是**就地重提历史单**，不得套用新建语义的「当前角色须为
    //    普通用户」门槛。申请人角色可能已升级（USER → SERVICE_PROVIDER，例如服务商阿迪力
    //    名下的 JA-20261028-73LT），旧检查会让运营端侧账号的历史单永远无法编辑重提。
    //    安全性由三层守卫保证：归属 findFirst({id, userId}) + 仅 WITHDRAWN/REJECTED 状态 +
    //    目标团队存在 / 层次匹配 / 在途去重；不存在借重提端点新建申请的路径。
    //    resolveTarget 仍保留（辖区 / 可见性校验），只是不再读取其 role 做业务拦截。
    await this.resolveTarget(uid, req.user);
    const cur = await this.prisma.teamJoinApplication.findFirst({ where: { id, userId: uid } });
    if (!cur) throw new NotFoundException('申请不存在或无权操作');
    if (!['WITHDRAWN', 'REJECTED'].includes(cur.status)) {
      throw new BadRequestException('仅「已驳回 / 已撤回」的申请可编辑并重新提交');
    }

    // 局部更新：未传的字段沿用原单值（前端表单本就预填原值，此处兜底防清空）
    // 🔴 2026-11-18 第十六轮：CONSOLE 必须显式可解析。旧写法只有 AGENT / PROVIDER 两个分支，
    //    CONSOLE 会回落到 cur.orgType（历史单恰好是 CONSOLE 时才侥幸正确），但下方仍按
    //    「目标必须是真实 User」校验 orgId='console' ⇒ 必然 404「目标团队不存在」，
    //    导致「加入管理总台」被驳回后就地重提永远失败。与新建端点保持同一套虚拟团队语义。
    // 原单为管理总台时锁死 CONSOLE：就地重提只改「内容」，不得改写目标团队类型；
    // 同时兜住旧版运营端表单把 CONSOLE 回落成 PROVIDER + orgId='console' 的错误 payload
    const orgType =
      cur.orgType === 'CONSOLE'
        ? 'CONSOLE'
        : body?.orgType === 'AGENT'
          ? 'AGENT'
          : body?.orgType === 'CONSOLE'
            ? 'CONSOLE'
            : body?.orgType === 'PROVIDER'
              ? 'PROVIDER'
              : cur.orgType;
    const reason = body?.reason != null ? String(body.reason).trim() : cur.reason;
    if (!reason) throw new BadRequestException('请填写申请说明');

    /** 管理总台 = 平台自有虚拟团队，orgId 固定 'console'（非真实 User 记录）。
     *  与 createJoinApplication 同口径：跳过「目标须为真实 User / 层次匹配 / ACTIVE」校验。 */
    const isConsole = orgType === 'CONSOLE';
    let orgId: string;
    if (isConsole) {
      orgId = 'console';
    } else {
      orgId = (body?.orgId ?? '').toString().trim() || cur.orgId;
      const org = await this.prisma.user.findUnique({
        where: { id: orgId },
        select: { id: true, role: true, status: true },
      });
      if (!org) throw new NotFoundException('目标团队不存在');
      if (org.role !== (orgType === 'AGENT' ? 'AGENT' : 'SERVICE_PROVIDER')) {
        throw new BadRequestException('目标团队与所选层次不匹配');
      }
      if (org.status !== 'ACTIVE') throw new BadRequestException('该团队暂不接受新成员');
    }

    const existed = await this.prisma.orgStaff.findFirst({
      where: { orgType, orgId, userId: uid },
      select: { id: true },
    });
    if (existed) throw new BadRequestException('你已是该团队成员');

    // 同一团队已有在途申请 → 幂等复用，避免重复单（与新建接口同口径）
    const dup = await this.prisma.teamJoinApplication.findFirst({
      where: { userId: uid, orgType, orgId, status: 'PENDING', id: { not: id } },
    });
    if (dup) return { ...(await this.decorateJoin(dup)), duplicated: true };

    // U5 收编统一管线：重提经 TeamJoinPipelineService.transition（条件更新 + 留痕 + 幂等键）。
    // 幂等键带轮次 c{n}：每轮重提独立计数，避免与历史轮次撞键被误判为重复提交。
    // 管理总台不依赖辖区：重提历史单时一并清掉旧版本残留的 regionPath / regionLabel
    const regionPath = isConsole
      ? null
      : body?.regionPath !== undefined
        ? body.regionPath ?? null
        : cur.regionPath;
    const regionLabel = isConsole
      ? null
      : body?.regionLabel !== undefined
        ? body.regionLabel ?? null
        : cur.regionLabel;
    const cycle = await this.teamJoinPipeline.countTransitions(id, 'JOIN_RESUBMIT');
    const actor = this.toActor(req.user);
    try {
      await this.teamJoinPipeline.transition({
        applicationId: id,
        action: 'JOIN_RESUBMIT',
        actor,
        expectStatus: ['WITHDRAWN', 'REJECTED'],
        toStatus: 'PENDING',
        data: {
          orgType,
          orgId,
          regionPath,
          regionLabel,
          reason,
          status: 'PENDING',
          // 新一轮提交：清空上一轮的审批意见与审批人，避免旧意见在新一轮误导上层与申请人
          reviewNote: null,
          reviewerId: null,
          reviewedAt: null,
        },
        idempotencyKey: `JOIN_RESUBMIT:${id}:c${cycle}`,
      });
    } catch (e) {
      // 并发双审 / 重复点击导致状态已不在 WITHDRAWN|REJECTED（已被改）→ 视为已重提成功，返回当前态
      if (e instanceof ConflictException) {
        const cur2 = await this.prisma.teamJoinApplication.findFirst({ where: { id, userId: uid } });
        if (cur2) return { ...(await this.decorateJoin(cur2)), duplicated: false };
      }
      throw e;
    }
    const updated = await this.prisma.teamJoinApplication.findFirst({ where: { id, userId: uid } });
    if (!updated) throw new NotFoundException('申请不存在或无权操作');
    await this.audit.log({
      actor: req.user,
      action: 'JOIN_APPLICATION_RESUBMIT',
      targetType: 'TEAM_JOIN_APPLICATION',
      targetId: id,
      after: { status: 'PENDING', from: cur.status },
    });
    return { ...(await this.decorateJoin(updated)), duplicated: false };
  }

  /** 加入申请装饰：业务编号 + 团队名（与列表接口 `myJoinApplications` 同口径） */
  private async decorateJoin(it: any) {
    let orgName: string;
    if (it.orgType === 'CONSOLE') {
      orgName = '管理总台';
    } else {
      const o = await this.prisma.user.findUnique({
        where: { id: it.orgId },
        select: { realName: true, nickname: true, phone: true },
      });
      orgName = o
        ? o.realName || o.nickname || `${(o.phone ?? '').slice(0, 3)}****${(o.phone ?? '').slice(-4)}`
        : '未知团队';
    }
    const d = new Date(it.createdAt);
    const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    return {
      ...it,
      code: `JA-${ymd}-${(it.id || '').slice(-4).toUpperCase()}`,
      orgName,
    };
  }

  /** 撤回（仅 PENDING 可撤） */
  @Delete('join-applications/:id')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async withdrawJoinApplication(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Query('userId') userId?: string,
  ) {
    const uid = await this.resolveUserId(userId, req.user);
    const cur = await this.prisma.teamJoinApplication.findFirst({ where: { id, userId: uid } });
    if (!cur) throw new NotFoundException('申请不存在或无权操作');
    if (cur.status !== 'PENDING') throw new BadRequestException('已处理的申请不可撤回');
    // 幂等键随「重提」轮次自增 —— 与 SETTLE 隧道 `WITHDRAW:${id}:c${reviewCycle}` 同口径。
    // 缺陷修复：原固定键 `JOIN_WITHDRAW:${id}` 在「撤回 → 编辑并重新提交(沿用原单号) → 再次撤回」
    // 时会命中上一轮留痕，transition() 幂等短路直接返回、跳过条件更新，
    // 导致接口返回 ok:true 但记录仍停在 PENDING「已提交」（静默失败）。
    // 历史固定键遗留数据与带轮次的新键不冲突，存量单无需清洗即可正常撤回。
    const cycle = await this.teamJoinPipeline.countTransitions(id, 'JOIN_RESUBMIT');
    // U5 收编统一管线：撤回经 TeamJoinPipelineService.transition（条件更新 + 留痕 + 幂等键），
    // 与资格申请 WITHDRAW 同口径；并发撤回由唯一索引 + 条件更新兜底，幂等键防重复留痕。
    const outcome = await this.teamJoinPipeline.transition({
      applicationId: id,
      action: 'JOIN_WITHDRAW',
      actor: this.toActor(req.user),
      expectStatus: ['PENDING'],
      toStatus: 'WITHDRAWN',
      idempotencyKey: `JOIN_WITHDRAW:${id}:c${cycle}`,
    });
    // 后置落库校验：幂等短路 / 并发竞态都可能让管线「成功返回」却未真正改状态，
    // 必须核实结果再回 ok，避免再次出现「提示已撤回、状态仍为已提交」而用户无从察觉。
    const after = await this.prisma.teamJoinApplication.findUnique({ where: { id } });
    if (after?.status !== 'WITHDRAWN') {
      throw new ConflictException('撤回未生效，请刷新后重试');
    }
    return { ok: true, transitionId: outcome.transitionId, duplicated: outcome.duplicated, status: 'WITHDRAWN' };
  }

  /**
   * 资格申请审核（总台 ADMIN）—— 管线收敛后的**唯一**审批入口。
   *
   * 兼容矩阵（旧入参长期可用）：
   *  - `{pass:true,  final:true }` → `decision:'PASS'`（T10 终审通过）
   *  - `{pass:false, final:true }` → `decision:'REJECT'`（T11 终审驳回）
   *  - `{pass:true,  final:false}` → `decision:'FIRST_PASS'`（T2/T7 一审通过）
   *  - `{pass:false, final:false}` → `decision:'FIRST_REJECT'`（T3/T6 一审驳回）
   *  - `{decision:'RETURN'}`      → T12 终审打回补料（新增，原因必填）
   *
   * 改造要点：
   *  ① 状态写入全部经 `pipeline.transition`（条件更新防并发 + 同事务留痕 + 幂等键）；
   *  ② 终审通过后的资格落地交给 `QualificationSettleService`（事务打包 + 失败补偿 + 幂等重试）；
   *  ③ 通知与待办消解失败不再阻断审批结果（只记错误日志），避免「审批成功但响应 500」。
   */
  @Post('qualifications/:id/review')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  async reviewQualification(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Body()
    body: {
      /** 【兼容】旧入参：是否通过 */
      pass?: boolean;
      /** 【兼容】旧入参：true=终审，false=一审 */
      final?: boolean;
      /** 【新】裁定：PASS 终审通过 / REJECT 终审驳回 / RETURN 打回补料 / FIRST_PASS / FIRST_REJECT */
      decision?: 'PASS' | 'REJECT' | 'RETURN' | 'FIRST_PASS' | 'FIRST_REJECT';
      note?: string;
      /** 终审通过时可纠正的申请方材料（如证件号笔误），仅合并非空字段 */
      corrections?: {
        applicantName?: string;
        phone?: string;
        certType?: string;
        certNo?: string;
        certExpire?: string;
        certLongTerm?: boolean;
        issuer?: string;
        attachments?: string[];
      };
    },
  ) {
    const app = await this.prisma.qualificationApplication.findUnique({ where: { id } });
    if (!app) throw new NotFoundException('申请不存在');
    const note = (body.note ?? '').toString().trim() || null;
    // 兼容：新 decision 优先，缺省用 legacyDecision(pass, final) 映射
    const decision = body.decision ?? legacyDecision(!!body.pass, body.final);
    if (!['PASS', 'REJECT', 'RETURN', 'FIRST_PASS', 'FIRST_REJECT'].includes(decision)) {
      throw new BadRequestException(`不支持的裁定：${decision}`);
    }
    // 驳回 / 打回原因必填：无原因的驳回等于让用户无从整改，也无法在审计中追溯判定依据。
    if ((decision === 'REJECT' || decision === 'FIRST_REJECT' || decision === 'RETURN') && !note) {
      throw new BadRequestException(
        decision === 'RETURN' ? '请填写打回原因（整改要求）' : '请填写驳回原因',
      );
    }
    if (note && note.length > qualificationCfg.maxNoteLength) {
      throw new BadRequestException(`审核意见不得超过 ${qualificationCfg.maxNoteLength} 字`);
    }

    const actor = this.toActor(req.user);
    const isFinal = decision === 'PASS' || decision === 'REJECT' || decision === 'RETURN';

    // 代理商终审前置校验（M2 / P-F）：辖区唯一性。
    // 必须在写入申请状态**之前**拦截，否则会出现「申请已 APPROVED 但身份未落地」的不一致。
    if (decision === 'PASS' && app.kind === 'agent' && app.regionPath) {
      const conflict = await this.qualificationPipeline.findRegionConflict(app.regionPath, app.userId);
      if (conflict) {
        throw new BadRequestException(
          `代理辖区与既有代理商重叠（${conflict.regionPath}），同一辖区仅允许一个代理商`,
        );
      }
    }
    // 终审守卫：仅 FINAL_PENDING 可终审（现状无守卫，可对任意状态单「终审通过」）
    if (isFinal && app.status !== 'FINAL_PENDING') {
      throw new BadRequestException(
        `当前申请状态（${statusMeta(app.status).label}）不可终审，仅待终审可执行`,
      );
    }

    // —— 流转参数装配 ——
    const actionMap = {
      PASS: 'FINAL_REVIEW_PASS',
      REJECT: 'FINAL_REVIEW_REJECT',
      RETURN: 'FINAL_REVIEW_RETURN',
      FIRST_PASS: 'FIRST_REVIEW_PASS',
      FIRST_REJECT: 'FIRST_REVIEW_REJECT',
    } as const;
    const toMap = {
      PASS: 'APPROVED',
      REJECT: 'REJECTED',
      RETURN: 'FIRST_PASSED',
      FIRST_PASS: 'FIRST_PASSED',
      FIRST_REJECT: 'REJECTED',
    } as const;
    const action = actionMap[decision];
    const toStatus = toMap[decision];

    // 终审通过时可纠正申请方材料（审核人在只读详情页点「审核」后编辑的字段）
    const corr = decision === 'PASS' ? body.corrections : undefined;
    const correctedFields: Record<string, unknown> = {};
    if (corr) {
      if (corr.applicantName?.trim()) correctedFields.applicantName = corr.applicantName.trim();
      if (corr.phone?.trim()) correctedFields.phone = corr.phone.trim();
      if (corr.certType) correctedFields.certType = corr.certType;
      if (corr.certNo?.trim()) correctedFields.certNo = corr.certNo.trim();
      if (corr.certLongTerm !== undefined) correctedFields.certLongTerm = !!corr.certLongTerm;
      if (corr.certExpire !== undefined) correctedFields.certExpire = corr.certExpire || null;
      if (corr.issuer !== undefined) correctedFields.issuer = corr.issuer?.trim() || null;
      if (Array.isArray(corr.attachments)) correctedFields.attachments = corr.attachments;
    }

    // —— 状态流转（条件更新 + 同事务留痕 + 幂等键防重复裁定）——
    // 幂等键随「重提」轮次自增：被驳回/撤回后重提会进入新一轮终审，旧裁定幂等键不可跨轮复用，
    // 否则重提后的再次裁定会被静默丢弃（状态机卡死）。
    const reviewCycle = await this.prisma.qualificationTransition.count({
      where: { applicationId: id, action: 'RESUBMIT' },
    });
    const outcome = await this.qualificationPipeline.transition({
      applicationId: id,
      action,
      actor,
      reason: note,
      toStatus,
      data: {
        reviewNote: note,
        ...correctedFields,
        ...(isFinal
          ? { finalReviewedById: req.user.id, finalReviewedAt: new Date() }
          : { firstReviewedById: req.user.id, firstReviewedAt: new Date() }),
      },
      // 幂等键含裁定与申请单+重提轮次：同一单被驳回/撤回后重提进入新一轮终审，旧一键不可跨轮复用
      idempotencyKey: `${action}:${id}:c${reviewCycle}`,
    });

    // 审计留痕（与 transition 互补：AuditLog 面向管理侧操作审计）
    await this.prisma.auditLog
      .create({
        data: {
          actorId: req.user.id,
          action: isFinal ? 'ADMIN_QUALIFICATION_FINAL_REVIEW' : 'ADMIN_QUALIFICATION_FIRST_REVIEW',
          targetType: 'QUALIFICATION_APPLICATION',
          targetId: id,
          reason: note,
          after: { status: toStatus, decision },
        },
      })
      .catch((e: any) => console.error(`[qualification] 审计留痕失败 app=${id}: ${e?.message}`));

    // —— T10 资格落地（独立事务，失败自动补偿为 FAILED，可重试）——
    let settleResult: Awaited<ReturnType<QualificationSettleService['settle']>> | null = null;
    if (decision === 'PASS') {
      settleResult = await this.qualificationSettle.settle(id, actor, {
        strict: qualificationCfg.settleStrategy === 'ROLLBACK',
        reason: '终审通过，执行资格落地',
      });
    }

    // —— 结果通知与待办消解（失败不阻断审批结果）——
    await this.notifyQualificationResult(id, app.userId, app.kind, action, note).catch((e: any) =>
      console.error(`[qualification] 审核回执投递失败 app=${id}: ${e?.message}`),
    );
    if (isFinal) {
      // 终审已处理 → 消解总台待办与一审待办，避免收件箱遗留可操作项
      await this.prisma.message
        .deleteMany({ where: { bizId: id, bizType: { in: ['QUALIFICATION', 'QUALIFICATION_FIRST'] } } })
        .catch(() => undefined);
    }

    const updated = await this.prisma.qualificationApplication.findUnique({ where: { id } });
    const assembled = await this.qualificationPipeline.assemble(updated!);
    return {
      ...assembled,
      duplicated: outcome.duplicated,
      settle: settleResult
        ? { status: settleResult.settleStatus, executed: settleResult.executed, steps: settleResult.steps, error: settleResult.error ?? null }
        : null,
    };
  }

  /** 落地重试（T13）：ADMIN 在详情页对 settleStatus=FAILED 的单据重放落地步骤 */
  @Post('qualifications/:id/settle-retry')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  async retrySettle(@Req() req: ReqUser, @Param('id') id: string) {
    const outcome = await this.qualificationSettle.retry(id, this.toActor(req.user));
    const updated = await this.prisma.qualificationApplication.findUnique({ where: { id } });
    return { ...(await this.qualificationPipeline.assemble(updated!)), settle: outcome };
  }

  /**
   * 入驻审核回执：以「指定接收人」消息投递（MessageScope=USER），
   * 与 JOIN 隧道 notifyJoinResult 同口径，用户在 web 端「业务消息」可见。
   *
   * 改造：从「按目标状态映射文案」改为「按流转动作映射」。
   * 原实现把 T12 打回（→FIRST_PASSED）误报成「资格初审通过」，申请人会一头雾水；
   * 按 action 区分后，打回与一审通过各有各的文案与整改说明。
   */
  private async notifyQualificationResult(
    applicationId: string,
    userId: string,
    kind: string,
    action: string,
    note: string | null,
  ) {
    const code = applicationId.slice(-6).toUpperCase();
    const t = composeResultNotice(kind, action, note, code);
    if (!t) return; // 撤回 / 催办等不向申请人发回执
    await this.prisma.message.create({
      data: {
        type: 'NOTICE',
        scope: 'USER',
        title: t.title,
        content: t.content,
        status: 'PUBLISHED',
        authorRole: 'ADMIN',
        recipientId: userId,
        bizId: applicationId,
      },
    });
    // 通知留痕：运营端据此显示「已通知」，便于确认申请人是否真的收到回执
    await this.prisma.qualificationApplication.update({
      where: { id: applicationId },
      data: { notifiedAt: new Date() },
    });
  }

  /**
   * 填写 / 补充资料（T4 / T5）。
   *
   * 改造要点：
   *  ① **修复缺陷**：原实现不落 `materialSubmittedAt`，导致无法区分「草填」与「已正式提交」；
   *     现每次 MATERIAL_SUBMIT 都刷新该字段；
   *  ② 新增 `confirmOnly`：材料已齐全时无需重填，直接确认进入终审（幂等免重填）；
   *  ③ 走管线：状态变更与流转留痕同事务，并落 MATERIAL 关的逐项校验结果；
   *  ④ 终审待办投递幂等（先清后写），避免重复补料产生多条待办。
   */
  @Post('qualifications/:id/fill')
  @Roles('ADMIN', 'AGENT', 'SERVICE_PROVIDER', 'USER')
  @UseGuards(RolesGuard)
  async fillQualification(
    @Req() req: ReqUser,
    @Param('id') id: string,
    @Body()
    body: {
      userId?: string;
      applicantName?: string;
      phone?: string;
      certType?: string;
      certNo?: string;
      certExpire?: string;
      certLongTerm?: boolean;
      issuer?: string;
      attachments?: string[];
      /** 材料已齐全时传 true：免重填，直接确认提交终审 */
      confirmOnly?: boolean;
    },
  ) {
    const uid = await this.resolveUserId(body.userId, req.user);
    await this.resolveTarget(uid, req.user);
    const app = await this.prisma.qualificationApplication.findUnique({ where: { id } });
    if (!app || app.userId !== uid) throw new NotFoundException('申请不存在');
    // M3：材料提交前移 —— 允许在代理商一审之前（FIRST_PENDING）提交真实资质，
    // 让第一闸口审的是真材料而非空壳；仍兼容原「一审通过后补填」流程。
    if (!['FIRST_PENDING', 'FIRST_PASSED'].includes(app.status)) {
      throw new BadRequestException('当前阶段不可填写资料');
    }

    const confirmOnly = !!body.confirmOnly;
    // confirmOnly：沿用库内已有材料（免重填），仅要求材料已齐全
    const merged = confirmOnly
      ? {
          applicantName: app.applicantName ?? undefined,
          phone: app.phone ?? undefined,
          certType: app.certType ?? undefined,
          certNo: app.certNo ?? undefined,
          certExpire: app.certExpire ?? undefined,
          certLongTerm: app.certLongTerm ?? false,
          issuer: app.issuer ?? undefined,
          attachments: app.attachments ?? [],
        }
      : {
          applicantName: body.applicantName,
          phone: body.phone,
          certType: body.certType,
          certNo: body.certNo,
          certExpire: body.certExpire,
          certLongTerm: !!body.certLongTerm,
          issuer: body.issuer,
          attachments: body.attachments ?? [],
        };

    // 字段级校验（非 confirmOnly 时保持原有逐项报错，避免前端文案回归）
    if (!confirmOnly) {
      if (!merged.applicantName?.trim()) throw new BadRequestException('请填写申请方名称');
      if (!/^\d{11}$/.test(String(merged.phone ?? ''))) throw new BadRequestException('请填写 11 位手机号');
      if (!merged.certNo?.trim()) throw new BadRequestException('请填写证件编号');
      if (!merged.certLongTerm && !merged.certExpire)
        throw new BadRequestException('请选择有效期或勾选长期有效');
    }
    // 统一走共享内核的材料六项校验（双端口径一致）
    const mat = this.qualificationPipeline.checkMaterials(merged);
    if (!mat.complete) {
      throw new BadRequestException(`资料不完整，请补充：${mat.missing.join('、')}`);
    }

    const enteredFinal = app.status === 'FIRST_PASSED';
    const actor = this.toActor(req.user);
    await this.qualificationPipeline.transition({
      applicationId: id,
      action: 'MATERIAL_SUBMIT',
      actor,
      reason: confirmOnly ? '确认材料并进入终审' : '补充资质材料',
      ...(enteredFinal ? { toStatus: 'FINAL_PENDING' as const } : {}),
      data: {
        applicantName: merged.applicantName ?? null,
        phone: merged.phone ?? null,
        certType: merged.certType ?? null,
        certNo: merged.certNo ?? null,
        certExpire: merged.certExpire ?? null,
        certLongTerm: !!merged.certLongTerm,
        issuer: merged.issuer ?? null,
        attachments: merged.attachments ?? [],
        // 【修复】材料正式提交时间：区分「草填」与「已提交待审」
        materialSubmittedAt: new Date(),
        // 材料齐全 → 清除 MATERIAL_MISSING 旗标
        riskFlags: (app.riskFlags ?? []).filter((f) => f !== 'MATERIAL_MISSING'),
      },
      stageChecks: this.qualificationPipeline.materialStageChecks(mat),
    });

    // 进入终审待审（FINAL_PENDING）→ 向管理总台投递「入驻终审待办」。
    // 幂等：先清后写，重复补料不会堆出多条待办。
    if (enteredFinal) {
      await this.dispatchFinalReviewTodo(app).catch((e: any) =>
        console.error(`[qualification] 终审待办投递失败 app=${id}: ${e?.message}`),
      );
    }
    const updated = await this.prisma.qualificationApplication.findUnique({ where: { id } });
    return this.qualificationPipeline.assemble(updated!, {
      includeStageChecks: false,
      sanitize: req.user.role === 'USER',
    });
  }

  /** 终审待办投递（幂等：先清后写） */
  private async dispatchFinalReviewTodo(app: { id: string; kind: string; regionLabel?: string | null }) {
    const layer = app.kind === 'agent' ? '代理商' : '服务商';
    const code = app.id.slice(-6).toUpperCase();
    await this.prisma.message.deleteMany({ where: { bizType: 'QUALIFICATION', bizId: app.id } });
    await this.prisma.message.create({
      data: {
        type: 'NOTICE',
        scope: 'OWN',
        targetRole: 'ADMIN',
        title: `资格申请终审待办 · ${layer}（${app.regionLabel ?? '—'}）`,
        content: `申请人已提交完整资质材料，等待管理总台终审。申请编号 ${code}。`,
        status: 'PUBLISHED',
        // 系统代投（总台署名）：此前缺该必填字段导致待办投递失败（复核 P7）
        authorRole: 'ADMIN',
        bizType: 'QUALIFICATION',
        bizId: app.id,
      } as never,
    });
  }
}

/** AGENT 辖区前缀；ADMIN 返回 undefined（全量） */
function user_role_regionPrefix(user: JwtUser): string | undefined {
  return user.role === 'AGENT' && user.regionPath ? user.regionPath : undefined;
}
