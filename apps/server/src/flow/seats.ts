/**
 * 席位解析（任务 T05 —— 对应开发文档 §10.3 操作级守卫）。
 *
 * 设计要点：
 *   ① **纯函数**：不引入 DI / Prisma / any IO，输入输出显式，便于 §15.4 单测直接覆盖；
 *      由 `FlowPipelineService` 负责把 DB 里的 participants 装配成 `SeatContext` 后调用。
 *   ② **占位符显式化**：动作表里的 `seats` 只有语义占位符（INITIATOR/COUNTERPART/SIGNATORY/OBSERVER）
 *      或角色超级席位（ADMIN）。本模块负责把它**解析成具体的 userId / role 命中判断**，
 *      避免每个调用点各写一份 `actor.id === ticket.initiatorId` 之类的散落逻辑。
 *   ③ **COUNTERPART 的双形态**：
 *        - 已指派人（handlerId 非空）→ 必须本人命中（防止已受理的单被同角色他人顶走）；
 *        - 未指派人（handlerId 为空，队列认领场景）→ 按 **角色** 命中（同席位多方均可认领）。
 *      文档 §10.3「具体 userId 集合（优先）或 role」即此语义。
 *   ④ **SIGNATORY 严格按序**：席位由 `participants.signOrder === ticket.signCursor + 1` 判定
 *      （signOrder 从 1 起、signCursor 从 0 起），配合 §9.2 ⑧ 的条件更新谓词 `signCursor: expected`
 *      构成双保险；非当前位返回 `FLOW_SIGN_ORDER_CONFLICT`（比其他席位拒绝更精确）。
 *
 * ⚠️ **一处受限的超席（有意偏离 §10.3 字面表述，已在文档同步说明）**
 *    文档称「ADMIN 恒为超级席位」。本实现保留该能力，但对 `SIGN` 动作**关闭超席直通**：
 *    签署是法律留痕行为，`FlowSignRecord.signerId` 必须是签署人本人，若允许 ADMIN 代签，
 *    证据链将失去「本人意愿」属性（且无法事后区分）。ADMIN 若本身被列为签署方
 *    （`AGREEMENT_SUPPLEMENT` / `CONTRACT_SIGNING` 常见），仍可经 SIGNATORY 席位正常签署。
 */
import type { FlowAction, FlowKind, FlowSeat, FlowStatus, Role } from '@h5design/flow-core';
import { TRANSITION_ACTIONS, counterpartRolesAt } from '@h5design/flow-core';

/** 参与方行（由 service 从 FlowParticipant 装配后传入） */
export interface SeatParticipant {
  userId: string;
  role: Role;
  seat: FlowSeat;
  /** 非空 = 签署方；1 起升序 */
  signOrder: number | null;
}

/** 席位判定所需的工单最小视图（避免依赖 Prisma 产物，保持内核可单测） */
export interface SeatTicket {
  id: string;
  kind: FlowKind;
  status: FlowStatus;
  initiatorId: string;
  initiatorRole: Role;
  counterpartRole: Role | null;
  handlerId: string | null;
  regionPath: string | null;
  /** 当前签署游标，0 起；signOrder = signCursor + 1 者为当前签署人 */
  signCursor: number;
}

export interface SeatActor {
  id: string;
  role: Role;
  regionPath?: string | null;
}

export interface SeatContext {
  ticket: SeatTicket;
  participants: readonly SeatParticipant[];
  actor: SeatActor;
}

/** 拒绝码：直接对应 §14.4 错误码表，由 service 映射到 HTTP 状态码 */
export type SeatDenialCode =
  | 'FLOW_ROLE_FORBIDDEN'
  | 'FLOW_REGION_FORBIDDEN'
  | 'FLOW_SIGN_ORDER_CONFLICT';

export interface SeatResolution {
  /** actor 在本工单上持有的全部席位（用于 UI 可见性与 §10.2 读矩阵） */
  seats: readonly FlowSeat[];
  allowed: boolean;
  denCode?: SeatDenialCode;
  message?: string;
  /** ADMIN 走超席通道时的审计线索（§10.3「须记录审计」） */
  audit?: { superSeat: true; actorRole: Role; ticketId: string; action: FlowAction };
}

/** 是否路径前缀命中（regionPath 层级树的标准包含判定） */
function covers(actorRegionPath: string | null | undefined, target: string | null): boolean {
  if (!target) return true; // 未绑定辖区的工单不参与辖区过滤
  if (!actorRegionPath) return false;
  return target === actorRegionPath || target.startsWith(`${actorRegionPath}/`);
}

/**
 * 解析 actor 在工单上持有的席位集合。
 *
 * 注意返回的是**事实席位**，不做动作匹配判定；是否可执行某动作见 `authorizeSeats()`。
 */
