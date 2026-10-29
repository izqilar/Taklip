import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '../../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { QualificationPipelineService, type StageCheckInput } from './qualification-pipeline.service';
import { QualificationDowngradeService } from './qualification-downgrade.service';
import { qualificationConfig as cfg } from './qualification.config';
import type { ActorRole, RiskLevel } from '@h5design/qualification';
import { ROLE_LEVEL } from '@h5design/qualification';

/** 角色层级取值（未知角色视为 -1，避免 undefined 参与比较） */
const levelOf = (role?: string | null): number =>
  role && ROLE_LEVEL[role] !== undefined ? ROLE_LEVEL[role] : -1;

/**
 * dev-only 故障注入（仅测试用）：由 admin dev 配置端点设置。
 * 生产路径不会触发（端点本身受 `NODE_ENV !== 'production'` 守卫，且默认 null）。
 * 目的：在 E2E 中真实触发"落地中途失败"，以验证 ROLLBACK 策略的"失败即抛错"分支
 * —— 否则无法在无侵入情况下构造一次 executeSteps 事务内异常。
 */
let injectedFaultAppId: string | null = null;
export function setSettleFaultAppId(id: string | null): void {
  injectedFaultAppId = id;
}

/** 合法服务类型（与现状 applyQualificationResult 白名单一致，收敛为常量便于双端共用） */
export const SERVICE_SCOPE_WHITELIST = [
  'DESIGN',
  'PHOTO',
  'VENUE',
  'FLORAL',
  'STEWARD',
  'PERFORM',
] as const;

export interface SettleStepResult {
  /** 对应 STAGE_REQUIREMENTS.SETTLE[].itemCode */
  itemCode: 'ST_ROLE' | 'ST_OWNERSHIP' | 'ST_REALNAME' | 'ST_WALLET' | 'ST_CONTRACT';
  passed: boolean;
  detail: string;
}

export interface SettleOutcome {
  applicationId: string;
  settleStatus: 'DONE' | 'FAILED';
  /** 本次是否实际执行（false = 幂等短路：此前已 DONE） */
  executed: boolean;
  steps: SettleStepResult[];
  error?: string | null;
  attempt: number;
}

/**
 * 资格落地服务（SETTLE 环节）—— 终审 APPROVED 后由系统执行的身份与权益开通。
 *
 * 现状缺陷与修复：
 *  - 「身份变更 5 步」与「状态更新」是两段独立写，中途抛错会留下
 *    「status=APPROVED 但身份/权益未落地」的不一致窗口，且无重试入口；
 *  - 合同编号自增靠 `findMany orderBy desc take 1`，并发下会撞唯一索引；
 *  - 失败无记录、无告警，只能靠人工比对数据发现。
 *
 * 收敛后：
 *  - **事务打包**：S1–S5 全部在一个 `prisma.$transaction` 内，任一步失败 → DB 整体回滚，
 *    不会留下「改了一半」的半成品（真正意义的失败回滚）；
 *  - **补偿可见**：落地失败 → `settleStatus=FAILED` + `settleError` + 流转记录 + ADMIN 告警，
 *    管理端可点「重试落地」（T13），重试**幂等**（每步都是 upsert / 存在性检查）；
 *  - **编号并发安全**：合同编号撞唯一索引时自动重试（最多 3 次）。
 */
@Injectable()
export class QualificationSettleService {
  private readonly logger = new Logger('QualificationSettle');

  constructor(
    private readonly prisma: PrismaService,
    private readonly pipeline: QualificationPipelineService,
    private readonly downgrade: QualificationDowngradeService,
  ) {}

