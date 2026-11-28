/**
 * 「业务申请表单」本地暂存（草稿）通道 —— web / 运营端共用唯一实现。
 *
 * 语义（2026-11-18 第十六轮）：
 *  · 「暂存」= 把用户**已修改但尚未提交**的表单内容保存到 localStorage，申请单状态不变、
 *    不调用任何提交 / 重提端点；用户停留在表单页，可继续编辑或稍后回来继续。
 *  · 草稿按 `scope` 隔离：端 + 当前用户（或视察对象）+ 原申请 id（新建固定 'new'），
 *    避免换账号 / 换申请单时串档。
 *  · 仅保存「用户可编辑字段」：申请类型 / 层次 / 区域三级 id / 目标团队 / 服务类型 /
 *    主体资质材料 / 附件 / 申请说明。重提元信息（原单号、状态、审批流）一律以 URL 与
 *    详情端点为唯一真源，禁止从草稿恢复，避免把陈旧状态写回业务。
 *
 * 存储选 localStorage 而非 sessionStorage：暂存天然要求跨刷新 / 关页重开仍可恢复。
 * 两端端口不同 ⇒ localStorage 天然隔离，互不覆盖。
 */
export const APPLY_DRAFT_PREFIX = 'taklip:applyDraft:v1:';

export interface ApplyDraftForm {
  mode: string;
  layer: string;
  provinceId: string;
  cityId: string;
  districtId: string;
  keyword: string;
  targetId: string;
  /** 归属团队下拉的兜底选项（重提 / 恢复草稿时原团队可能已不在检索候选中） */
  targetFallback: Record<string, unknown> | null;
  scopes: string[];
  /** IdentityMaterialFields 的普通对象投影（共享包不引入 @h5design/qualification 运行时依赖） */
  identity: Record<string, unknown>;
  attachments: string[];
  reason: string;
}

export interface ApplyDraft extends ApplyDraftForm {
  /** 暂存时间戳（ms），用于提示条展示 */
  savedAt: number;
}

const keyOf = (scope: string) => `${APPLY_DRAFT_PREFIX}${scope}`;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strArr = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

/** 形状归一化：localStorage 可能被手工改动 / 旧版本草稿缺字段，逐项防御后返回可用值 */
function normalize(raw: unknown): ApplyDraft | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const identity = r.identity && typeof r.identity === 'object' && !Array.isArray(r.identity)
    ? (r.identity as Record<string, unknown>)
    : null;
  if (!identity) return null;
  return {
    mode: str(r.mode) || 'JOIN',
    layer: str(r.layer) || 'PROVIDER',
    provinceId: str(r.provinceId),
    cityId: str(r.cityId),
    districtId: str(r.districtId),
    keyword: str(r.keyword),
    targetId: str(r.targetId),
    targetFallback:
      r.targetFallback && typeof r.targetFallback === 'object' && !Array.isArray(r.targetFallback)
        ? (r.targetFallback as Record<string, unknown>)
        : null,
    scopes: strArr(r.scopes),
    identity,
    attachments: strArr(r.attachments),
    reason: str(r.reason),
    savedAt: typeof r.savedAt === 'number' ? r.savedAt : Date.now(),
  };
}

/** 读取指定 scope 的草稿；不存在 / 解析失败返回 null */
export function readApplyDraft(scope: string): ApplyDraft | null {
  if (!scope) return null;
  try {
    const raw = window.localStorage.getItem(keyOf(scope));
    if (!raw) return null;
    return normalize(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** 写入草稿；返回带 savedAt 的快照（供宿主直接渲染回执） */
export function writeApplyDraft(scope: string, form: ApplyDraftForm): ApplyDraft | null {
  if (!scope) return null;
  const draft: ApplyDraft = { ...form, savedAt: Date.now() };
  try {
    window.localStorage.setItem(keyOf(scope), JSON.stringify(draft));
    return draft;
  } catch {
    // 隐私模式 / 配额限制：暂存降级为「本次会话内不持久」，仍给出明确失败回执由宿主处理
    return null;
  }
}

/** 清除草稿（提交成功 / 新建清空 / 用户放弃暂存） */
export function clearApplyDraft(scope: string): void {
  if (!scope) return;
  try {
    window.localStorage.removeItem(keyOf(scope));
  } catch {
    /* ignore */
  }
}

/** 暂存时间的可读文案（zh-CN，双端共用，保证提示条一致） */
export function formatDraftTime(savedAt: number): string {
  try {
    const d = new Date(savedAt);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  } catch {
    return '';
  }
}
