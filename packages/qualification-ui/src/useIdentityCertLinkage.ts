/**
 * 「身份认证资料」联动控制器（唯一行为出口）。
 *
 * web 端与运营端四视角共用同一个 hook，因此：
 *  - 输入身份证号 → 解析出生日期 → 计算周岁与档位 → 计算完成后回填；
 *  - 手动改出生日期 → 一致性校验（仅完全一致通过）→ 不一致先出错误提示、
 *    下一节拍再按证件号回填；
 *  - 46 周岁及以上 → 清空有效期日期 + 自动勾选「长期有效」；
 *  - 提示文案、回填时机、校验口径全部由 `@h5design/qualification` 的纯函数决定。
 *
 * 宿主只负责把 `state` / `patch` 接到自己的表单状态（web: form + longTerm；
 * admin: form + longTerm），不得在本 hook 之外再写一份联动分支。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyBirthDateChange,
  applyIdCardChange,
  idCardInputError,
  recomputeIdentityCert,
  systemToday,
  type IdentityCertNotice as Notice,
  type IdentityCertState,
} from '@h5design/qualification';

/** 不一致时「先错误提示、后回填」之间的可观察间隔（同一常量 ⇒ 五视角一致） */
export const IDENTITY_CERT_STAGE_DELAY_MS = 320;

export interface UseIdentityCertLinkageOptions {
  /** 编辑态当前四字段（宿主表单投影） */
  state: IdentityCertState;
  /** 查看态原证件号：仅当本次编辑真的改号时才提示校验位错误（兼容历史脏数据） */
  baselineIdCard: string;
  /** 写回宿主表单；共享模块一次性给出完整四字段，宿主做合并 */
  patch: (next: IdentityCertState) => void;
  /** 计算基准日 YYYY-MM-DD；缺省取本地系统当天，测试可注入 */
  today?: string;
  /** 阶段间隔；缺省 320ms，两端必须一致 */
  stageDelayMs?: number;
}

export interface IdentityCertLinkage {
  notice: Notice | null;
  /** 证件号行内错误（与共享文案同源） */
  idCardError?: string;
  /** 是否存在待执行的「按证件号回填」（用于 E2E 观察两阶段） */
  pending: boolean;
  setIdCard: (v: string) => void;
  setBirthDate: (v: string) => void;
  setExpire: (v: string) => void;
  setLongTerm: (v: boolean) => void;
  /** OCR「识别并填充」写入证件号 / 出生日期时复用同一联动 */
  applyRecognized: (r: { idCard?: string; birthDate?: string }) => void;
  /** 手动触发：按当前证件号重新计算并回填 */
  recompute: () => void;
  /** 进入 / 退出编辑态、保存成功、关闭提示时调用（含定时器清理） */
  clear: () => void;
}

export function useIdentityCertLinkage(opts: UseIdentityCertLinkageOptions): IdentityCertLinkage {
  const { state, baselineIdCard, today = systemToday(), stageDelayMs = IDENTITY_CERT_STAGE_DELAY_MS } = opts;
  const stateRef = useRef(state);
  const patchRef = useRef(opts.patch);
  const todayRef = useRef(today);
  const delayRef = useRef(stageDelayMs);
  stateRef.current = state;
  patchRef.current = opts.patch;
  todayRef.current = today;
  delayRef.current = stageDelayMs;

  const [notice, setNotice] = useState<Notice | null>(null);
  const [pending, setPending] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setPending(false);
  }, []);

  useEffect(() => () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
  }, []);

  const commit = useCallback((next: IdentityCertState, n: Notice | null) => {
    patchRef.current(next);
    setNotice(n);
  }, []);

  const setIdCard = useCallback((v: string) => {
    clearTimer();
    const r = applyIdCardChange(stateRef.current, v, todayRef.current);
    commit(r.state, r.notice);
  }, [clearTimer, commit]);

  const setBirthDate = useCallback((v: string) => {
    clearTimer();
    const r = applyBirthDateChange(stateRef.current, v, todayRef.current);
    // 阶段 1：保留手填值 + 立即展示明确错误提示
    commit(r.state, r.notice);
    if (!r.pendingBackfill) return;
    // 阶段 2：计算完成后按证件号解析结果回填（同一节拍常量 ⇒ 两端一致）
    setPending(true);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setPending(false);
      commit(r.pendingBackfill!, r.pendingNotice ?? null);
    }, delayRef.current);
  }, [clearTimer, commit]);

  const setExpire = useCallback((v: string) => {
    clearTimer();
    commit({ ...stateRef.current, idCardExpire: v }, null);
  }, [clearTimer, commit]);

  const setLongTerm = useCallback((v: boolean) => {
    clearTimer();
    commit(
      { ...stateRef.current, idCardLongTerm: v, ...(v ? { idCardExpire: '' } : {}) },
      null,
    );
  }, [clearTimer, commit]);

  const applyRecognized = useCallback((r: { idCard?: string; birthDate?: string }) => {
    // 证件号是唯一权威来源：有证件号就走完整联动，OCR 给的出生日期只作兜底。
    if (r.idCard) {
      setIdCard(r.idCard);
    } else if (r.birthDate) {
      setBirthDate(r.birthDate);
    }
  }, [setIdCard, setBirthDate]);

  const recompute = useCallback(() => {
    clearTimer();
    const r = recomputeIdentityCert(stateRef.current, todayRef.current);
    commit(r.state, r.notice);
  }, [clearTimer, commit]);

  const clear = useCallback(() => {
    clearTimer();
    setNotice(null);
  }, [clearTimer]);

  const idCardError = useMemo(
    () => idCardInputError(state, baselineIdCard),
    [state, baselineIdCard],
  );

  return {
    notice,
    idCardError,
    pending,
    setIdCard,
    setBirthDate,
    setExpire,
    setLongTerm,
    applyRecognized,
    recompute,
    clear,
  };
}
