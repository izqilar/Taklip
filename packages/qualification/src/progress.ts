import { SLA_HOURS, slaHoursOf } from './sla';
import { STATUS_META, statusMeta, isTerminal } from './status';
import type {
  PipelinePhase,
  PipelineProgress,
  PipelineStage,
  PipelineStep,
  SettleStatus,
  StepState,
} from './types';

/** 五步链路定义（顺序固定，与 2.3 节阶段映射表一致） */
export const PIPELINE_STEPS: { step: number; stage: PipelineStage }[] = [
  { step: 1, stage: 'SUBMIT' },
  { step: 2, stage: 'FIRST_REVIEW' },
  { step: 3, stage: 'MATERIAL' },
  { step: 4, stage: 'FINAL_REVIEW' },
  { step: 5, stage: 'SETTLE' },
];

export interface ProgressInput {
  status: string;
  materialSubmittedAt?: string | Date | null;
  settleStatus?: SettleStatus | string | null;
  /** 进入**当前状态**的时间（服务端由 stageEnteredAt 字段或最新 transition 提供） */
  stageEnteredAt?: string | Date | null;
  /** 各步完成时间（服务端从 transitions 装配；缺失时步骤仍显示 DONE，仅无时间） */
  stageTimes?: Partial<Record<PipelineStage, string | Date | null>>;
  /** 终态：链路中断于哪个环节（服务端依据最后一条 transition 的 fromStatus 判定） */
  interruptedStage?: PipelineStage | null;
  /** 各步操作人展示名 */
  stageActors?: Partial<Record<PipelineStage, string | null>>;
  /** SLA 覆盖（服务端配置） */
  slaOverride?: Partial<Record<PipelineStage, number>>;
  now?: Date;
}

function toISO(v: string | Date | null | undefined): string | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** 由「最后一条流转的起始状态」反推终态中断于哪个环节 */
export function resolveInterruptedStage(lastFromStatus: string | null | undefined): PipelineStage {
  switch (lastFromStatus) {
    case 'FIRST_PENDING':
      return 'FIRST_REVIEW';
    case 'FIRST_PASSED':
      return 'MATERIAL';
    case 'FINAL_PENDING':
      return 'FINAL_REVIEW';
    default:
      return 'SUBMIT';
  }
}

/**
 * 进度 = f(status, settleStatus, materialSubmittedAt) —— 纯函数，双端共用。
 *
 * 不变量：同一 (status, settleStatus) 在三端算出的 currentStep / percent / phase 必须一致。
 */
export function computeProgress(input: ProgressInput): PipelineProgress {
  const now = input.now ?? new Date();
  const meta = statusMeta(input.status);
  const settle = (input.settleStatus ?? 'NONE') as SettleStatus;
  const stageTimes = input.stageTimes ?? {};
  const stageActors = input.stageActors ?? {};

  let phase: PipelinePhase;
  let activeStep: number;
  let failedStep: number | null = null;

  switch (input.status) {
    case 'FIRST_PENDING':
      phase = 'ACTIVE';
      activeStep = 2;
      break;
    case 'FIRST_PASSED':
      phase = 'ACTIVE';
      activeStep = 3;
      break;
    case 'FINAL_PENDING':
      phase = 'ACTIVE';
      activeStep = 4;
      break;
    case 'APPROVED':
      if (settle === 'FAILED') {
        phase = 'FAILED';
        activeStep = 5;
        failedStep = 5;
      } else {
        phase = 'SUCCESS';
        activeStep = 5;
      }
      break;
    case 'REJECTED':
      phase = 'FAILED';
      activeStep = stageIndex(input.interruptedStage ?? 'FIRST_REVIEW');
      failedStep = activeStep;
      break;
    case 'WITHDRAWN':
      phase = 'CANCELLED';
      activeStep = stageIndex(input.interruptedStage ?? 'FIRST_REVIEW');
      break;
    default:
      phase = 'ACTIVE';
      activeStep = 1;
  }

  // SETTLE 环节进行中（APPROVED 且落地未完成）不算 DONE
  const settleDone = input.status === 'APPROVED' && settle === 'DONE';

  const steps: PipelineStep[] = PIPELINE_STEPS.map(({ step, stage }) => {
    let state: StepState = 'PENDING';
    if (failedStep !== null && step === failedStep) state = 'FAILED';
    else if (phase === 'CANCELLED' && step === activeStep) state = 'PENDING';
    else if (step < activeStep) state = 'DONE';
    else if (step === activeStep) state = phase === 'SUCCESS' || settleDone ? 'DONE' : 'ACTIVE';
    else state = 'PENDING';

    // APPROVED 未落地完成：第 5 步保持 ACTIVE（PENDING 表示「还没走到」语义更弱，
    // 这里用 ACTIVE 便于前端展示「权益开通中」）
    if (stage === 'SETTLE' && input.status === 'APPROVED' && settle !== 'DONE') {
      state = settle === 'FAILED' ? 'FAILED' : 'ACTIVE';
    }

    const isActive = state === 'ACTIVE';
    const sla = slaHoursOf(stage, input.slaOverride);
    const entered = isActive ? toISO(input.stageEnteredAt) : toISO(stageTimes[stage]);
    let dueAt: string | null = null;
    let overdue = false;
    if (isActive && sla > 0 && entered) {
      const due = new Date(new Date(entered).getTime() + sla * 3600_000);
      dueAt = due.toISOString();
      overdue = due.getTime() < now.getTime();
    }

    return {
      step,
      stage,
      state,
      at: entered,
      actorName: stageActors[stage] ?? null,
      overdue,
      dueAt,
    };
  });

  // 材料前置（M3）兼容：FIRST_PENDING 且材料已随申请提交 → 步骤 3 显示 DONE
  if (input.status === 'FIRST_PENDING' && input.materialSubmittedAt) {
    const s3 = steps.find((s) => s.stage === 'MATERIAL');
    if (s3) {
      s3.state = 'DONE';
      s3.at = toISO(input.materialSubmittedAt);
    }
  }

  const percent =
    phase === 'SUCCESS' || settleDone
      ? 100
      : Math.round(((activeStep - 1) / PIPELINE_STEPS.length) * 100);

  const responsible =
    input.status === 'APPROVED' && settle === 'FAILED' ? 'ADMIN' : meta.responsible;
  const todoKey =
    input.status === 'APPROVED' && settle === 'FAILED' ? 'todo.settleRetry' : meta.todoKey;

  return {
    currentStep: activeStep,
    totalSteps: PIPELINE_STEPS.length,
    percent,
    responsible,
    todoKey,
    phase,
    steps,
  };
}

function stageIndex(stage: PipelineStage): number {
  return PIPELINE_STEPS.find((s) => s.stage === stage)?.step ?? 1;
}

/** 默认 SLA 常量再导出，便于前端直接引用 */
export { SLA_HOURS, STATUS_META, statusMeta, isTerminal };
