import { BadRequestException } from '@nestjs/common';

/** 互动类型（全大写枚举，与 schema ActivityInteraction.type 一致） */
export const INTERACTION_TYPES = ['BLESSING', 'GIFT', 'CHECKIN'] as const;
export type InteractionType = (typeof INTERACTION_TYPES)[number];

export interface InteractionInput {
  type: InteractionType;
  content: string | null;
  amountCents: number | null;
  isAnonymous: boolean;
}

/**
 * 校验并归一化互动输入：
 *  - type 必须是 BLESSING / GIFT / CHECKIN（大小写不敏感，归一到全大写）；
 *  - GIFT 必须有非负整数 amountCents（平台铁律：金额一律以分存整数）；
 *  - BLESSING 必须有 content（祝福语）；
 *  - 任意类型 content 不得超过 500 字符。
 */
export function validateInteractionInput(raw: {
  type?: unknown;
  content?: unknown;
  amountCents?: unknown;
  isAnonymous?: unknown;
}): InteractionInput {
  const type = (raw.type ?? '').toString().trim().toUpperCase();
  if (!INTERACTION_TYPES.includes(type as InteractionType)) {
    throw new BadRequestException({
      code: 'INVALID_INTERACTION_TYPE',
      message: `互动类型必须是 ${INTERACTION_TYPES.join('/')}`,
    });
  }

  let content: string | null = null;
  if (raw.content !== undefined && raw.content !== null) {
    content = (raw.content as string).toString().trim();
    if (content.length > 500) {
      throw new BadRequestException({ code: 'CONTENT_TOO_LONG', message: '内容不得超过 500 个字符' });
    }
  }

  let amountCents: number | null = null;
  if (raw.amountCents !== undefined && raw.amountCents !== null && raw.amountCents !== '') {
    const n = Number(raw.amountCents);
    if (!Number.isInteger(n) || n < 0) {
      throw new BadRequestException({ code: 'INVALID_AMOUNT', message: '礼金金额须为非负整数（单位：分）' });
    }
    amountCents = n;
  }

  // —— 类型联动必填 ——
  if (type === 'BLESSING' && !content) {
    throw new BadRequestException({ code: 'CONTENT_REQUIRED', message: '祝福内容必填' });
  }
  if (type === 'GIFT' && amountCents === null) {
    throw new BadRequestException({ code: 'AMOUNT_REQUIRED', message: '随礼金额必填（以分计）' });
  }

  return { type: type as InteractionType, content, amountCents, isAnonymous: raw.isAnonymous === true };
}
