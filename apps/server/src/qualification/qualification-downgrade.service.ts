import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, Prisma as PrismaNS } from '../../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import {
  DOWNGRADE_ACTIONS,
  DOWNGRADE_INIT_STATUS,
  DOWNGRADE_REASON_LABELS,
  ROLE_LEVEL,
  isDowngradeSourceAllowed,
  isValidDowngradeTarget,
  type ActorRole,
  type DowngradeReason,
  type RoleDowngradeStatus,
} from '@h5design/qualification';

interface Actor {
  id: string;
  role: ActorRole;
  name?: string | null;
}

export interface DowngradeSubmitInput {
  userId: string;
  fromRole: string;
  targetRole: string;
  reason: DowngradeReason;
  successorId?: string | null;
  toAdmin?: boolean;
  operator: Actor;
}

export interface DowngradeReviewInput {
  decision: 'PASS' | 'REJECT';
  note?: string;
}

/**
 * 角色降级管线服务（DOWNGRADE）。
 *
 * 设计（见 docs/资格申请归属转移与角色降级管线-标准化开发文档.md §4.2）：
 *  - 降级 = 撤销角色能力 + 退场清算，严格按「先冻结 → 选接管人 → 撤销」三步。
 *  - 对称于 SETTLE：状态机（DOWNGRADE_PENDING → APPROVED/REJECTED）+ 流转留痕 + 幂等键。
 *  - `targetRole` 可为 `fromRole` 之下任意层级（逐级 / 一次到位）；`reason` 必填。
 *  - 违纪类（DISCIPLINE）跳过用户本人确认，但仍须指定接管人 / Admin 接管，防止资产孤儿。
 *  - 资产/在途 reassign 打包在同一事务，任一步失败整体回滚 + 告警。
 */
@Injectable()
export class QualificationDowngradeService {
  private readonly logger = new Logger('QualificationDowngrade');

  constructor(private readonly prisma: PrismaService) {}

  // ───────────────────────────── 查询 ─────────────────────────────

  async getById(id: string) {
    const app = await this.prisma.roleDowngradeApplication.findUnique({ where: { id } });
    if (!app) throw new NotFoundException('降级申请不存在');
    return this.decorate(app);
  }

  /** 降级申请详情：基础字段 + 阶段校验 + 流转记录（供前端「查看进度」复用 TransitionTimeline） */
  async detail(id: string) {
    const app = await this.getById(id);
    const [transitions, stageChecks] = await Promise.all([
      this.prisma.roleDowngradeTransition.findMany({
        where: { applicationId: id },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.roleDowngradeStageCheck.findMany({
        where: { applicationId: id },
        orderBy: { checkedAt: 'asc' },
      }),
    ]);
    return {
      ...app,
      stageChecks: stageChecks.map((c) => ({
        id: c.id,
        applicationId: c.applicationId,
        stage: c.stage,
        itemCode: c.itemCode,
        passed: c.passed,
        level: c.level,
        detail: c.detail ?? null,
        checkedAt: c.checkedAt.toISOString(),
      })),
      transitions: transitions.map((t) => ({
        id: t.id,
        applicationId: t.applicationId,
        fromStatus: t.fromStatus,
        toStatus: t.toStatus,
        action: t.action,
        actorId: t.actorId,
        actorRole: t.actorRole,
        actorName: t.actorName ?? null,
        reason: t.reason ?? null,
        createdAt: t.createdAt.toISOString(),
      })),
    };
  }

  async list(where: Prisma.RoleDowngradeApplicationWhereInput = {}) {
    const items = await this.prisma.roleDowngradeApplication.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });
    return items.map((it) => this.decorate(it));
  }

  private decorate(app: Prisma.RoleDowngradeApplicationGetPayload<object>) {
    return {
      ...app,
      reasonLabel: DOWNGRADE_REASON_LABELS[app.reason as DowngradeReason] ?? app.reason,
    };
  }

  /** 单一活跃降级单（防止重复发起） */
  async findActive(userId: string) {
    return this.prisma.roleDowngradeApplication.findFirst({
      where: { userId, status: 'DOWNGRADE_PENDING' },
      orderBy: { createdAt: 'desc' },
    });
  }

  // ───────────────────────────── 校验 ─────────────────────────────

