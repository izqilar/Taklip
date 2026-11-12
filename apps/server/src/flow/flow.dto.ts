/**
 * 接口契约校验（任务 T25 —— 对应文档 §14.2 / §14.3）。
 *
 * 集中放这里而不是散在控制器里，理由与服务端其它模块的 lint 约定一致：
 * 「入参形状」是契约的一部分，应当在**单一位置**被断言，避免同一约束在多处各写一遍、
 * 改了一处漏了另一处（典型的 400 语义漂移）。
 *
 * 所有非法入参统一落到 §14.4 的错误码，由 `flow-errors` 映射到对应 HTTP 状态。
 */
import { BadRequestException } from '@nestjs/common';
import {
  FLOW_ACTIONS,
  FLOW_ATTACHMENT_CATEGORIES,
  FLOW_KINDS,
  FLOW_STATUSES,
} from '@h5design/flow-core';
import type { FlowAction, FlowAttachmentCategory, FlowKind, FlowStatus } from '@h5design/flow-core';
import { flowConfig } from './flow.config';

const bad = (code: string, message: string): never => {
  throw new BadRequestException({ code, message });
};

/** 数组入参（兼容逗号分隔与重复键两种写法） */
function toList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === 'string' && v.trim()) return v.split(',').map((s) => s.trim()).filter(Boolean);
  return [];
}

/** 四个平台角色（与 JwtUser.role 同源，避免依赖 Prisma 产物） */
export type FourRole = 'USER' | 'SERVICE_PROVIDER' | 'AGENT' | 'ADMIN';

export interface ParsedTransitionBody {
  action: FlowAction;
  reason?: string | null;
  reasonCode?: string | null;
  attachments: Array<{ assetId: string; category: FlowAttachmentCategory; label?: string | null }>;
  expectedVersion?: number;
  idempotencyKey?: string | null;
  handlerId?: string | null;
  closedReason?: string | null;
  signers?: Array<{ userId: string; role: FourRole; signOrder: number }>;
}

export function parseTransitionBody(body: Record<string, unknown>): ParsedTransitionBody {
  const raw = body ?? {};
  const action = String(raw.action ?? '');
  if (!(FLOW_ACTIONS as readonly string[]).includes(action)) {
    bad('FLOW_INVALID_ACTION', `未知流转动作 ${action || '(空)'}`);
  }
  const reasonRaw = raw.reason == null ? null : String(raw.reason);
  if (reasonRaw && reasonRaw.length > flowConfig.maxReasonLength) {
    bad('FLOW_REASON_REQUIRED', `原因不得超过 ${flowConfig.maxReasonLength} 字`);
  }
  const reasonCode = raw.reasonCode == null ? null : String(raw.reasonCode);

  const attachments = (Array.isArray(raw.attachments) ? raw.attachments : []).map((a: unknown) => {
    const it = (a ?? {}) as Record<string, unknown>;
    const assetId = String(it.assetId ?? '');
    const category = String(it.category ?? '');
    if (!assetId) bad('FLOW_ATTACHMENT_NOT_OWNED', '附件 assetId 缺失');
    if (!(FLOW_ATTACHMENT_CATEGORIES as readonly string[]).includes(category)) {
      bad('FLOW_ATTACHMENT_TYPE_INVALID', `未知附件类别 ${category || '(空)'}`);
    }
    return {
      assetId,
      category: category as FlowAttachmentCategory,
      label: it.label == null ? null : String(it.label),
    };
  });

  let expectedVersion: number | undefined;
  if (raw.expectedVersion !== undefined && raw.expectedVersion !== null) {
    const n = Number(raw.expectedVersion);
    if (!Number.isInteger(n) || n < 0) bad('FLOW_STATE_CONFLICT', 'expectedVersion 必须为非负整数');
    expectedVersion = n;
  }

  const signers = Array.isArray(raw.signers)
    ? (raw.signers as unknown[]).map((s: unknown) => {
        const it = (s ?? {}) as Record<string, unknown>;
        return {
          userId: String(it.userId ?? ''),
          role: String(it.role ?? '') as FourRole,
          signOrder: Number(it.signOrder),
        };
      })
    : undefined;

  return {
    action: action as FlowAction,
    reason: reasonRaw,
    reasonCode,
    attachments,
    expectedVersion,
    idempotencyKey: raw.idempotencyKey == null ? null : String(raw.idempotencyKey),
    handlerId: raw.handlerId == null ? null : String(raw.handlerId),
    closedReason: raw.closedReason == null ? null : String(raw.closedReason),
    signers,
  };
}

