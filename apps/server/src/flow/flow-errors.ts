/**
 * 流转错误码（任务 T14 —— 对应文档 §14.4 错误码表，15 条）。
 *
 * 统一在这里抛出，是为了让「HTTP 状态」与「业务 code」的对应只有一处定义：
 * 控制器不必关心业务语义，前端也不必靠 400 再去猜是哪种错。
 * 写法沿用仓库既有约定（interaction-validate.ts）：`new XxxException({ code, message })`。
 */
import {
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
  NotFoundException,
  PayloadTooLargeException,
  ForbiddenException,
} from '@nestjs/common';

export const FLOW_ERROR_CODES = [
  'FLOW_INVALID_ACTION',
  'FLOW_REASON_REQUIRED',
  'FLOW_REASON_CODE_INVALID',
  'FLOW_ATTACHMENT_REQUIRED',
  'FLOW_ATTACHMENT_TYPE_INVALID',
  'FLOW_ATTACHMENT_NOT_OWNED',
  'FLOW_ROLE_FORBIDDEN',
  'FLOW_REGION_FORBIDDEN',
  'FLOW_TICKET_NOT_FOUND',
  'FLOW_STATE_CONFLICT',
  'FLOW_SIGN_ORDER_CONFLICT',
  'FLOW_ALREADY_SIGNED',
  'FLOW_TERMINAL_STATE',
  'FLOW_ATTACHMENT_TOO_LARGE',
  'FLOW_CODE_EXHAUSTED',
] as const;

export type FlowErrorCode = (typeof FLOW_ERROR_CODES)[number];

const erg = (code: FlowErrorCode, message: string) => ({ code, message });

export function badRequest(code: FlowErrorCode, message: string): BadRequestException {
  return new BadRequestException(erg(code, message));
}
export function forbidden(code: FlowErrorCode, message: string): ForbiddenException {
  return new ForbiddenException(erg(code, message));
}
export function conflict(code: FlowErrorCode, message: string): ConflictException {
  return new ConflictException(erg(code, message));
}
export function notFound(code: FlowErrorCode, message: string): NotFoundException {
  return new NotFoundException(erg(code, message));
}
export function tooLarge(code: FlowErrorCode, message: string): PayloadTooLargeException {
  return new PayloadTooLargeException(erg(code, message));
}
export function serverFault(code: FlowErrorCode, message: string): InternalServerErrorException {
  return new InternalServerErrorException(erg(code, message));
}

/* ───────── 语义化构造器（调用点不再手写字符串） ───────── */

export function invalidAction(action: string, status: string) {
  return badRequest('FLOW_INVALID_ACTION', `状态 ${status} 下不可执行 ${action}，请刷新后重试`);
}
export function reasonRequired(action: string) {
  return badRequest('FLOW_REASON_REQUIRED', `动作 ${action} 必须填写原因`);
}
export function reasonCodeInvalid(code: string) {
  return badRequest('FLOW_REASON_CODE_INVALID', `原因码 ${code} 不在码表内`);
}
export function attachmentRequired(action: string) {
  return badRequest('FLOW_ATTACHMENT_REQUIRED', `动作 ${action} 必须携带附件`);
}
export function attachmentTypeInvalid(detail: string) {
  return badRequest('FLOW_ATTACHMENT_TYPE_INVALID', `附件类型/内容校验未通过：${detail}`);
}
export function attachmentNotOwned() {
  return badRequest('FLOW_ATTACHMENT_NOT_OWNED', '附件不属于当前用户或已被绑定，请重新上传');
}
export function attachmentTooLarge(limitMb: number) {
  return tooLarge('FLOW_ATTACHMENT_TOO_LARGE', `附件超出类别上限 ${limitMb}MB`);
}
export function roleForbidden(msg: string) {
  return forbidden('FLOW_ROLE_FORBIDDEN', msg);
}
export function regionForbidden() {
  return forbidden('FLOW_REGION_FORBIDDEN', '跨辖区操作被拒绝');
}
export function ticketNotFound() {
  return notFound('FLOW_TICKET_NOT_FOUND', '工单不存在或不可见');
}
export function stateConflict(msg = '工单状态已变更，请刷新后重试') {
  return conflict('FLOW_STATE_CONFLICT', msg);
}
export function signOrderConflict(msg = '当前不在你的签署位，请等待前序签署方完成') {
  return conflict('FLOW_SIGN_ORDER_CONFLICT', msg);
}
export function alreadySigned() {
  return conflict('FLOW_ALREADY_SIGNED', '该用户已签署本工单');
}
export function terminalState(status: string) {
  return conflict('FLOW_TERMINAL_STATE', `工单已处于终态 ${status}，不可再流转`);
}
export function codeExhausted(attempts: number) {
  return serverFault('FLOW_CODE_EXHAUSTED', `单号生成重试 ${attempts} 次仍撞号，请联系管理员`);
}

/**
 * 催办冷却 —— §14.4 表未列出的第 16 个错误码，实现 §14.1「催办（受冷却）」时必须补充：
 * 复用 403 语义，但不与席位越权共用 FLOW_ROLE_FORBIDDEN（前端需要区分处置方式）。
 */
export function remindCooldown(hours: number) {
  return forbidden('FLOW_REMIND_COOLDOWN' as FlowErrorCode, `催办冷却 ${hours} 小时内不可重复`);
}