  /**
   * 执行资格落地。
   *
   * @param applicationId 申请单 id
   * @param actor         操作人（终审时为 ADMIN；重试时为 ADMIN/SYSTEM）
   * @param opts.strict   终审同步调用时传 true：落地失败直接抛出，由外层事务整体回滚
   *                      （配置 settleStrategy=ROLLBACK 时生效）
   */
  async settle(
    applicationId: string,
    actor: { id: string; role: ActorRole; name?: string | null },
    opts: { strict?: boolean; reason?: string } = {},
  ): Promise<SettleOutcome> {
    const app = await this.prisma.qualificationApplication.findUnique({ where: { id: applicationId } });
    if (!app) throw new NotFoundException('申请不存在');
    if (app.status !== 'APPROVED') {
      throw new BadRequestException('仅终审通过的申请可执行资格落地');
    }

    // 升级审计：记录落地前的原始角色（供 RoleHistory 写入 fromRole）
    const before = await this.prisma.user.findUnique({
      where: { id: app.userId },
      select: { role: true, suspendedAt: true },
    });
    const targetRole = app.kind === 'agent' ? 'AGENT' : 'SERVICE_PROVIDER';

    const attempt = await this.countAttempts(applicationId);

    // 幂等短路：已落地成功 → 校验一遍现状后直接返回，不重复执行
    if (app.settleStatus === 'DONE') {
      const steps = await this.verify(app as never);
      this.logger.log(`落地幂等短路 app=${applicationId} 已 DONE`);
      return { applicationId, settleStatus: 'DONE', executed: false, steps, attempt };
    }
    if (app.settleStatus === 'PENDING') {
      // 上一次落地被中断（进程崩溃）→ 记录告警后继续执行（步骤全部幂等，可安全重放）
      this.logger.warn(`落地中断恢复 app=${applicationId}：上一轮停留在 PENDING，按幂等重放`);
    }

    // ① 标记落地中（同事务外的一次轻量写，保证崩溃时可被扫描发现）
    await this.prisma.qualificationApplication.update({
      where: { id: applicationId },
      data: { settleStatus: 'PENDING', settleError: null },
    });

    try {
      // 跨管线护栏（复核 P3/U2）：账户处于降级冻结期时禁止落地升级。
      // 否则「冻结期在途 SETTLE 落地 → 随后降级审核通过」会把刚落地的升级静默撤销。
      // 置于 try 内：失败可被 catch 统一标记 FAILED + 流转留痕 + 告警，避免
      // 「状态已 APPROVED 但 settleStatus 仍为空」的不可观测中间态。
      if (before?.suspendedAt) {
        throw new ConflictException('账户处于降级冻结期，暂不可落地资格升级，请先处理在途降级申请');
      }

      // ② S1–S5 打包在一个事务内：整体成功或整体回滚
      const steps = await this.prisma.$transaction(
        async (tx) => this.executeSteps(tx, app as never),
        { timeout: cfg.settleTxTimeoutMs },
      );

      // ③ 成功：标记 DONE + 落阶段校验
      await this.prisma.qualificationApplication.update({
        where: { id: applicationId },
        data: { settleStatus: 'DONE', settleError: null, settledAt: new Date() },
      });
      await this.pipeline.transition({
        applicationId,
        action: 'SETTLE_RETRY',
        actor,
        reason: opts.reason ?? '资格落地执行完成',
        expectStatus: ['APPROVED'],
        toStatus: 'APPROVED',
        stageChecks: steps.map<StageCheckInput>((s) => ({
          stage: 'SETTLE',
          itemCode: s.itemCode,
          passed: s.passed,
          level: (s.itemCode === 'ST_OWNERSHIP' ? 'MID' : 'HIGH') as RiskLevel,
          detail: s.detail,
        })),
        idempotencyKey: `SETTLE_DONE:${applicationId}`,
      });
      this.logger.log(`落地成功 app=${applicationId} userId=${app.userId} 步骤=${steps.map((s) => s.itemCode).join(',')}`);
      // 升级审计落 RoleHistory：以**落地后实际角色**与落地前比较，按层级判定升/降（复核 U1）。
      // 此前用「目标角色」比较，会把「AGENT 走 provider 落地」这类实际降级的场景误记为 UPGRADE。
      const afterRole = await this.prisma.user.findUnique({
        where: { id: app.userId },
        select: { role: true },
      });
      if (before && afterRole) {
        const up = levelOf(afterRole.role) > levelOf(before.role);
        const down = levelOf(afterRole.role) < levelOf(before.role);
        if (up) {
          await this.downgrade
            .recordUpgrade(app.userId, before.role, afterRole.role, actor, applicationId)
            .catch((err) => this.logger.error(`升级审计写入失败 app=${applicationId}: ${err?.message}`));
        } else if (down) {
          this.logger.error(
            `落地导致角色下降 app=${applicationId} ${before.role}→${afterRole.role}，请人工复核（不应发生）`,
          );
        }
      }
      return { applicationId, settleStatus: 'DONE', executed: true, steps, attempt: attempt + 1 };
    } catch (e: any) {
      const msg = String(e?.message ?? e).slice(0, 500);
      // ④ 失败：记录失败原因 + 流转留痕 + ADMIN 告警（不自动撤销人工裁定结果）
      await this.prisma.qualificationApplication.update({
        where: { id: applicationId },
        data: { settleStatus: 'FAILED', settleError: msg },
      });
      await this.pipeline
        .transition({
          applicationId,
          action: 'SETTLE_FAILED',
          actor: { id: 'system', role: 'SYSTEM', name: '系统' },
          reason: msg,
          expectStatus: ['APPROVED'],
          toStatus: 'APPROVED',
          resetStageTimer: false,
        })
        .catch((err) => this.logger.error(`SETTLE_FAILED 留痕失败 app=${applicationId}: ${err?.message}`));
      await this.alertAdmin(applicationId, msg).catch((err) =>
        this.logger.error(`落地失败告警投递失败 app=${applicationId}: ${err?.message}`),
      );
      this.logger.error(`落地失败 app=${applicationId} attempt=${attempt + 1} error=${msg}`);
      // ROLLBACK 策略：落地失败即向上暴露（由外层事务整体回滚 / API 直接返回错误），
      // 区别于 COMPENSATE 的「静默标记 FAILED + 2xx 返回」。opts.strict 仅作历史兼容保留。
      if (cfg.settleStrategy === 'ROLLBACK') throw e;
      return {
        applicationId,
        settleStatus: 'FAILED',
        executed: true,
        steps: [],
        error: msg,
        attempt: attempt + 1,
      };
    }
  }