export interface ParsedCreateBody {
  kind: FlowKind;
  title: string;
  summary?: string | null;
  regionPath?: string | null;
  priority: number;
  bizDomain?: string | null;
  bizId?: string | null;
  counterpartId?: string | null;
  counterpartRole?: 'USER' | 'SERVICE_PROVIDER' | 'AGENT' | 'ADMIN' | null;
  participants: Array<{
    userId: string;
    role: 'USER' | 'SERVICE_PROVIDER' | 'AGENT' | 'ADMIN';
    seat: 'INITIATOR' | 'COUNTERPART' | 'OBSERVER';
    signOrder?: number | null;
  }>;
  attachments: Array<{ assetId: string; category: FlowAttachmentCategory; label?: string | null }>;
}

export function parseCreateBody(body: Record<string, unknown>): ParsedCreateBody {
  const raw = body ?? {};
  const kind = String(raw.kind ?? '');
  if (!(FLOW_KINDS as readonly string[]).includes(kind)) {
    bad('FLOW_INVALID_ACTION', `未知业务类型 ${kind || '(空)'}`);
  }
  const title = String(raw.title ?? '').trim();
  if (!title) bad('FLOW_INVALID_ACTION', '标题不能为空');
  if (title.length > 120) bad('FLOW_INVALID_ACTION', '标题不得超过 120 字');

  const priority = raw.priority == null ? 0 : Number(raw.priority);
  if (!Number.isInteger(priority)) bad('FLOW_INVALID_ACTION', 'priority 必须为整数');

  return {
    kind: kind as FlowKind,
    title,
    summary: raw.summary == null ? null : String(raw.summary),
    regionPath: raw.regionPath == null ? null : String(raw.regionPath),
    priority,
    bizDomain: raw.bizDomain == null ? null : String(raw.bizDomain),
    bizId: raw.bizId == null ? null : String(raw.bizId),
    counterpartId: raw.counterpartId == null ? null : String(raw.counterpartId),
    counterpartRole: (raw.counterpartRole == null
      ? null
      : String(raw.counterpartRole)) as ParsedCreateBody['counterpartRole'],
    participants: Array.isArray(raw.participants)
      ? (raw.participants as unknown[]).map((p: unknown) => {
          const it = (p ?? {}) as Record<string, unknown>;
          return {
            userId: String(it.userId ?? ''),
            role: String(it.role ?? '') as 'ADMIN',
            seat: String(it.seat ?? 'OBSERVER') as 'OBSERVER',
            signOrder: it.signOrder == null ? null : Number(it.signOrder),
          };
        })
      : [],
    attachments: (Array.isArray(raw.attachments) ? raw.attachments : []).map((a: unknown) => {
      const it = (a ?? {}) as Record<string, unknown>;
      const assetId = String(it.assetId ?? '');
      const category = String(it.category ?? '');
      if (!assetId) bad('FLOW_ATTACHMENT_NOT_OWNED', '附件 assetId 缺失');
      if (!(FLOW_ATTACHMENT_CATEGORIES as readonly string[]).includes(category)) {
        bad('FLOW_ATTACHMENT_TYPE_INVALID', `未知附件类别 ${category || '(空)'}`);
      }
      return {
        assetId,
        category: category as FlowAttachmentCategory,
        label: it.label == null ? null : String(it.label),
      };
    }),
  };
}

