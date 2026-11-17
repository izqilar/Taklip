/**
 * FlowTicket 资源级数据作用域（任务 T06 —— 对应文档 §10.1 / §10.2）。
 *
 * 与既有 `buildDataScope()`（`common/interceptors/data-scope.interceptor.ts:27`）的关系：
 *   · 既有版本返回 `Prisma.UserWhereInput`（**用户维度**），用于「我能管理哪些用户」；
 *   · 本版本返回 `Prisma.FlowTicketWhereInput`（**资源维度**），用于「我能看见哪些工单」。
 *   二者不是替代关系：用户级作用域管的是「花名册」，工单级作用域管的是「单据」。
 *   刻意不加 `userId { in: ... }` 之类的间接过滤——工单的可见性应**直接由其自身字段**判定，
 *   避免「工单可见但其参与者已注销 / 已换辖区」之类穿越。
 *
 * 三条谓词（§10.1 原文）：
 *   ADMIN              → {}                                    （ALL）
 *   AGENT              → regionPath 前缀匹配自身辖区            （REGION）
 *   USER/SP            → initiatorId 命中 或 参与方命中          （SELF）
 *
 * 安全性补充（实现细节，文档未展开）：
 *   AGENT 自身没有绑定 regionPath 时**不得**退化成全量可见（那是提权），
 *   退化为「参与者命中」的最窄集合 —— 宁可少给，不可多给。
 */
import type { Prisma } from '../../prisma/prisma-client';
import type { JwtUser } from '../common/types/jwt-user';
import { FLOW_TERMINAL_STATUSES } from '@h5design/flow-core';

/** ALL 作用域的空对象常量：显式标记「无过滤」，避免与「忘记加条件」混淆 */
export const ALL_SCOPE: Prisma.FlowTicketWhereInput = {};

/** SELF 谓语：我是发起方，或我是参与方（含观察员 / 签署方） */
function selfScope(userId: string): Prisma.FlowTicketWhereInput {
  return {
    OR: [{ initiatorId: userId }, { participants: { some: { userId } } }],
  };
}

/** REGION 谓语：辖区前缀命中（自己作为 (共)参与方的单据永远可见） */
function regionScope(user: JwtUser): Prisma.FlowTicketWhereInput {
  return {
    OR: [
      // 空辖区绝不退化成 `{ startsWith: null }`（Prisma 直接抛错），也不得退化成全量可见。
      ...(user.regionPath ? [{ regionPath: { startsWith: user.regionPath } }] : []),
      { participants: { some: { userId: user.id } } },
    ],
  };
}

/**
 * 计算 FlowTicket 的读取谓词。务必在所有列表 / 详情查询里合并：
 *   `prisma.flowTicket.findMany({ where: { ...scope, ...filters } })`
 */
export function buildFlowScope(user: JwtUser): Prisma.FlowTicketWhereInput {
  if (user.role === 'ADMIN') return ALL_SCOPE;
  if (user.role === 'AGENT') {
    return user.regionPath ? regionScope(user) : selfScope(user.id);
  }
  return selfScope(user.id);
}

/** 把调用方输入的过滤条件合并进作用域（禁止覆盖 AND 分支） */
export function mergeFlowScope(
  user: JwtUser,
  filters: Prisma.FlowTicketWhereInput = {},
): Prisma.FlowTicketWhereInput {
  const scope = buildFlowScope(user);
  const and: Prisma.FlowTicketWhereInput[] = [filters];
  if (Object.keys(scope).length > 0) and.push(scope);
  return and.length === 1 ? filters : { AND: and };
}

/**
 * 三视图任务的额外谓词（§14.3`view`）—— 作用域只负责「能不能看」，
 * 视图负责「以什么口径看」，二者不可混为一谈：
 *   initiated → 我发起的
 *   handled   → 指派给我处理 / 辖内待办
 *   watch     → 我参与的（含观察员）
 */
export function viewPredicate(
  user: JwtUser,
  view: 'initiated' | 'handled' | 'watch' = 'initiated',
): Prisma.FlowTicketWhereInput {
  switch (view) {
    case 'initiated':
      return { initiatorId: user.id };
    case 'handled':
      // 决策 12 / R6：镜像单（mirrorOnly）无具体 handler，受理方按角色/辖区路由。
      // 不扩展则 AGENT 在「待办」视图看不到辖内无 handler 的镜像单 —— 复刻「无审核入口」同款问题。
      // 故 handled 视图 =「指给我处理的」∪「辖内（AGENT）/全域（ADMIN）未分配且非终态的」。
      if (user.role === 'ADMIN' || user.role === 'AGENT') {
        const unassigned: Prisma.FlowTicketWhereInput = {
          handlerId: null,
          status: { notIn: [...FLOW_TERMINAL_STATUSES] },
        };
        if (user.role === 'AGENT') {
          // REGION：辖内前缀 + AGENT 自身参与方永远可见（宁可少给）。
          // 辖区为空（含 ADMIN 视察折算时字段缺失的历史路径）时只保留最窄的
          // 「指派给我 / 我参与」两支，绝不生成 `{ startsWith: null }` 触发 Prisma 500。
          if (!user.regionPath) {
            return {
              OR: [{ handlerId: user.id }, { participants: { some: { userId: user.id } } }],
            };
          }
          return {
            OR: [
              { handlerId: user.id },
              {
                AND: [
                  { regionPath: { startsWith: user.regionPath } },
                  unassigned,
                ],
              },
              { participants: { some: { userId: user.id } } },
            ],
          };
        }
        // ADMIN（ALL）：全域未分配且非终态
        return {
          OR: [{ handlerId: user.id }, unassigned, { participants: { some: { userId: user.id } } }],
        };
      }
      // USER / SERVICE_PROVIDER 的两支待办：
      //   ① 指派给我的（handlerId 命中）；
      //   ② **镜像单受理席位**。mirrorOnly 投影单按设计 handlerId=null
      //      （见 team-join-flow-mirror.service.ts：刻意不传 counterpartId，
      //       避免把 handlerId 写成 owner 改变「待分配镜像单」口径），
      //      受理方仅以 COUNTERPART 席位落在 FlowParticipant。
      //      典型：服务商 owner 就是 TEAM_JOIN 团队加入申请的受理方 ——
      //      团队管理队列里有「待接收」申请，但旧口径只认 handlerId，
      //      会让其流转中心「待我处理」恒空（阿迪力 / JA-20261105-9DM7）。
      //   三重限定是刻意的：seat=COUNTERPART 排除「我发起的」，
      //   handlerId=null 排除已指派他人的单，status=PENDING 排除已办结单，
      //   保证 handled 不退化成 watch（把全部参与单都塞进待办）。
      return {
        OR: [
          { handlerId: user.id },
          {
            AND: [
              { handlerId: null },
              { participants: { some: { userId: user.id, seat: 'COUNTERPART' } } },
              { status: 'PENDING' },
            ],
          },
        ],
      };
    case 'watch':
      return { participants: { some: { userId: user.id } } };
    default:
      return { initiatorId: user.id };
  }
}

/** 可见 / 不可见的统一出口：不可见一律 404，不泄露存在性（§10.2） */
export class FlowTicketNotFoundError extends Error {
  constructor() {
    super('工单不存在或不可见');
    this.name = 'FlowTicketNotFoundError';
  }
}