  /** 重试落地入口（T13）：仅 FAILED / PENDING 可执行 */
  async retry(
    applicationId: string,
    actor: { id: string; role: ActorRole; name?: string | null },
  ): Promise<SettleOutcome> {
    const app = await this.prisma.qualificationApplication.findUnique({
      where: { id: applicationId },
      select: { id: true, status: true, settleStatus: true, userId: true },
    });
    if (!app) throw new NotFoundException('申请不存在');
    if (app.status !== 'APPROVED') throw new BadRequestException('仅终审通过的申请可重试落地');
    if (app.settleStatus === 'DONE') throw new BadRequestException('当前申请无需重试落地');
    const attempts = await this.countAttempts(applicationId);
    if (attempts >= cfg.settleMaxAttempts) {
      this.logger.warn(`落地重试次数已达上限 app=${applicationId} attempts=${attempts}，需人工介入`);
    }
    return this.settle(applicationId, actor, { reason: '管理员重试资格落地' });
  }

  /** S1–S5 落具体（事务内执行，任一步抛错整体回滚） */
  private async executeSteps(
    tx: Prisma.TransactionClient,
    app: {
      id: string;
      userId: string;
      kind: string;
      serviceScopes: string[];
      regionPath: string | null;
      applicantName?: string | null;
    },
  ): Promise<SettleStepResult[]> {
    const steps: SettleStepResult[] = [];
    // dev-only 故障注入：命中时主动抛错，用于 E2E 验证 ROLLBACK 策略的"失败即暴露"分支
    if (injectedFaultAppId && app.id === injectedFaultAppId) {
      throw new Error('INJECTED_SETTLE_FAULT_FOR_TEST');
    }
    const isAgent = app.kind === 'agent';
    // 角色护栏（复核 U1）：落地目标角色低于当前角色时**保留更高身份**，绝不静默降级。
    // 典型场景：账户在申请在途期间已被提升为更高角色（如 AGENT），此时 provider 落地
    // 若无条件写 role=SERVICE_PROVIDER 会把已生效的升级悄悄撤销，且审计记为 UPGRADE。
    const current = await tx.user.findUnique({ where: { id: app.userId }, select: { role: true } });
    const targetRole = isAgent ? 'AGENT' : 'SERVICE_PROVIDER';
    const keepHigherRole = levelOf(current?.role) > levelOf(targetRole);

    if (isAgent) {
      let regionId: string | null = null;
      if (app.regionPath) {
        const region = await tx.region.findFirst({
          where: { regionPath: app.regionPath },
          select: { id: true },
        });
        regionId = region?.id ?? null;
      }
      const updated = await tx.user.update({
        where: { id: app.userId },
        data: {
          ...(keepHigherRole ? {} : { role: 'AGENT' as const }),
          ...(regionId ? { regionId } : {}),
          ...(app.regionPath ? { regionPath: app.regionPath } : {}),
          ...(app.applicantName ? { realName: app.applicantName } : {}),
          realNameStatus: 'APPROVED',
          realNameVerifiedAt: new Date(),
        },
        select: { role: true, regionPath: true, realNameStatus: true },
      });
      steps.push({
        itemCode: 'ST_ROLE',
        passed: keepHigherRole ? true : updated.role === 'AGENT',
        detail: keepHigherRole
          ? `当前角色 ${current?.role} 已不低于目标 AGENT，保留更高身份（本次不降级）`
          : `身份已变更为 AGENT（role=${updated.role}）`,
      });
      steps.push({
        itemCode: 'ST_OWNERSHIP',
        passed: !!updated.regionPath,
        detail: updated.regionPath ? `辖区已固化 ${updated.regionPath}` : '辖区为空，待人工分配',
      });
      steps.push({
        itemCode: 'ST_REALNAME',
        passed: updated.realNameStatus === 'APPROVED',
        detail: `实名状态 ${updated.realNameStatus}`,
      });
      steps.push({ itemCode: 'ST_WALLET', passed: true, detail: '代理商无钱包初始化要求' });
      const contract = await this.ensureContract(tx, app.userId, 'AGENCY', app.regionPath, 'AGENCY');
      steps.push({
        itemCode: 'ST_CONTRACT',
        passed: !!contract,
        detail: contract ? `代理协议草稿已生成 ${contract}` : '代理协议草稿未生成',
      });
      return steps;
    }

    // —— provider 分支 ——
    const scopes = (app.serviceScopes ?? []).filter((s) =>
      (SERVICE_SCOPE_WHITELIST as readonly string[]).includes(s),
    );
    const agentId = await this.resolveAgentIdInTx(tx, app.regionPath);
    const updated = await tx.user.update({
      where: { id: app.userId },
      data: {
        ...(keepHigherRole ? {} : { role: 'SERVICE_PROVIDER' as const }),
        providerStatus: 'APPROVED',
        ...(scopes.length ? { serviceRoles: scopes as never } : {}),
        ...(app.regionPath ? { regionPath: app.regionPath } : {}),
        ...(agentId ? { agentId } : {}),
        ...(app.applicantName ? { realName: app.applicantName } : {}),
        realNameStatus: 'APPROVED',
        realNameVerifiedAt: new Date(),
      },
      select: { role: true, providerStatus: true, regionPath: true, agentId: true, realNameStatus: true },
    });
    steps.push({
      itemCode: 'ST_ROLE',
      passed: keepHigherRole ? true : updated.role === 'SERVICE_PROVIDER' && updated.providerStatus === 'APPROVED',
      detail: keepHigherRole
        ? `当前角色 ${current?.role} 已不低于目标 SERVICE_PROVIDER，保留更高身份（本次不降级）`
        : `身份已落地（role=${updated.role}, providerStatus=${updated.providerStatus}）`,
    });
    steps.push({
      itemCode: 'ST_OWNERSHIP',
      passed: !!updated.regionPath,
      detail: updated.regionPath
        ? `区域已固化 ${updated.regionPath}；受管代理商 ${updated.agentId ?? '无覆盖（待人工分配）'}`
        : '区域为空，待人工分配',
    });
    steps.push({
      itemCode: 'ST_REALNAME',
      passed: updated.realNameStatus === 'APPROVED',
      detail: `实名状态 ${updated.realNameStatus}`,
    });

    await tx.providerWallet.upsert({
      where: { providerId: app.userId },
      create: { providerId: app.userId },
      update: {},
    });
    steps.push({ itemCode: 'ST_WALLET', passed: true, detail: '服务商钱包已初始化（幂等 upsert）' });

    const contractNo = await this.ensureContract(
      tx,
      app.userId,
      'MAIN',
      app.regionPath,
      scopes[0] ?? 'DESIGN',
    );
    steps.push({
      itemCode: 'ST_CONTRACT',
      passed: !!contractNo,
      detail: contractNo ? `主合同草稿已生成 ${contractNo}` : '主合同草稿未生成',
    });
    return steps;
  }