export interface ParsedListQuery {
  where: Record<string, unknown>;
  take: number;
  view: 'initiated' | 'handled' | 'watch';
  /** 原始检索词（来自 ?q=）；单号/标题/ID 之外的「用户名/手机号/昵称」需关联 User 表解析，
   *  故不在本层构造 OR，改由 controller 结合 prisma 统一拼装。 */
  search: string | null;
}

export function parseListQuery(q: Record<string, unknown>): ParsedListQuery {
  const raw = q ?? {};
  const where: Record<string, unknown> = {};

  const kind = raw.kind ? String(raw.kind) : null;
  if (kind) {
    if (!(FLOW_KINDS as readonly string[]).includes(kind)) bad('FLOW_INVALID_ACTION', `未知业务类型 ${kind}`);
    where.kind = kind;
  }
  const statuses = toList(raw.status);
  if (statuses.length) {
    const invalid = statuses.filter((s) => !(FLOW_STATUSES as readonly string[]).includes(s));
    if (invalid.length) bad('FLOW_INVALID_ACTION', `未知状态 ${invalid.join(',')}`);
    where.status = statuses.length === 1 ? statuses[0] : { in: statuses };
  }
  const regionPath = raw.regionPath ? String(raw.regionPath) : null;
  if (regionPath) where.regionPath = { startsWith: regionPath };
  const search = raw.q ? String(raw.q).trim() : null;
  if (search && search.length > 50) bad('FLOW_INVALID_ACTION', '搜索词不得超过 50 字');
  // 检索 OR（单号/标题/ID + 用户名/手机号/昵称）需关联 User 表解析，故不在本层构造，
  // 由 controller 结合 prisma 统一拼装（见 flow.controller.ts list()）。这里仅透传 search。

  const size = raw.size == null ? flowConfig.defaultPageSize : Number(raw.size);
  if (!Number.isInteger(size) || size < 1) bad('FLOW_INVALID_ACTION', 'size 必须为正整数');

  const view = String(raw.view ?? 'initiated');
  return {
    where,
    take: Math.min(size, flowConfig.maxPageSize),
    view: (view === 'handled' || view === 'watch' ? view : 'initiated') as ParsedListQuery['view'],
    search,
  };
}

/** 列表排序（§14.3 sort） */
export function parseSort(sort?: string): Record<string, 'asc' | 'desc'> {
  switch (sort) {
    case 'stageEnteredAt':
      return { stageEnteredAt: 'asc' };
    case 'priority':
      return { priority: 'desc' };
    default:
      return { updatedAt: 'desc' };
  }
}

/**
 * 运营配置覆盖项解析（T26 / §14.1 GET/PUT /api/admin/flow-config）。
 * 仅放行文档 §12 列出的运行期可调项；布尔与数值就地归一，非法交给 FlowConfigService 二次校验。
 */
const CONFIG_NUM_KEYS = [
  'scanIntervalMs',
  'scanPageSize',
  'scanMaxActionsPerRun',
  'remindCooldownHours',
  'orphanTtlHours',
  'defaultPageSize',
  'maxPageSize',
  'maxBatchReview',
] as const;
const CONFIG_BOOL_KEYS = [
  'scanEnabled',
  'expireScanEnabled',
  'escalateToAdmin',
  'notifyStrict',
] as const;

export function parseFlowConfigPatch(body: Record<string, unknown>): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const k of CONFIG_NUM_KEYS) {
    if (body[k] !== undefined) patch[k] = Number(body[k]);
  }
  for (const k of CONFIG_BOOL_KEYS) {
    if (body[k] !== undefined) patch[k] = body[k] === true || body[k] === 'true' || body[k] === 1 || body[k] === '1';
  }
  if (body.slaOverrides !== undefined && body.slaOverrides !== null) {
    if (typeof body.slaOverrides !== 'object') bad('FLOW_INVALID_ACTION', 'slaOverrides 必须为对象');
    patch.slaOverrides = body.slaOverrides;
  }
  if (Object.keys(patch).length === 0) bad('FLOW_INVALID_ACTION', '运营配置覆盖项为空');
  return patch;
}