export function resolveSeats(ctx: SeatContext): readonly FlowSeat[] {
  const { ticket, participants, actor } = ctx;
  const seats = new Set<FlowSeat>();

  // INITIATOR 席位
  const initiatorIds = new Set<string>([ticket.initiatorId]);
  for (const p of participants) if (p.seat === 'INITIATOR') initiatorIds.add(p.userId);
  if (initiatorIds.has(actor.id)) seats.add('INITIATOR');

  // COUNTERPART 席位：先角色、再委派
  const counterpartRoles = counterpartRolesAt(ticket.kind, ticket.status);
  const roleMatched = counterpartRoles.includes(actor.role);
  if (roleMatched) {
    if (ticket.handlerId) {
      if (ticket.handlerId === actor.id) seats.add('COUNTERPART');
    } else {
      // 队列认领：同角色任一成员均可命中（真正互斥交给条件更新 + 幂等键，§9.6）
      seats.add('COUNTERPART');
    }
  }
  // 显式委派给非该席位角色的人也允许（如 ADMIN 指定某个 AGENT 具体经办）
  if (ticket.handlerId && ticket.handlerId === actor.id) seats.add('COUNTERPART');

  // OBSERVER 席位
  if (participants.some((p) => p.seat === 'OBSERVER' && p.userId === actor.id)) {
    seats.add('OBSERVER');
  }

  return [...seats];
}

/** 当前待签署的参与者（signOrder === signCursor + 1）；无则 null（末位已签完或无需签署） */
export function currentSigner(
  ticket: Pick<SeatTicket, 'signCursor'>,
  participants: readonly SeatParticipant[],
): SeatParticipant | null {
  const want = ticket.signCursor + 1;
  const hit = participants.filter((p) => p.signOrder === want);
  if (hit.length === 0) return null;
  if (hit.length > 1) {
    // 同一签署位多人 → 定义异常，取第一个并在调用方告警（§不变量 I-4 的防线）
    return hit[0];
  }
  return hit[0];
}

/** 签署顺序是否重叠 / 有缺口（CREATE 时校验用，防错配导致单据卡死在 SIGNING） */
export function validateSignOrder(participants: readonly SeatParticipant[]): boolean {
  const orders = participants
    .filter((p) => p.signOrder !== null)
    .map((p) => p.signOrder as number)
    .sort((a, b) => a - b);
  if (orders.length === 0) return false;
  if (new Set(orders).size !== orders.length) return false;
  return orders.every((o, i) => o === i + 1);
}

/**
 * 动作授权判定：合并「动作允许的席位 / 角色」「actor 实际席位」「辖区守卫」。
 *
 * 判定顺序（§9.2 ③→④，故意先角色后辖区，避免向跨辖区者泄露「你其实有权限」的信息）：
 *   ① systemOnly 动作拒绝任何人工 actor；
 *   ② 动作 seats 与 actor 席位 / 角色求交；
 *   ③ AGENT 角色叠加辖区前缀守卫。
 */
export function authorizeSeats(action: FlowAction, ctx: SeatContext): SeatResolution {
  const meta = TRANSITION_ACTIONS[action];
  const { actor, ticket } = ctx;
  const seats = resolveSeats(ctx);

  // ① 系统专属动作（EXPIRE）：人工一律拒绝
  if (meta.systemOnly) {
    return {
      seats,
      allowed: false,
      denCode: 'FLOW_ROLE_FORBIDDEN',
      message: `动作 ${action} 仅允许系统定时器触发`,
    };
  }

  // ② SIGN：关闭超席直通（见文件头说明），只认当前签署位本人
  if (action === 'SIGN') {
    const signer = currentSigner(ticket, ctx.participants);
    if (!signer || signer.userId !== actor.id) {
      return {
        seats,
        allowed: false,
        denCode: 'FLOW_SIGN_ORDER_CONFLICT',
        message: '当前不在你的签署位，请等待前序签署方完成',
      };
    }
    return { seats: ['SIGNATORY'], allowed: true };
  }

  // DECLINE_SIGN 同理：拒签也是签署人本人的意思表示
  if (action === 'DECLINE_SIGN') {
    const signer = currentSigner(ticket, ctx.participants);
    if (!signer || signer.userId !== actor.id) {
      return {
        seats,
        allowed: false,
        denCode: 'FLOW_SIGN_ORDER_CONFLICT',
        message: '当前不在你的签署位',
      };
    }
    return { seats: ['SIGNATORY'], allowed: true };
  }

  // ③ ADMIN 超级席位（SIGN / DECLINE_SIGN 已在上面排除）
  if (actor.role === 'ADMIN' && (meta.seats as readonly string[]).includes('ADMIN')) {
    return {
      seats,
      allowed: true,
      audit: { superSeat: true, actorRole: actor.role, ticketId: ticket.id, action },
    };
  }

  // ④ 席位 / 角色求交
  const seatHit = meta.seats.filter((s) => (seats as readonly string[]).includes(s as string));
  const roleHit = (meta.seats as readonly string[]).includes(actor.role);
  if (seatHit.length === 0 && !roleHit) {
    return {
      seats,
      allowed: false,
      denCode: 'FLOW_ROLE_FORBIDDEN',
      message: `席位不匹配：${action} 需要 ${meta.seats.join('|')}`,
    };
  }

  // ⑤ 辖区守卫：AGENT 只能操作自己辖区前缀内的工单
  if (actor.role === 'AGENT' && !covers(actor.regionPath, ticket.regionPath)) {
    return {
      seats,
      allowed: false,
      denCode: 'FLOW_REGION_FORBIDDEN',
      message: '跨辖区操作被拒绝',
    };
  }

  return { seats, allowed: true };
}