  /** 幂等校验（重试前 / 幂等短路时核对现状，不写库） */
  private async verify(app: {
    id: string;
    userId: string;
    kind: string;
    regionPath: string | null;
  }): Promise<SettleStepResult[]> {
    const user = await this.prisma.user.findUnique({
      where: { id: app.userId },
      select: { role: true, providerStatus: true, regionPath: true, agentId: true, realNameStatus: true },
    });
    const wallet = await this.prisma.providerWallet.findUnique({
      where: { providerId: app.userId },
      select: { id: true },
    });
    const contract = await this.prisma.providerContract.findFirst({
      where: { providerId: app.userId, type: app.kind === 'agent' ? 'AGENCY' : 'MAIN' },
      select: { contractNo: true },
    });
    const wantRole = app.kind === 'agent' ? 'AGENT' : 'SERVICE_PROVIDER';
    return [
      {
        itemCode: 'ST_ROLE',
        passed: user?.role === wantRole && (app.kind === 'agent' || user?.providerStatus === 'APPROVED'),
        detail: `当前 role=${user?.role ?? '未知'}, providerStatus=${user?.providerStatus ?? '-'}`,
      },
      {
        itemCode: 'ST_OWNERSHIP',
        passed: !!user?.regionPath,
        detail: user?.regionPath ? `区域 ${user.regionPath}，代理商 ${user.agentId ?? '无'}` : '区域未固化',
      },
      {
        itemCode: 'ST_REALNAME',
        passed: user?.realNameStatus === 'APPROVED',
        detail: `实名状态 ${user?.realNameStatus ?? '-'}`,
      },
      {
        itemCode: 'ST_WALLET',
        passed: app.kind === 'agent' || !!wallet,
        detail: wallet ? '钱包已存在' : app.kind === 'agent' ? '代理商无钱包要求' : '钱包缺失',
      },
      {
        itemCode: 'ST_CONTRACT',
        passed: !!contract,
        detail: contract ? `合同 ${contract.contractNo}` : '合同缺失',
      },
    ];
  }