  private assertActionAllowed(action: keyof typeof DOWNGRADE_ACTIONS, actor: Actor) {
    const meta = DOWNGRADE_ACTIONS[action];
    if (!meta.allowedRoles.includes(actor.role)) {
      throw new ForbiddenException(`动作 ${action} 不允许角色 ${actor.role} 执行`);
    }
  }

  /** 冻结态资产/新业务闸门：被冻结账户禁止发起新资格申请 / 加入团队等 */
  async assertNotSuspended(userId: string) {
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { suspendedAt: true } });
    if (u?.suspendedAt) {
      throw new BadRequestException('账户正处于降级冻结期，暂不可发起新业务，请等待审核完成');
    }
  }

  // ───────────────────────────── 发起降级（冻结） ─────────────────────────────

  async submit(input: DowngradeSubmitInput) {
    const { userId, fromRole, targetRole, reason, successorId, toAdmin, operator } = input;

    // ① 来源护栏（复核 P2）：ADMIN 等受保护角色不得经降级管线撤销，须由总台账户管理直接处理
    if (!isDowngradeSourceAllowed(fromRole)) {
      throw new ForbiddenException(
        `角色 ${fromRole} 不允许通过降级管线撤销，请由总台「账户管理」直接处理`,
      );
    }
    // ② 动作权限自检（复核 P11）：服务层不依赖控制器 @Roles 单点守卫
    this.assertActionAllowed('DOWNGRADE_SUBMIT', operator);

    if (!isValidDowngradeTarget(fromRole, targetRole)) {
      throw new BadRequestException(
        `目标角色 ${targetRole} 必须严格低于当前角色 ${fromRole}（支持逐级或一次到位降级）`,
      );
    }
    if (!reason || !DOWNGRADE_REASON_LABELS[reason]) {
      throw new BadRequestException('降级原因必填，且须为合法枚举值');
    }
    // 接管人二选一：指定 successor 或 转交 Admin
    const useAdmin = !!toAdmin;
    if (!successorId && !useAdmin) {
      throw new BadRequestException('须指定接管人（successorId）或选择转交 Admin 接管');
    }
    if (successorId && !useAdmin) {
      const succ = await this.prisma.user.findUnique({
        where: { id: successorId },
        select: { id: true, role: true, status: true },
      });
      if (!succ) throw new BadRequestException('接管人不存在');
      if (succ.status !== 'ACTIVE') throw new BadRequestException('接管人账户非活跃，无法接管');
      // 接管人层级应不低于被降级目标（至少能承接业务）
      if (ROLE_LEVEL[succ.role] < ROLE_LEVEL[targetRole]) {
        throw new BadRequestException('接管人层级低于目标降级角色，无法承接资产与在途');
      }
    }

    // 幂等：同一用户仅允许一笔在途降级单
    const existing = await this.findActive(userId);
    if (existing) {
      throw new BadRequestException('该账户已有一笔在途降级申请，请勿重复发起');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true, suspendedAt: true },
    });
    if (!user) throw new NotFoundException('账户不存在');
    if (user.suspendedAt) throw new BadRequestException('账户已处于冻结态（可能已有在途降级）');
    // ③ TOCTOU 复核（复核 P14）：控制器读取 role 与此处读取之间角色可能已变
    if (user.role !== fromRole) {
      throw new BadRequestException(
        `账户角色已变更为 ${user.role}（发起时为 ${fromRole}），请刷新后重试`,
      );
    }

    const now = new Date();

    // ④ 创建降级单 + 冻结账户 + 阶段校验 + 流转 + 冻结审计，同事务
    //    单号唯一，并发撞号（P2002）自动重试（复核 P13），避免冒泡成 500
    for (let attempt = 0; attempt < 3; attempt++) {
      const code = await this.buildCode();
      try {
        const app = await this.prisma.$transaction(async (tx) => {
          const created = await tx.roleDowngradeApplication.create({
            data: {
              userId,
              fromRole,
              targetRole,
              reason,
              successorId: successorId ?? null,
              toAdmin: useAdmin,
              status: 'DOWNGRADE_PENDING',
              frozenAt: now,
              code,
            },
          });
          // 并发幂等的真正闸门（复核 P4/D1）：以「冻结位未占用」为条件做 CAS。
          // 幂等键含新生成的 applicationId，并发双提交永远不会撞键；
          // 必须由 user.suspendedAt 的条件更新兜底 —— 落败方 count=0 随事务回滚并抛 409。
          const claimed = await tx.user.updateMany({
            where: { id: userId, suspendedAt: null },
            data: { suspendedAt: now, suspendedReason: reason, pendingRoleChangeId: created.id },
          });
          if (claimed.count === 0) {
            throw new ConflictException('该账户已有在途降级申请（并发提交已被拒绝）');
          }
          // 阶段校验留痕（复核 P8，与 SETTLE 详情同构）
          await tx.roleDowngradeStageCheck.createMany({
            data: [
              {
                applicationId: created.id,
                stage: 'FREEZE',
                itemCode: 'ROLE_TARGET_VALID',
                passed: true,
                level: 'HIGH',
                detail: `降级路径 ${fromRole}→${targetRole}`,
              },
              {
                applicationId: created.id,
                stage: 'FREEZE',
                itemCode: 'SUCCESSOR_READY',
                passed: true,
                level: 'HIGH',
                detail: useAdmin ? '转交 Admin 接管' : `接管人 ${successorId}`,
              },
              {
                applicationId: created.id,
                stage: 'FREEZE',
                itemCode: 'NO_ACTIVE_DOWNGRADE',
                passed: true,
                level: 'MEDIUM',
                detail: '发起前该账户无在途降级单',
              },
            ],
          });
          await this.writeTransition(tx, {
            appId: created.id,
            fromStatus: DOWNGRADE_INIT_STATUS,
            toStatus: 'DOWNGRADE_PENDING',
            action: 'DOWNGRADE_SUBMIT',
            actor: operator,
            reason,
            idempotencyKey: `DOWNGRADE_SUBMIT:${userId}`,
          });
          await this.writeRoleHistory(tx, {
            userId,
            action: 'SUSPEND',
            fromRole,
            toRole: fromRole,
            reason,
            operator,
            refId: created.id,
          });
          return created;
        });
        this.logger.log(`降级发起 app=${app.id} user=${userId} ${fromRole}→${targetRole} reason=${reason}`);
        return this.decorate(app);
      } catch (e: any) {
        if (e?.code === 'P2002') {
          this.logger.warn(`降级发起撞号重试 attempt=${attempt + 1} user=${userId}`);
          continue;
        }
        throw e;
      }
    }
    throw new ConflictException('并发冲突：降级单号或幂等键重复，请稍后重试');
  }

  // ───────────────────────────── 指定接管人（冻结态可多次改） ─────────────────────────────

  async setSuccessor(
    appId: string,
    actor: Actor,
    body: { successorId?: string | null; toAdmin?: boolean },
  ) {
    this.assertActionAllowed('DOWNGRADE_SET_SUCCESSOR', actor);
    const app = await this.prisma.roleDowngradeApplication.findUnique({ where: { id: appId } });
    if (!app) throw new NotFoundException('降级申请不存在');
    if (app.status !== 'DOWNGRADE_PENDING') {
      throw new BadRequestException('仅冻结待审状态可指定接管人');
    }

    const successorId = body.successorId ?? null;
    const toAdmin = !!body.toAdmin;
    if (!successorId && !toAdmin) {
      throw new BadRequestException('须指定接管人（successorId）或选择转交 Admin 接管');
    }
    if (successorId && !toAdmin) {
      const succ = await this.prisma.user.findUnique({
        where: { id: successorId },
        select: { id: true, role: true, status: true },
      });
      if (!succ) throw new BadRequestException('接管人不存在');
      if (succ.status !== 'ACTIVE') throw new BadRequestException('接管人账户非活跃');
      if (ROLE_LEVEL[succ.role] < ROLE_LEVEL[app.targetRole]) {
        throw new BadRequestException('接管人层级低于目标降级角色，无法承接资产与在途');
      }
    }

    await this.prisma.roleDowngradeApplication.update({
      where: { id: appId },
      data: { successorId, toAdmin },
    });
    await this.writeTransition(this.prisma, {
      appId,
      fromStatus: 'DOWNGRADE_PENDING',
      toStatus: 'DOWNGRADE_PENDING',
      action: 'DOWNGRADE_SET_SUCCESSOR',
      actor,
      reason: null,
      idempotencyKey: `SET_SUCCESSOR:${appId}`,
    });
    return this.getById(appId);
  }

  // ───────────────────────────── 审核（PASS=撤销+reassign / REJECT=解除冻结） ─────────────────────────────

  async review(appId: string, actor: Actor, input: DowngradeReviewInput) {
    const app = await this.prisma.roleDowngradeApplication.findUnique({ where: { id: appId } });
    if (!app) throw new NotFoundException('降级申请不存在');
    if (app.status !== 'DOWNGRADE_PENDING') {
      // 与 SETTLE 侧同口径：终态重复操作报 409（此前为 400，且与并发落败方 500 不一致）
      throw new ConflictException(`该降级申请已处理（当前状态 ${app.status}），无法重复审核`);
    }

    // 跨管线交叉护栏（复核 P3）：冻结期间若角色已被变更（典型为在途 SETTLE 升级落地），
    // 继续执行会把刚落地的升级静默撤销 —— 拒绝并要求按最新身份重新发起。
    const cur = await this.prisma.user.findUnique({
      where: { id: app.userId },
      select: { role: true },
    });
    if (cur && cur.role !== app.fromRole) {
      this.logger.warn(
        `降级审核中止 app=${app.id} 角色已变更 ${app.fromRole}→${cur.role}（疑似跨管线交叉）`,
      );
      throw new ConflictException(
        `账户角色已变更为 ${cur.role}（申请时为 ${app.fromRole}），请重新发起降级以匹配最新身份`,
      );
    }

    // 违纪类：Admin 直接执行，无需用户确认（successor 仍必填，已在 submit 强制）
    this.assertActionAllowed(
      input.decision === 'PASS' ? 'DOWNGRADE_REVIEW_PASS' : 'DOWNGRADE_REVIEW_REJECT',
      actor,
    );

    if (input.decision === 'REJECT') {
      // 驳回须写明理由（复核 P11：对齐 DOWNGRADE_REVIEW_REJECT.reasonRequired=true）
      if (!input.note?.trim()) {
        throw new BadRequestException('驳回降级须填写原因（note）');
      }
      return this.reject(app, actor, input.note);
    }
    // 真正的并发闸门在事务首步的条件更新（见 reject / approveAndRevoke）
    return this.approveAndRevoke(app, actor, input.note);
  }

  private async reject(
    app: Prisma.RoleDowngradeApplicationGetPayload<object>,
    actor: Actor,
    note?: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      // 条件更新占位（复核 P4）：并发审核仅一方命中，落败方随事务回滚并抛 409
      const claimed = await tx.roleDowngradeApplication.updateMany({
        where: { id: app.id, status: 'DOWNGRADE_PENDING' },
        data: { status: 'REJECTED' },
      });
      if (claimed.count === 0) {
        throw new ConflictException('该降级申请已被处理，无法重复审核');
      }
      await tx.user.update({
        where: { id: app.userId },
        data: { suspendedAt: null, suspendedReason: null, pendingRoleChangeId: null },
      });
      await this.writeTransition(tx, {
        appId: app.id,
        fromStatus: 'DOWNGRADE_PENDING',
        toStatus: 'REJECTED',
        action: 'DOWNGRADE_REVIEW_REJECT',
        actor,
        reason: note ?? null,
        idempotencyKey: `DOWNGRADE_REVIEW:${app.id}:c1`,
      });
      await this.writeRoleHistory(tx, {
        userId: app.userId,
        action: 'RESTORE',
        fromRole: app.fromRole,
        toRole: app.fromRole,
        reason: note ?? '降级驳回·解除冻结',
        operator: actor,
        refId: app.id,
      });
    });
    this.logger.log(`降级驳回 app=${app.id} operator=${actor.id}`);
    return this.getById(app.id);
  }

  /**
   * 审核通过：撤销角色 + 资产/在途 reassign + 解除冻结 + 审计。全部打包同一事务。
   */
  private async approveAndRevoke(
    app: Prisma.RoleDowngradeApplicationGetPayload<object>,
    actor: Actor,
    note?: string,
  ) {
    const now = new Date();
    const successor = app.toAdmin
      ? null
      : await this.prisma.user.findUnique({
          where: { id: app.successorId! },
          select: { id: true, role: true, status: true },
        });
    // 复核 P15：接管人在 submit 时有效不代表审核时仍有效，此处复核以免事务中途 FK 失败整体回滚
    if (!app.toAdmin && !successor) {
      throw new NotFoundException('接管人账户不存在，请重新指定接管人');
    }
    if (successor && successor.status !== 'ACTIVE') {
      throw new BadRequestException('接管人账户已非活跃，请重新指定接管人后再审核');
    }

    await this.prisma
      .$transaction(async (tx) => {
        // ⓪ 条件更新占位（复核 P4）：并发审核仅一方命中，落败方随事务回滚并抛 409
        const claimed = await tx.roleDowngradeApplication.updateMany({
          where: { id: app.id, status: 'DOWNGRADE_PENDING' },
          data: { status: 'APPROVED' },
        });
        if (claimed.count === 0) {
          throw new ConflictException('该降级申请已被处理，无法重复审核');
        }
        // ① 撤销角色：落到 targetRole，清理高层级专属字段
        const userData: Prisma.UserUpdateInput = {
          role: app.targetRole as Prisma.UserUpdateInput['role'],
          suspendedAt: null,
          suspendedReason: null,
          pendingRoleChangeId: null,
        };
        if (app.targetRole === 'USER') {
          userData.providerStatus = 'PENDING';
          userData.serviceRoles = { set: [] };
          userData.region = { disconnect: true };
          userData.regionPath = null;
        } else if (app.targetRole === 'SERVICE_PROVIDER') {
          // 降为服务商：保留 provider 能力，但需经标准资质审核方可上架（置 PENDING 更稳妥）
          userData.providerStatus = 'PENDING';
          userData.region = { disconnect: true };
          userData.regionPath = null;
        }
        // AGENT→SP/USER 或 SP→USER：清理辖区
        if (ROLE_LEVEL[app.targetRole] < ROLE_LEVEL['AGENT']) {
          userData.region = { disconnect: true };
          userData.regionPath = null;
        }
        await tx.user.update({ where: { id: app.userId }, data: userData });

        // ② 资产/在途 reassign（返回资金迁移摘要，用于审计留痕）
        const moved = await this.reassignAssets(tx, app, successor);

        // ③ 阶段校验 + 流转 + 审计（状态已在 ⓪ 条件更新中落定）
        await tx.roleDowngradeStageCheck.createMany({
          data: [
            {
              applicationId: app.id,
              stage: 'REVOKE',
              itemCode: 'ROLE_UNCHANGED',
              passed: true,
              level: 'HIGH',
              detail: `审核时角色仍为 ${app.fromRole}，与申请一致`,
            },
            {
              applicationId: app.id,
              stage: 'REVOKE',
              itemCode: 'SUCCESSOR_ACTIVE',
              passed: !!app.toAdmin || successor?.status === 'ACTIVE',
              level: 'HIGH',
              detail: app.toAdmin ? '转交 Admin 接管' : `接管人 ${successor?.id}`,
            },
            {
              applicationId: app.id,
              stage: 'REVOKE',
              itemCode: 'ASSET_REASSIGNED',
              passed: true,
              level: 'MEDIUM',
              detail: app.toAdmin ? '无接管人：模板下架 / 资产就地冻结' : '模板·订单·钱包·辖区·JOIN 已再分配',
            },
          ],
        });
        await this.writeTransition(tx, {
          appId: app.id,
          fromStatus: 'DOWNGRADE_PENDING',
          toStatus: 'APPROVED',
          action: 'DOWNGRADE_REVIEW_PASS',
          actor,
          reason: note ?? null,
          idempotencyKey: `DOWNGRADE_REVIEW:${app.id}:c1`,
        });
        await this.writeRoleHistory(tx, {
          userId: app.userId,
          action: 'DOWNGRADE',
          fromRole: app.fromRole,
          toRole: app.targetRole,
          reason: app.reason,
          operator: actor,
          refId: app.id,
          // 服务商钱包无专用流水表，迁移金额以审计快照留痕（代理商侧另有 AgentWalletLog）
          snapshot: {
            successorId: successor?.id ?? null,
            toAdmin: app.toAdmin,
            movedProviderCents: moved.provider,
            movedAgentCents: moved.agent,
          },
        });
      })
      .catch((e: any) => {
        // 失败整体回滚（事务已回滚），补告警
        if (e instanceof ConflictException || e instanceof BadRequestException) throw e;
        // 并发兜底（复核 P4）：幂等键/单号唯一冲突不应冒泡成 500
        if (e?.code === 'P2002') {
          this.logger.warn(`降级执行并发冲突 app=${app.id}`);
          throw new ConflictException('该降级申请已被处理或存在并发冲突，请刷新后重试');
        }
        this.logger.error(`降级执行失败 app=${app.id}: ${e?.message ?? e}`);
        throw e;
      });

    this.logger.log(`降级执行完成 app=${app.id} ${app.fromRole}→${app.targetRole} successor=${successor?.id ?? 'ADMIN'}`);
    return this.getById(app.id);
  }

  /**
   * 资产/在途再分配（事务内调用）。
   * 范围（§4.2.4）：模板归属、订单分账、钱包余额、子服务商/辖区、JOIN 受理人。
   * 无 successor（转交 Admin）时：资产就地冻结保留，不做破坏性迁移。
   */
  private async reassignAssets(
    tx: PrismaNS.TransactionClient,
    app: { id: string; userId: string; targetRole: string; successorId: string | null; toAdmin: boolean },
    successor: { id: string; role: string } | null,
  ) {
    const succId = successor?.id ?? null;

    // 1) 模板归属：authorId → successor；无 successor 则下架（TAKEN_DOWN）
    if (succId) {
      await tx.template.updateMany({ where: { authorId: app.userId }, data: { authorId: succId } });
    } else {
      await tx.template.updateMany({
        where: { authorId: app.userId, status: 'APPROVED' },
        data: { status: 'TAKEN_DOWN' },
      });
    }

    // 2) 订单分账：agentId → successor（仅代理分账单）
    if (succId) {
      await tx.templateOrder.updateMany({ where: { agentId: app.userId }, data: { agentId: succId } });
    }

    // 3) 钱包余额（含冻结额）：迁移到 successor 同类钱包；无 successor 则原地冻结待结算
    //    复核 P5：迁移条件含 frozen（此前仅 balance>0，冻结额会遗留成资金孤儿），并补资金流水
    const moved = { provider: 0, agent: 0 };
    if (succId) {
      const pw = await tx.providerWallet.findUnique({
        where: { providerId: app.userId },
        select: { balance: true, frozen: true },
      });
      if (pw && (pw.balance > 0 || pw.frozen > 0)) {
        await tx.providerWallet.upsert({
          where: { providerId: succId },
          create: { providerId: succId, balance: pw.balance, frozen: pw.frozen, totalIncome: pw.balance },
          update: {
            balance: { increment: pw.balance },
            frozen: { increment: pw.frozen },
            totalIncome: { increment: pw.balance },
          },
        });
        await tx.providerWallet.update({
          where: { providerId: app.userId },
          data: { balance: 0, frozen: 0 },
        });
        moved.provider = pw.balance + pw.frozen;
      }

      const aw = await tx.agentWallet.findUnique({
        where: { agentId: app.userId },
        select: { balance: true, frozen: true },
      });
      if (aw && (aw.balance > 0 || aw.frozen > 0)) {
        const target = await tx.agentWallet.upsert({
          where: { agentId: succId },
          create: { agentId: succId, balance: aw.balance, frozen: aw.frozen, totalIncome: aw.balance },
          update: {
            balance: { increment: aw.balance },
            frozen: { increment: aw.frozen },
            totalIncome: { increment: aw.balance },
          },
          select: { balance: true },
        });
        await tx.agentWallet.update({
          where: { agentId: app.userId },
          data: { balance: 0, frozen: 0 },
        });
        // 资金变动留痕：转出/承接双方各一条流水，供对账追溯
        await tx.agentWalletLog.createMany({
          data: [
            {
              agentId: app.userId,
              type: 'ADJUST',
              amount: -(aw.balance + aw.frozen),
              balanceAfter: 0,
              refType: 'DOWNGRADE',
              refId: app.id,
              note: `降级转出余额与冻结额至接管人 ${succId}`,
            },
            {
              agentId: succId,
              type: 'ADJUST',
              amount: aw.balance + aw.frozen,
              balanceAfter: target.balance ?? 0,
              refType: 'DOWNGRADE',
              refId: app.id,
              note: `降级承接自 ${app.userId}`,
            },
          ],
        });
        moved.agent = aw.balance + aw.frozen;
      }
    }

    // 4) 子服务商/辖区：agentOf（agentId == userId 的下级） → successor（限 AGENT）或解除（Admin 接管置 null）
    if (succId && successor?.role === 'AGENT') {
      await tx.user.updateMany({ where: { agentId: app.userId }, data: { agentId: succId } });
    } else {
      await tx.user.updateMany({ where: { agentId: app.userId }, data: { agentId: null } });
    }

    // 5) JOIN 受理：reviewerId == userId 的待审申请 → successor（限活跃受理方）或解除
    if (succId) {
      await tx.teamJoinApplication.updateMany({ where: { reviewerId: app.userId }, data: { reviewerId: succId } });
    } else {
      await tx.teamJoinApplication.updateMany({ where: { reviewerId: app.userId }, data: { reviewerId: null } });
    }

    // 6) 在途待办 Message（一审 / 终审）随接管人迁移，避免待办无人受理（复核 P7）
    if (succId) {
      await tx.message.updateMany({
        where: { bizType: { in: ['QUALIFICATION_FIRST', 'QUALIFICATION'] }, recipientId: app.userId },
        data: { recipientId: succId },
      });
    }

    return moved;
  }

  // ───────────────────────────── 流转 / 审计写入 ─────────────────────────────

  private async writeTransition(
    db: PrismaService | PrismaNS.TransactionClient,
    args: {
      appId: string;
      fromStatus: string;
      toStatus: string;
      action: string;
      actor: Actor;
      reason: string | null;
      idempotencyKey: string;
    },
  ) {
    await db.roleDowngradeTransition.create({
      data: {
        applicationId: args.appId,
        fromStatus: args.fromStatus,
        toStatus: args.toStatus,
        action: args.action,
        actorId: args.actor.id,
        actorRole: args.actor.role,
        actorName: args.actor.name ?? null,
        reason: args.reason,
        idempotencyKey: args.idempotencyKey,
      },
    });
  }

  private async writeRoleHistory(
    db: PrismaService | PrismaNS.TransactionClient,
    args: {
      userId: string;
      action: 'GRANT' | 'REVOKE' | 'UPGRADE' | 'DOWNGRADE' | 'SUSPEND' | 'RESTORE';
      fromRole: string | null;
      toRole: string | null;
      reason?: string | null;
      operator: Actor;
      refId?: string | null;
      snapshot?: Prisma.InputJsonValue;
    },
  ) {
    await db.roleHistory.create({
      data: {
        userId: args.userId,
        action: args.action,
        fromRole: args.fromRole,
        toRole: args.toRole,
        reason: args.reason ?? null,
        operatorId: args.operator.id,
        operatorRole: args.operator.role,
        refId: args.refId ?? null,
        snapshot: args.snapshot,
      },
    });
  }

  /** 升级（SETTLE APPROVED）审计落 RoleHistory（由 settle 服务在落地成功后调用） */
  async recordUpgrade(userId: string, fromRole: string, toRole: string, operator: Actor, refId: string) {
    await this.writeRoleHistory(this.prisma, {
      userId,
      action: 'UPGRADE',
      fromRole,
      toRole,
      reason: null,
      operator,
      refId,
    });
  }

  private async buildCode(): Promise<string> {
    const d = new Date();
    const prefix = `DR-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    const last = await this.prisma.roleDowngradeApplication.findFirst({
      where: { code: { startsWith: prefix } },
      orderBy: { code: 'desc' },
      select: { code: true },
    });
    let seq = 1;
    if (last?.code) {
      const m = last.code.slice(prefix.length);
      const n = Number(m);
      if (Number.isFinite(n)) seq = n + 1;
    }
    return `${prefix}${String(seq).padStart(4, '0')}`;
  }
}
