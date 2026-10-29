import type { ActorRole, QualificationStatus } from './types';

/** 状态取值（顺序即主链路推进顺序，终态在后） */
export const QUALIFICATION_STATUS = [
  'FIRST_PENDING',
  'FIRST_PASSED',
  'FINAL_PENDING',
  'APPROVED',
  'REJECTED',
  'WITHDRAWN',
] as const satisfies readonly QualificationStatus[];

/** 终态集合：进入后不可再流转，唯一出路是「重提建新单」 */
export const TERMINAL_STATUSES: readonly QualificationStatus[] = ['APPROVED', 'REJECTED', 'WITHDRAWN'];

/** 非终态集合（超时扫描、催办、撤回窗口的判定依据） */
export const ACTIVE_STATUSES: readonly QualificationStatus[] = [
  'FIRST_PENDING',
  'FIRST_PASSED',
  'FINAL_PENDING',
];

export interface StatusMeta {
  /** 中文术语（审批端直接展示；申请端可换 i18n key） */
  label: string;
  /** i18n key（申请端 web 使用） */
  i18nKey: string;
  /** 语义色板：ok=通过 / warn=处理中 / info=等待申请人 / bad=失败 / muted=取消 */
  tone: 'ok' | 'warn' | 'info' | 'bad' | 'muted';
  /** 是否终态 */
  terminal: boolean;
  /** 当前责任方；终态为 null */
  responsible: ActorRole | null;
  /** 待办文案 key */
  todoKey: string;
  /** 所属审核环节 */
  stage: 'SUBMIT' | 'FIRST_REVIEW' | 'MATERIAL' | 'FINAL_REVIEW' | 'SETTLE';
}

/** 状态注册表 —— 双端状态文案的唯一真源（消灭 4 份各自为政的 map） */
export const STATUS_META: Record<QualificationStatus, StatusMeta> = {
  FIRST_PENDING: {
    label: '待初审',
    i18nKey: 'userCenter.apply.status.firstPending',
    tone: 'warn',
    terminal: false,
    responsible: 'AGENT',
    todoKey: 'todo.firstReview',
    stage: 'FIRST_REVIEW',
  },
  FIRST_PASSED: {
    label: '待补资料',
    i18nKey: 'userCenter.apply.status.firstPassed',
    tone: 'info',
    terminal: false,
    responsible: 'USER',
    todoKey: 'todo.material',
    stage: 'MATERIAL',
  },
  FINAL_PENDING: {
    label: '待终审',
    i18nKey: 'userCenter.apply.status.finalPending',
    tone: 'warn',
    terminal: false,
    responsible: 'ADMIN',
    todoKey: 'todo.finalReview',
    stage: 'FINAL_REVIEW',
  },
  APPROVED: {
    label: '已通过',
    i18nKey: 'userCenter.apply.status.approved',
    tone: 'ok',
    terminal: true,
    responsible: null,
    todoKey: 'todo.done',
    stage: 'SETTLE',
  },
  REJECTED: {
    label: '已驳回',
    i18nKey: 'userCenter.apply.status.rejected',
    tone: 'bad',
    terminal: true,
    responsible: null,
    todoKey: 'todo.resubmit',
    stage: 'SETTLE',
  },
  WITHDRAWN: {
    label: '已撤回',
    i18nKey: 'userCenter.apply.status.withdrawn',
    tone: 'muted',
    terminal: true,
    responsible: null,
    todoKey: 'todo.resubmit',
    stage: 'SETTLE',
  },
};

export function isTerminal(status: string): boolean {
  return TERMINAL_STATUSES.includes(status as QualificationStatus);
}

export function isActive(status: string): boolean {
  return ACTIVE_STATUSES.includes(status as QualificationStatus);
}

/** 安全取状态元信息：未知状态回落为原值展示，避免 undefined 崩溃 */
export function statusMeta(status: string): StatusMeta & { raw: string } {
  const meta = (STATUS_META as Record<string, StatusMeta>)[status];
  return meta
    ? { ...meta, raw: status }
    : {
        label: status,
        i18nKey: 'userCenter.apply.status.unknown',
        tone: 'muted',
        terminal: false,
        responsible: null,
        todoKey: 'todo.unknown',
        stage: 'SUBMIT',
        raw: status,
      };
}