  /** 幂等生成合同草稿；编号撞唯一索引自动重试（修复现状并发撞号） */
  private async ensureContract(
    tx: Prisma.TransactionClient,
    providerId: string,
    type: 'MAIN' | 'AGENCY',
    regionPath: string | null,
    serviceType: string,
  ): Promise<string | null> {
    const existing = await tx.providerContract.findFirst({
      where: { providerId, type },
      select: { contractNo: true },
    });
    if (existing) return existing.contractNo;

    const year = new Date().getFullYear();
    const prefix = type === 'AGENCY' ? `HT-${year}-AG` : `HT-${year}-SP`;
    const name = type === 'AGENCY' ? '区域代理协议' : '平台服务主合同';
    const expireDate = new Date();
    expireDate.setFullYear(expireDate.getFullYear() + 1);

    for (let i = 0; i < 3; i += 1) {
      const last = await tx.providerContract.findMany({
        where: { contractNo: { startsWith: prefix } },
        orderBy: { contractNo: 'desc' },
        take: 1,
        select: { contractNo: true },
      });
      const seqRaw = last.length ? Number(last[0].contractNo.slice(prefix.length)) : 0;
      const seq = (Number.isFinite(seqRaw) ? seqRaw : 0) + 1 + i;
      const contractNo = `${prefix}${String(seq).padStart(3, '0')}`;
      try {
        const created = await tx.providerContract.create({
          data: {
            providerId,
            contractNo,
            type,
            name,
            partyA: '庆柬云平台（管理总台）',
            serviceType,
            region: regionPath ?? null,
            ...(type === 'AGENCY' ? { businessMode: 'REGION_EXCLUSIVE', exclusive: true } : {}),
            signStage: 'AWAIT_PROVIDER_SIGN',
            expireDate,
          },
          select: { contractNo: true },
        });
        return created.contractNo;
      } catch (e: any) {
        const code = e?.code;
        const msg = String(e?.message ?? '');
        if (code === 'P2002' || /Unique constraint/i.test(msg)) {
          this.logger.warn(`合同编号冲突重试 ${contractNo}（第 ${i + 1} 次）`);
          continue;
        }
        throw e;
      }
    }
    throw new Error('合同编号生成失败（连续冲突）');
  }

  private async resolveAgentIdInTx(
    tx: Prisma.TransactionClient,
    regionPath: string | null,
  ): Promise<string | null> {
    if (!regionPath) return null;
    const agents = await tx.user.findMany({
      where: { role: 'AGENT', status: 'ACTIVE', regionPath: { not: null } },
      select: { id: true, regionPath: true },
    });
    const hit = agents
      .filter((a) => !!a.regionPath && (regionPath === a.regionPath || regionPath.startsWith(`${a.regionPath}/`)))
      .sort((a, b) => (b.regionPath?.length ?? 0) - (a.regionPath?.length ?? 0))[0];
    return hit?.id ?? null;
  }

  /** 已尝试次数（SETTLE_RETRY + SETTLE_FAILED 记录数） */
  private async countAttempts(applicationId: string): Promise<number> {
    return this.prisma.qualificationTransition.count({
      where: { applicationId, action: { in: ['SETTLE_RETRY', 'SETTLE_FAILED'] } },
    });
  }

  /** 落地失败告警：投递给总台 ADMIN（失败不阻断，仅记日志） */
  private async alertAdmin(applicationId: string, error: string) {
    if (!cfg.escalateToAdmin) return;
    await this.prisma.message.create({
      data: {
        type: 'NOTICE',
        scope: 'OWN',
        targetRole: 'ADMIN',
        title: '资格落地失败待处理',
        content: `申请 ${applicationId.slice(-6).toUpperCase()} 资格落地失败，请前往详情页重试。失败原因：${error}`,
        status: 'PUBLISHED',
        // 系统代投（总台署名）：此前缺该必填字段导致告警投递失败（复核 P7）
        authorRole: 'ADMIN',
        bizType: 'QUALIFICATION',
        bizId: applicationId,
      } as never,
    });
  }
}
