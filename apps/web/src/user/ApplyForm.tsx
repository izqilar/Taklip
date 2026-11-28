/**
 * 业务申请表单（原型 u-apply-form，路由 /user/apply-form）
 *
 * 由来：原「资格申请」页的「申请方式」+「申请说明」两个模块**合并打包**为一张独立页面，
 * 命名为「业务申请表单」。两个模块原有的全部功能组件（申请类型 / 层次单选、省市区三联动、
 * 归属团队检索、服务类型多选、主体资质材料 + 附件上传、申请说明文本域）**按原样保留**，
 * 仅新增：
 *  ① 「申请层次」列右侧增加「操作提示」说明卡；
 *  ② 底部「提交申请」按钮左侧增加「取消返回」按钮（路由后退）。
 *
 * 双隧道入口（与合并前一致）：
 *  ① 加入（JOIN）：加入已有服务商 / 代理商团队，身份仍是普通用户
 *  ② 入驻（SETTLE）：资格升级，成为服务商 / 代理商主体
 *
 * ⚠️ 术语：正式文案统一用「入驻」（settle in），不用「入住」（hotel check-in）。
 *
 * 🔴 主体资质材料（2026-11-12 定稿）：与账户详情「身份认证资料」是**同一份 User 表资料的两个视图**。
 *   字段真源 = @h5design/qualification/identity-material.ts；回填走
 *   readIdentityMaterial(/api/user/dashboard.profile)（与运营端用户视角同一权威来源），
 *   提交只带 identity 对象，服务端同事务写 User 表（单一数据源，禁止再传材料副本 / 另建资料表）。
 *   「身份认证资料」缺项的字段留空由用户手填；提交前对带 * 字段逐项校验。
 *
 * 🔴 2026-11-12 第四轮（效果图「我的申请（加入）.png」）：「主体资质材料」板块不再只属于入驻隧道。
 *    申请类型=「加入」且申请层次=服务商 / 代理商时同样展示；与入驻共用**同一段 JSX**
 *    （字段项 / 字段文案 / 布局样式 / 控件类型 / 回填来源 / 回显 / 交互零分叉），
 *    仅放宽显示条件，避免复制出第二份板块实现。JOIN 提交契约不变（不新增必填拦截）。
 *
 * 🔴 2026-11-13 第六轮：本页三个板块 = 业务申请表单（申请类型等）/ 主体资质材料 / 申请说明。
 *    「主体资质材料」从第一个板块内拆出，成为其下方**独立 Panel**（标题栏 + 浅米底字段区），
 *    组件选型 / 字段 / 布局严格对齐运营端 `UserApplyForm.tsx` 的同名 Panel（效果图附件2）。
 *    同时申请类型 / 申请层次单选卡补 role="radio" + 稳定 testid，供双端一致性验收独立定位。
 */
import { useEffect, useMemo, useRef, useState, type TextareaHTMLAttributes } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '@/api/client';
import { getStoredUser } from '@/api/session';
import { Panel } from './shared';
import { CertUpload } from './CertUpload';
import { clearApplyPrefill, readApplyPrefill, type ApplyPrefill } from './applyPrefill';
import {
  clearApplyDraft,
  formatDraftTime,
  readApplyDraft,
  writeApplyDraft,
  type ApplyDraftForm,
} from '@h5design/qualification-ui';
import {
  EMPTY_IDENTITY_MATERIAL,
  GENDER_OPTIONS,
  NATIONS_56,
  readIdentityMaterial,
  mergeIdentityMaterial,
  toIdentityMaterialInput,
  type IdentityMaterialFields,
} from '@h5design/qualification';
import { CertPhotoBox } from '@h5design/qualification-ui';
import { LongTextInput } from '@h5design/long-text';

type ApplyMode = 'JOIN' | 'SETTLE';
/** 申请层次：PROVIDER=服务商 / AGENT=代理商 / CONSOLE=管理总台（虚拟团队，orgId 固定 'console'）。
 *  CONSOLE 仅在「加入」隧道可选：加入管理总台员工团队，由平台管理员审核。 */
type OrgLayer = 'PROVIDER' | 'AGENT' | 'CONSOLE';

/** 申请层次的合法枚举（草稿从 localStorage 恢复时用于形状校验） */
const ORG_LAYERS: OrgLayer[] = ['PROVIDER', 'AGENT', 'CONSOLE'];

interface RegionNode {
  id: string;
  code: string;
  name: string;
  level: number;
  regionPath: string | null;
  children: RegionNode[];
}

interface JoinTarget {
  id: string;
  name: string;
  phone: string | null;
  regionLabel: string | null;
  regionPath: string | null;
}

/** 6 种服务类型（与 admin SERVICE_ROLE_KEYS 同一语义，键指向 userCenter.svc.*） */
const SERVICE_SCOPES: { value: string; key: string }[] = [
  { value: 'DESIGN', key: 'userCenter.svc.design' },
  { value: 'PHOTO', key: 'userCenter.svc.photo' },
  { value: 'VENUE', key: 'userCenter.svc.venue' },
  { value: 'FLORAL', key: 'userCenter.svc.floral' },
  { value: 'STEWARD', key: 'userCenter.svc.steward' },
  { value: 'PERFORM', key: 'userCenter.svc.perform' },
];

/**
 * 证件类型固定为「身份证」：主体资质材料按附件只收集身份证正反面与结构化字段，
 * 证件类型 / 联系手机 / 发证机关不再由用户填写（服务端从 User 表派生，避免重复收集）。
 */
const MAX_REASON = 500;

/**
 * 可「编辑原申请内容并重新提交」的状态集合（JOIN / SETTLE 双隧道统一口径，
 * 与列表页 `Apply.tsx` 的按钮显隐、后端两个 resubmit 端点的状态守卫三处一致）。
 */
const EDITABLE_STATUSES = ['REJECTED', 'WITHDRAWN'];

/** 根据 regionPath（如 "65/6501/650105"）反查三级联动的 provinceId/cityId/districtId。 */
function resolveRegionByPath(
  tree: RegionNode[],
  regionPath: string,
): { provinceId: string; cityId: string; districtId: string } | null {
  const byPath = new Map<string, RegionNode>();
  const walk = (nodes: RegionNode[]) => {
    for (const n of nodes) {
      if (n.regionPath) byPath.set(n.regionPath, n);
      if (n.children?.length) walk(n.children);
    }
  };
  walk(tree);
  const segs = regionPath.split('/').filter(Boolean);
  if (segs.length === 0) return null;
  const province = byPath.get(segs[0]);
  if (!province) return null;
  const city = segs[1] ? byPath.get(`${segs[0]}/${segs[1]}`) : undefined;
  const district = segs[2] ? byPath.get(regionPath) : undefined;
  return {
    provinceId: province.id,
    cityId: city?.id ?? '',
    districtId: district?.id ?? '',
  };
}

export default function ApplyForm() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  /** 「编辑原申请内容并重新提交」：由列表页带过来的原申请 id（就地重提，不新建） */
  const editId = params.get('edit') || '';
  /** 原申请所属隧道（JOIN / SETTLE）：决定回填接口与重提端点。缺省时按 SETTLE 试、失败回退 JOIN */
  const editKindParam = (params.get('kind') || '').toUpperCase();

  /* ── 表单状态 ── */
  const [mode, setMode] = useState<ApplyMode>('JOIN');
  const [layer, setLayer] = useState<OrgLayer>('PROVIDER');
  const [tree, setTree] = useState<RegionNode[]>([]);
  const [provinceId, setProvinceId] = useState('');
  const [cityId, setCityId] = useState('');
  const [districtId, setDistrictId] = useState('');
  const [keyword, setKeyword] = useState('');
  const [targets, setTargets] = useState<JoinTarget[]>([]);
  const [targetId, setTargetId] = useState('');
  const [scopes, setScopes] = useState<string[]>([]);
  /* ── 主体资质材料：直接引用「身份认证资料」的 User 表字段（单一数据源） ── */
  const [identity, setIdentity] = useState<IdentityMaterialFields>(EMPTY_IDENTITY_MATERIAL);
  /** 用户手动改过的身份字段（含主动清空）：权威资料异步到达时不得回灌覆盖 */
  const touchedRef = useRef<Set<keyof IdentityMaterialFields>>(new Set());
  /** 身份证两面影像上传中标记 */
  const [certBusy, setCertBusy] = useState<'front' | 'back' | ''>('');
  /** 其他资质附件（申请单业务数据，非身份资料副本） */
  const [attachments, setAttachments] = useState<string[]>([]);
  /** 就地重提：正在编辑的原申请 id（非空时提交走 /resubmit） */
  const [editingId, setEditingId] = useState<string | null>(null);
  /** 正在编辑的原申请所属隧道（决定重提端点与表单分支） */
  const [editKind, setEditKind] = useState<ApplyMode>('SETTLE');
  /** JOIN 重提时原目标团队：若已不在检索结果中（如团队改名 / 区域变更），兜底保留可选 */
  const [targetFallback, setTargetFallback] = useState<JoinTarget | null>(null);
  /** 原申请被编辑前的状态（REJECTED 驳回 / WITHDRAWN 撤回）：决定提示文案与提交按钮语义 */
  const [editOriginStatus, setEditOriginStatus] = useState<'REJECTED' | 'WITHDRAWN' | null>(null);
  /** 原申请单号（重提沿用，展示在提示条上以强调「不新建申请」） */
  const [editOriginCode, setEditOriginCode] = useState('');
  /** 重提时若未重新选择区域，沿用原申请区域 */
  const [fallbackRegion, setFallbackRegion] = useState<{ regionPath: string | null; label: string | null } | null>(
    null,
  );
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  /** 逐字段强制校验的错误集合（key → 提示文案） */
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  /** 注册即入驻（/onboarding）带入的预填资料 */
  const [prefill, setPrefill] = useState<ApplyPrefill | null>(null);
  const [prefillRegionDone, setPrefillRegionDone] = useState(false);
  /** 重提模式下待反查三级联动的区域（区域树就绪后消费） */
  const [editRegionPath, setEditRegionPath] = useState<string | null>(null);
  /* ── 本地暂存（草稿）：端 + 当前用户 + 原单 id 隔离，换账号 / 换单不串档 ── */
  const draftScope = useMemo(() => {
    const me = getStoredUser() as { id?: string } | null;
    return `web:${me?.id ?? 'me'}:${editId || 'new'}`;
  }, [editId]);
  /** 重提详情是否已完成载入：草稿恢复必须等它结束，否则会被原单回填覆盖 */
  const [editLoaded, setEditLoaded] = useState(!editId);
  /** 已恢复的暂存快照（用于提示条展示时间 + 清除入口） */
  const [draftRestored, setDraftRestored] = useState<{ savedAt: number } | null>(null);
  /** 每个 scope 只自动恢复一次，避免后续 render / 状态变化反复灌入 */
  const draftRestoredRef = useRef(false);
  const provinces = tree.filter((r) => r.level === 1);
  const cities = provinces.find((p) => p.id === provinceId)?.children ?? [];
  const districts = cities.find((c) => c.id === cityId)?.children ?? [];

  const selectedRegion = useMemo<{ id: string; label: string; regionPath: string | null } | null>(() => {
    const p = provinces.find((x) => x.id === provinceId);
    if (!p) return null;
    const c = cities.find((x) => x.id === cityId);
    const d = districts.find((x) => x.id === districtId);
    const last = d ?? c ?? p;
    const names = [p.name, c?.name, d?.name].filter(Boolean) as string[];
    return { id: last.id, label: names.join(' / '), regionPath: last.regionPath };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree, provinceId, cityId, districtId]);

  const isJoin = mode === 'JOIN';
  /** 加入管理总台：虚拟团队（orgId='console'），不检索 / 不选择归属团队，由平台管理员审核 */
  const isConsoleJoin = isJoin && layer === 'CONSOLE';
  /** 「主体资质材料」显示范围：入驻全层次 + 加入 × 服务商 / 代理商。
   *  加入 × 管理总台为虚拟团队隧道，不展示材料（与「加入」隧道不提交材料一致）。 */
  const showMaterialPanel = !isJoin || layer === 'PROVIDER' || layer === 'AGENT';

  /* ── 初始化：区域树 ── */
  useEffect(() => {
    api.get<any[]>('/api/regions/tree').then((r) => setTree(r ?? [])).catch(() => setTree([]));
  }, []);

  /* ── ① 主体资质材料：唯一取值来源 = /api/user/dashboard 的 profile（User 表 9 字段完整投影）──
   * 🔴 与运营端用户视角 `UserApply.tsx` 同口径：**不读登录态 localStorage 快照**。
   *    Web 的 user_info 是登录时刻快照，身份漂移守卫调用 /api/auth/me 时又只静默刷新
   *    realName，其余 8 个身份字段会长期停留在旧值；如果先把这份「混合 / 陈旧」快照
   *    写入 identity，再用只补空字段的 mergeIdentityMaterial 合并 dashboard 权威值，
   *    已非空的旧值永远无法被纠正 ⇒ 错填、且随请求时序忽对忽错（回填不稳定）。
   *    故首屏身份资料只由权威 profile 回填；运营端同款以稳定 profileKey 在异步到达后确定性重同步。
   *  - 权威资料里为空的字段保持空，由用户手填（部分字段为空场景不出现幻值）；
   *  - mergeIdentityMaterial 只补空字段，不覆盖用户已输入 / 预填 / 重提载入的非空值。 */
  const [profileIdentity, setProfileIdentity] = useState<IdentityMaterialFields | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .get<any>('/api/user/dashboard')
      .then((d) => {
        if (alive) setProfileIdentity(readIdentityMaterial(d?.profile));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  /** 稳定快照键：profile 异步到达 / 内容变化时触发一次确定性重同步，避免对象引用抖动 */
  const profileKey = profileIdentity ? JSON.stringify(profileIdentity) : '';
  useEffect(() => {
    if (!profileIdentity) return;
    setIdentity((prev) => {
      const merged = mergeIdentityMaterial(prev, profileIdentity);
      if (touchedRef.current.size === 0) return merged;
      // 用户已手动改过（含主动清空）的字段以当前表单值为准，避免权威资料异步到达时异常覆盖
      const out: IdentityMaterialFields = { ...merged };
      touchedRef.current.forEach((k) => {
        (out as unknown as Record<string, unknown>)[k] = prev[k];
      });
      return out;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileKey]);

  /* ── ② 注册即入驻（/onboarding）带入的预填资料（覆盖资料回填） ──
   * 🔴 「新建业务申请」带 fresh 标记 = 全新表单：清掉 sessionStorage 里上一轮入驻预填，
   *    避免重复创建业务申请时把旧姓名 / 证件号错填进新表单，且刷新页面后也不会复活。
   *    预填字段只在显式携带且非空时映射；certLongTerm 缺省时不得把权威资料的 true 冲成 false。 */
  useEffect(() => {
    const nav = location.state as any;
    if (nav?.fresh) {
      clearApplyPrefill();
      clearApplyDraft(draftScope); // 「新建业务申请」= 全新表单，丢弃上一次未提交的新建草稿
      return;
    }
    const incoming = nav?.prefill ?? readApplyPrefill();
    if (!incoming) return;
    setPrefill(incoming);
    setMode('SETTLE');
    setLayer(incoming.kind === 'agent' ? 'AGENT' : 'PROVIDER');
    if (incoming.reason != null) setReason(incoming.reason);
    if (Array.isArray(incoming.serviceScopes)) setScopes(incoming.serviceScopes);
    setIdentity((p) => ({
      ...p,
      ...(incoming.applicantName ? { realName: incoming.applicantName } : {}),
      ...(incoming.certNo ? { idCard: incoming.certNo } : {}),
      ...(incoming.certExpire ? { idCardExpire: incoming.certExpire } : {}),
      ...(incoming.certLongTerm != null ? { idCardLongTerm: !!incoming.certLongTerm } : {}),
    }));
    if (Array.isArray(incoming.attachments)) setAttachments(incoming.attachments);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── ③ 重提模式（?edit=<id>&kind=JOIN|SETTLE）：载入原申请材料，就地编辑 ──
   * 双隧道共用入口：JOIN 走加入申请详情，SETTLE 走资格申请详情（缺省按 SETTLE 试、失败回退 JOIN）。
   * 后端对两条隧道的 resubmit 端点使用**同一套状态守卫**（REJECTED / WITHDRAWN），
   * 与列表页按钮显隐、`EDITABLE_STATUSES` 完全同口径。 */
  useEffect(() => {
    if (!editId) return;
    let alive = true;
    const loadJoin = () => api.get<any>(`/api/user/join-applications/${editId}`);
    const loadSettle = () => api.get<any>(`/api/user/qualifications/${editId}`);
    const pending =
      editKindParam === 'JOIN' ? loadJoin() : loadSettle().catch(() => loadJoin());

    pending
      .then((q) => {
        if (!alive || !q) return;
        // 与原单状态同步守卫：仅「被驳回 / 已撤回」可进入编辑；审核中的单不允许回退编辑
        if (!EDITABLE_STATUSES.includes(q.status)) {
          setError(
            t('userCenter.apply.editNotAllowed', {
              defaultValue: '该申请当前状态不可编辑（仅被驳回 / 已撤回的申请可编辑并重新提交）',
            }),
          );
          setEditingId(null);
          return;
        }
        setEditingId(q.id);
        setEditOriginStatus(q.status === 'WITHDRAWN' ? 'WITHDRAWN' : 'REJECTED');
        setEditOriginCode(q.code ?? '');
        setReason(q.reason ?? '');
        // 管理总台为全域虚拟组织，不依赖辖区：重提时不回填 / 不提示「区域」，也不做区域反查
        const isConsoleOrigin = q.orgType === 'CONSOLE';
        setFallbackRegion(
          isConsoleOrigin ? null : { regionPath: q.regionPath ?? null, label: q.regionLabel ?? null },
        );
        setEditRegionPath(isConsoleOrigin ? null : q.regionPath ?? null);

        // JOIN 隧道（TeamJoinApplication 有 orgType 字段；资格申请为 kind）
        if (q.orgType) {
          setEditKind('JOIN');
          setMode('JOIN');
          // CONSOLE = 加入管理总台（虚拟团队，无归属团队下拉）；其余沿用服务商 / 代理商
          setLayer(q.orgType === 'CONSOLE' ? 'CONSOLE' : q.orgType === 'AGENT' ? 'AGENT' : 'PROVIDER');
          setTargetId(q.orgId ?? '');
          setTargetFallback(
            q.orgType === 'CONSOLE'
              ? null
              : {
                  id: q.orgId,
                  name: q.orgName ?? '原团队',
                  phone: null,
                  regionLabel: q.regionLabel ?? null,
                  regionPath: q.regionPath ?? null,
                },
          );
          return;
        }
        setEditKind('SETTLE');
        setMode('SETTLE');
        setLayer(q.kind === 'agent' ? 'AGENT' : 'PROVIDER');
        setScopes(Array.isArray(q.serviceScopes) ? q.serviceScopes : []);
        // 身份资料从详情装配的 User 表投影读取（assemble 已回填 gender/nation/住址/两面影像）
        setIdentity((p) => ({
          ...p,
          realName: q.applicantName ?? p.realName,
          gender: q.gender ?? p.gender,
          nation: q.nation ?? p.nation,
          idCard: q.certNo ?? p.idCard,
          idCardAddress: q.idCardAddress ?? p.idCardAddress,
          idCardExpire: q.certExpire ?? p.idCardExpire,
          idCardLongTerm: q.certLongTerm ?? p.idCardLongTerm,
          idCardFront: q.idCardFront ?? p.idCardFront,
          idCardBack: q.idCardBack ?? p.idCardBack,
        }));
        setAttachments(Array.isArray(q.attachments) ? q.attachments : []);
      })
      .catch(() => alive && setError(t('userCenter.apply.progressLoadFailed', { defaultValue: '原申请加载失败' })))
      .finally(() => {
        if (alive) setEditLoaded(true);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editId]);

  /* ── 暂存恢复：详情载入完成后一次性把「已修改但尚未提交」的内容灌回表单 ──
   * 必须晚于重提详情回填（editLoaded）与预填（prefill），否则权威数据会反过来覆盖草稿；
   * 同时短路区域反查（旧单 / 预填的 regionPath 会在区域树就绪时三级联动覆盖草稿选择）。
   * 「新建业务申请」带 fresh 标记 = 用户明确要全新表单，清掉上一次新建草稿且不恢复。 */
  useEffect(() => {
    if (!editLoaded || draftRestoredRef.current) return;
    draftRestoredRef.current = true;
    const nav = location.state as any;
    if (nav?.fresh) {
      clearApplyDraft(draftScope);
      return;
    }
    const d = readApplyDraft(draftScope);
    if (!d) return;
    const restoredMode: ApplyMode = d.mode === 'SETTLE' ? 'SETTLE' : 'JOIN';
    const restoredLayer = ORG_LAYERS.includes(d.layer as OrgLayer) ? (d.layer as OrgLayer) : 'PROVIDER';
    setMode(restoredMode);
    // 管理总台层次只属于「加入」隧道，防止脏草稿造出「入驻 × 管理总台」的非法组合
    setLayer(restoredMode === 'SETTLE' && restoredLayer === 'CONSOLE' ? 'PROVIDER' : restoredLayer);
    setProvinceId(d.provinceId);
    setCityId(d.cityId);
    setDistrictId(d.districtId);
    setKeyword(d.keyword);
    setTargetId(d.targetId);
    setTargetFallback((d.targetFallback as unknown as JoinTarget | null) ?? null);
    setScopes(d.scopes);
    setIdentity({ ...EMPTY_IDENTITY_MATERIAL, ...d.identity } as IdentityMaterialFields);
    // 草稿是用户明确保存的状态：登记 touched，避免随后到达的 dashboard profile 回灌覆盖
    Object.keys(d.identity).forEach((k) => touchedRef.current.add(k as keyof IdentityMaterialFields));
    setAttachments(d.attachments);
    setReason(d.reason);
    setPrefillRegionDone(true);
    setEditRegionPath(null);
    setDraftRestored({ savedAt: d.savedAt });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editLoaded, draftScope]);

  /* ── 区域树就绪后：消费「预填 / 重提」的 regionPath 反查三级联动 ──
   * 注意：prefill 未就绪时不能置 prefillRegionDone=true，否则稍后就绪时会被短路。 */
  useEffect(() => {
    if (prefillRegionDone) return;
    if (!prefill) return;
    if (prefill.regionPath && tree.length === 0) return;
    if (prefill.regionPath) {
      const r = resolveRegionByPath(tree, prefill.regionPath);
      if (r) {
        setProvinceId(r.provinceId);
        setCityId(r.cityId);
        setDistrictId(r.districtId);
      }
    }
    setPrefillRegionDone(true);
  }, [tree, prefill, prefillRegionDone]);

  /* ── 重提模式：区域树就绪后反查原申请区域 ── */
  useEffect(() => {
    if (!editRegionPath) return;
    if (tree.length === 0) return;
    const r = resolveRegionByPath(tree, editRegionPath);
    if (r) {
      setProvinceId(r.provinceId);
      setCityId(r.cityId);
      setDistrictId(r.districtId);
    }
    setEditRegionPath(null);
  }, [tree, editRegionPath]);

  /* ── 层次 / 区域变化 → 重新检索可加入团队（管理总台为虚拟团队，无需检索） ── */
  useEffect(() => {
    if (!isJoin || layer === 'CONSOLE') {
      setTargets([]);
      setTargetId('');
      return;
    }
    let alive = true;
    api
      .get<JoinTarget[]>('/api/user/join-targets', {
        orgType: layer,
        regionId: selectedRegion?.id ?? '',
        keyword: keyword || '',
      })
      .then((rows) => {
        if (!alive) return;
        const list = rows ?? [];
        // 重提时原团队可能已不在当前检索结果中（区域 / 关键字变化）→ 兜底保留，避免被清空
        const merged =
          targetFallback && !list.some((r) => r.id === targetFallback.id) ? [targetFallback, ...list] : list;
        setTargets(merged);
        if (!merged.some((r) => r.id === targetId)) setTargetId('');
      })
      .catch(() => alive && setTargets([]));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layer, selectedRegion?.id, keyword, isJoin]);

  /* ── 校验 ── */
  const clearErr = (key: string) =>
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });

  /** 写入单个身份资料字段（User 表字段），同时清掉该字段的校验错误 */
  const setId = <K extends keyof IdentityMaterialFields>(key: K, value: IdentityMaterialFields[K]) => {
    touchedRef.current.add(key);
    setIdentity((prev) => ({ ...prev, [key]: value }));
    clearErr(key);
  };

  /** 身份证正反面影像上传：复用 /api/assets/upload，URL 直接写入身份资料字段 */
  async function uploadCertImage(file: File, key: 'idCardFront' | 'idCardBack', side: 'front' | 'back') {
    setCertBusy(side);
    try {
      const asset = await api.uploadAsset(file);
      if (asset?.url) setId(key, asset.url);
    } catch (e: any) {
      setError(e?.message ?? t('common:userCenter.upload.failed', { defaultValue: '上传失败，请重试' }));
    } finally {
      setCertBusy('');
    }
  }

  function validate(): Record<string, string> {
    const errs: Record<string, string> = {};
    if (isJoin) {
      // 加入管理总台：虚拟团队无需归属团队选择，仅校验申请说明
      if (!isConsoleJoin && !targetId) errs.target = t('userCenter.apply.needTarget');
      if (!reason.trim()) errs.reason = t('userCenter.apply.reasonRequired');
      return errs;
    }
    // 入驻：区域必填（服务商区域决定归属代理商，留空会产出无人管辖的孤立主体）
    const region = selectedRegion ?? fallbackRegion;
    if (!region) errs.region = t('userCenter.apply.needRegionAny');
    else if (layer === 'AGENT' && !districtId && !editingId) errs.region = t('userCenter.apply.needRegion');
    if (layer === 'PROVIDER' && scopes.length === 0) errs.scopes = t('userCenter.apply.needScope');
    // 主体资质材料：带 * 字段逐项校验（身份认证资料缺项由用户手填，此处拦截为空）
    if (!identity.realName.trim()) errs.realName = t('userCenter.apply.material.err.applicantName');
    if (!identity.gender.trim()) errs.gender = t('userCenter.apply.material.err.gender');
    if (!identity.nation.trim()) errs.nation = t('userCenter.apply.material.err.nation');
    if (!identity.idCard.trim()) errs.idCard = t('userCenter.apply.material.err.certNo');
    if (!identity.idCardAddress.trim()) errs.idCardAddress = t('userCenter.apply.material.err.address');
    if (!identity.idCardLongTerm && !identity.idCardExpire.trim())
      errs.idCardExpire = t('userCenter.apply.material.err.certExpire');
    if (attachments.length === 0) errs.attachments = t('userCenter.apply.material.err.attachments');
    if (!reason.trim()) errs.reason = t('userCenter.apply.reasonRequired');
    return errs;
  }

  async function submit() {
    setError('');
    setToast('');
    const errs = validate();
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) {
      setError(
        t('userCenter.apply.missingFields', {
          defaultValue: '还有 {{n}} 项必填内容未填写，请补齐后提交',
          n: Object.keys(errs).length,
        }),
      );
      return;
    }
    setSubmitting(true);
    try {
      const region = selectedRegion ?? fallbackRegion;
      // 隧道判定：重提时以**原单所属隧道**为准（编辑期已锁定申请类型，此处为纵深防御）
      const tunnelJoin = editingId ? editKind === 'JOIN' : isJoin;
      /** 与运营端 `UserApplyForm.submit()` 同口径：命中在途去重时后端不写库，不能伪装成提交成功 */
      let result: any;
      if (tunnelJoin) {
        // 管理总台 = 虚拟团队：orgType=CONSOLE，后端固定 orgId='console'，无需传归属团队；
        // 且为全球唯一全域管理员，不依赖区域 ⇒ 区域字段隐藏、提交显式传 null（后端同步兜底）
        const joinOrgType = isConsoleJoin ? 'CONSOLE' : layer;
        const joinPayload = {
          orgType: joinOrgType,
          orgId: isConsoleJoin ? undefined : targetId,
          regionPath: isConsoleJoin ? null : selectedRegion?.regionPath ?? null,
          regionLabel: isConsoleJoin ? null : selectedRegion?.label ?? null,
          reason: reason.trim(),
        };
        result = editingId
          ? // 原单就地重提：沿用单号与团队关系，只更新可编辑内容，状态回 PENDING 重新进队列
            await api.post(`/api/user/join-applications/${editingId}/resubmit`, joinPayload)
          : await api.post('/api/user/join-applications', joinPayload);
      } else {
        const payload = {
          kind: layer === 'AGENT' ? 'agent' : 'provider',
          reason: reason.trim(),
          serviceScopes: layer === 'PROVIDER' ? scopes : [],
          regionPath: region?.regionPath ?? null,
          regionLabel: region?.label ?? null,
          // 单一数据源：只提交身份资料对象，服务端同事务写 User 表（不再传材料副本）
          identity: toIdentityMaterialInput(identity),
          attachments,
        };
        result = editingId
          ? await api.post(`/api/user/qualifications/${editingId}/resubmit`, payload)
          : await api.post('/api/user/qualifications', payload);
      }
      if (result?.duplicated) {
        setToast(t('userCenter.apply.duplicated', { defaultValue: '你已提交过同类申请，请勿重复提交' }));
        return;
      }
      const msg = editingId
        ? t('userCenter.apply.resubmitted', { defaultValue: '已重新提交，等待审核' })
        : t('userCenter.apply.submitted');
      clearApplyDraft(draftScope); // 已提交：本地草稿失去意义，避免下次进入表单页重复恢复
      // 提交完成回到申请列表（业务申请流水），由列表页展示回执提示
      navigate('/user/apply', { replace: true, state: { toast: msg } });
    } catch (e: any) {
      setError(e?.message || t('userCenter.apply.submitFailed'));
    } finally {
      setSubmitting(false);
    }
  }

  /** 取消返回：优先路由后退；直达进入（无历史）时回申请列表页 */
  function cancelBack() {
    if (location.key && location.key !== 'default') navigate(-1);
    else navigate('/user/apply', { replace: true });
  }

  /** 暂存：只把「已修改但尚未提交」的表单内容写入本地草稿，不校验必填、不调用任何提交端点、
   *  不跳转、不改变申请单状态。回到列表后再次进入本页会自动恢复（见上方恢复 effect）。 */
  function saveDraft() {
    const form: ApplyDraftForm = {
      mode,
      layer,
      provinceId,
      cityId,
      districtId,
      keyword,
      targetId,
      targetFallback: (targetFallback as unknown as Record<string, unknown> | null) ?? null,
      scopes,
      identity: { ...identity } as unknown as Record<string, unknown>,
      attachments,
      reason,
    };
    const saved = writeApplyDraft(draftScope, form);
    setError('');
    setToast(
      saved
        ? t('userCenter.apply.draftSaved', {
            defaultValue: '已暂存：修改内容已保存，申请仍为未提交状态',
          })
        : t('userCenter.apply.draftSaveFailed', {
            defaultValue: '暂存失败：浏览器存储不可用，请检查隐私模式或存储权限',
          }),
    );
  }

  /* ── 小组件 ── */
  const Radio = ({
    checked,
    label,
    desc,
    onClick,
    disabled,
    testId,
  }: {
    checked: boolean;
    label: string;
    desc?: string;
    onClick: () => void;
    disabled?: boolean;
    /** 与运营端同名单选卡的 testid，供双端一致性验收按枚举定位 */
    testId?: string;
  }) => (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      data-testid={testId}
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
      title={
        disabled
          ? t('userCenter.apply.modeLocked', { defaultValue: '编辑原申请时不可切换申请类型（原单隧道已锁定）' })
          : undefined
      }
      className={`flex w-full items-start gap-2.5 rounded-[10px] border px-3 py-2.5 text-left transition ${
        disabled ? 'cursor-not-allowed opacity-60' : ''
      } ${
        checked
          ? 'border-[#D24830] bg-[rgba(210,72,48,0.06)]'
          : 'border-[rgba(74,60,42,0.14)] bg-[#fffefb] hover:border-[#D24830]/40'
      }`}
    >
      <span
        aria-hidden
        data-testid={testId ? `${testId}-dot` : undefined}
        className={`mt-[3px] flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
          checked ? 'border-[#D24830]' : 'border-[rgba(74,60,42,0.30)]'
        }`}
      >
        {checked && <span className="h-2 w-2 rounded-full bg-[#D24830]" />}
      </span>
      <span className="min-w-0">
        <span className={`block text-[13.5px] ${checked ? 'font-semibold text-[#D24830]' : 'font-medium text-[#2a2118]'}`}>
          {label}
        </span>
        {desc && <span className="mt-0.5 block text-[12px] leading-snug text-[#6e5f4a]">{desc}</span>}
      </span>
    </button>
  );

  const Label = ({ children, required }: { children: React.ReactNode; required?: boolean }) => (
    <div className="mb-1.5 text-[12.5px] font-semibold text-[#6e5f4a]">
      {children}
      {required && <span className="ml-0.5 text-[#D24830]">*</span>}
    </div>
  );

  /** 资质材料字段：行内标签（标签在左、控件在右，与效果图一致）+ 字段级错误提示 */
  const MaterialInline = ({
    label,
    required,
    errKey,
    labelWidth = 76,
    children,
  }: {
    label: string;
    required?: boolean;
    errKey?: string;
    labelWidth?: number;
    children: React.ReactNode;
  }) => {
    const err = errKey ? fieldErrors[errKey] : undefined;
    return (
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="shrink-0 whitespace-nowrap text-[12px] text-[#6e5f4a]" style={{ width: labelWidth }}>
            {label}
            {required && <span className="ml-0.5 text-[#D24830]">*</span>}
          </span>
          <div className="min-w-0 flex-1">{children}</div>
        </div>
        {err && (
          <div className="mt-1 text-[11.5px] text-[#8f1d24]" style={{ paddingLeft: labelWidth + 8 }}>
            {err}
          </div>
        )}
      </div>
    );
  };

  /* 证件影像框统一由共享组件渲染（16:10 + hover 预览 / 替换 / 删除）。
     与「账户详情 · 身份认证资料」是同一份 User.idCardFront / idCardBack 资料，控件口径必须一致。 */
  const certPhotoBox = (side: 'front' | 'back', key: 'idCardFront' | 'idCardBack', label: string) => (
    <CertPhotoBox
      label={label}
      side={side}
      url={identity[key]}
      busy={certBusy === side}
      tr={(k, fallback) => t(k, { defaultValue: fallback })}
      testId={`material-cert-${side}`}
      onPick={(f) => uploadCertImage(f, key, side)}
      onRemove={() => setId(key, '')}
    />
  );

  const borderErr = (key: string) => (fieldErrors[key] ? 'border-[#c02b33]' : 'border-[rgba(74,60,42,0.16)]');
  const inputCls = (key?: string) =>
    `h-[36px] w-full rounded-md border bg-[#fffefb] px-2.5 text-[13.5px] text-[#2a2118] outline-none ${
      key ? borderErr(key) : 'border-[rgba(74,60,42,0.16)]'
    } focus:border-[#D24830]`;
  const selectCls = (key?: string) =>
    `h-[36px] w-full rounded-md border bg-[#fffefb] px-2.5 text-[13.5px] text-[#2a2118] outline-none ${
      key ? borderErr(key) : 'border-[rgba(74,60,42,0.16)]'
    } focus:border-[#D24830]`;

  return (
    <div className="space-y-4">
      {/* ── 主卡片：业务申请表单 ── */}
      <Panel title={t('userCenter.apply.formTitle', { defaultValue: '业务申请表单' })}>
        <div className="space-y-4 px-4 py-4" data-testid="panel-apply-type">
          {editingId && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#D24830]/40 bg-[rgba(210,72,48,0.06)] px-3 py-2 text-[12.5px] text-[#8f1d24]">
              <span>
                {editOriginStatus === 'WITHDRAWN'
                  ? t('userCenter.apply.editWithdrawnTip', {
                      defaultValue:
                        '正在编辑「已撤回」的申请：修改内容后点击底部「重新提交」，沿用原单号与审批流重新进入审核（不新建申请）',
                    })
                  : t('userCenter.apply.editResubmitTip', {
                      defaultValue: '正在编辑原申请：依据驳回意见修改内容后，点击底部「提交修改」即可重新提交（不新建申请）',
                    })}
                {editOriginCode ? ` · ${t('userCenter.apply.code', { defaultValue: '单号' })}：${editOriginCode}` : ''}
                {fallbackRegion?.label
                  ? ` · ${t('userCenter.apply.resubmitRegion', { defaultValue: '区域' })}：${fallbackRegion.label}`
                  : ''}
              </span>
              <button
                type="button"
                onClick={() => {
                  setEditingId(null);
                  setEditOriginStatus(null);
                  setEditOriginCode('');
                  setFallbackRegion(null);
                  setTargetFallback(null);
                  setTargetId('');
                  navigate('/user/apply', { replace: true });
                }}
                className="rounded-md border border-[#D24830]/40 px-2.5 py-1 text-[12.5px]"
              >
                {t('userCenter.apply.resubmitCancel', { defaultValue: '取消编辑' })}
              </button>
            </div>
          )}

          {draftRestored && (
            <div
              data-testid="apply-draft-notice"
              className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#14676b]/40 bg-[rgba(20,103,107,0.06)] px-3 py-2 text-[12.5px] text-[#14676b]"
            >
              <span data-testid="apply-draft-notice-text">
                {t('userCenter.apply.draftRestored', {
                  defaultValue: '已恢复上次暂存的内容（{{time}}），申请仍未提交',
                  time: formatDraftTime(draftRestored.savedAt),
                })}
              </span>
              <button
                type="button"
                onClick={() => {
                  clearApplyDraft(draftScope);
                  setDraftRestored(null);
                }}
                className="shrink-0 rounded-md border border-[#14676b]/40 px-2.5 py-1 transition hover:bg-[rgba(20,103,107,0.12)]"
              >
                {t('userCenter.apply.draftDiscard', { defaultValue: '清除暂存' })}
              </button>
            </div>
          )}

          {prefill && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#D24830]/40 bg-[rgba(210,72,48,0.06)] px-3 py-2 text-[12.5px] text-[#8f1d24]">
              <span>
                {t('userCenter.apply.prefillTip', {
                  defaultValue: '已从「注册即入驻」带入已提交的入驻资料，可在下方核对后提交',
                })}
                {prefill.regionLabel ? ` · ${prefill.regionLabel}` : ''}
              </span>
              <button
                type="button"
                onClick={() => {
                  clearApplyPrefill();
                  setPrefill(null);
                }}
                className="shrink-0 rounded-md border border-[#D24830]/40 px-2.5 py-1 transition hover:bg-[rgba(210,72,48,0.12)]"
              >
                {t('userCenter.apply.prefillClear', { defaultValue: '清除预填' })}
              </button>
            </div>
          )}

          {/* ── 申请类型 / 申请层次 / 操作提示（三栏） ── */}
          <div className="grid gap-4 md:grid-cols-3">
            <div>
              <Label>{t('userCenter.apply.mode.label')}</Label>
              <div className="space-y-2">
                <Radio
                  testId="apply-radio-JOIN"
                  checked={mode === 'JOIN'}
                  label={t('userCenter.apply.mode.join')}
                  desc={t('userCenter.apply.mode.joinDesc')}
                  disabled={!!editingId}
                  onClick={() => setMode('JOIN')}
                />
                <Radio
                  testId="apply-radio-SETTLE"
                  checked={mode === 'SETTLE'}
                  label={t('userCenter.apply.mode.settle')}
                  desc={t('userCenter.apply.mode.settleDesc')}
                  disabled={!!editingId}
                  onClick={() => {
                    // 管理总台层次仅属于「加入」隧道；切到入驻时回落到服务商，避免非法组合
                    if (layer === 'CONSOLE') setLayer('PROVIDER');
                    setMode('SETTLE');
                  }}
                />
              </div>
            </div>
            <div>
              <Label>{t('userCenter.apply.layer.label')}</Label>
              <div className="space-y-2">
                <Radio
                  testId="apply-radio-PROVIDER"
                  checked={layer === 'PROVIDER'}
                  label={t('userCenter.apply.layer.provider')}
                  desc={t('userCenter.apply.layer.providerDesc')}
                  onClick={() => setLayer('PROVIDER')}
                />
                <Radio
                  testId="apply-radio-AGENT"
                  checked={layer === 'AGENT'}
                  label={t('userCenter.apply.layer.agent')}
                  desc={t('userCenter.apply.layer.agentDesc')}
                  onClick={() => setLayer('AGENT')}
                />
                {/* 管理总台：仅「加入」隧道可选（入驻管线不展示，保持原有两项） */}
                {isJoin && (
                  <Radio
                    testId="apply-radio-CONSOLE"
                    checked={layer === 'CONSOLE'}
                    label={t('userCenter.apply.layer.console', { defaultValue: '管理总台' })}
                    desc={t('userCenter.apply.layer.consoleDesc', {
                      defaultValue: '加入平台管理总台员工团队，由平台管理员审核',
                    })}
                    onClick={() => {
                      setLayer('CONSOLE');
                      // 管理总台不依赖辖区：切到该层次时清掉之前可能选过的省 / 市 / 区县，
                      // 避免隐藏的字段仍以隐式状态参与提交或切回时冒出旧值
                      setProvinceId('');
                      setCityId('');
                      setDistrictId('');
                      clearErr('region');
                    }}
                  />
                )}
              </div>
            </div>
            {/* 操作提示：位于「申请层次」列右侧的选择指引 */}
            <div
              className="rounded-[10px] border border-[rgba(74,60,42,0.12)] bg-[#fffefb] px-3 py-2.5"
              data-testid="apply-operation-tip"
            >
              <div className="mb-1 text-[13px] font-semibold text-[#1d4ed8]">
                {t('userCenter.apply.operationTipTitle', { defaultValue: '操作提示' })}
              </div>
              <ul className="space-y-1 text-[12px] leading-snug text-[#2563eb]">
                <li>
                  {t('userCenter.apply.operationTip1', {
                    defaultValue: '想加入已有的服务商 / 代理商 / 管理总台团队，请选择「加入」，通过后获得团队员工身份。',
                  })}
                </li>
                <li>
                  {t('userCenter.apply.operationTip2', {
                    defaultValue: '想成为独立的服务商 / 代理商主体，请选择「入驻」，由辖区代理商一审、管理总台终审。',
                  })}
                </li>
                <li>
                  {t('userCenter.apply.operationTip3', {
                    defaultValue: '申请层次决定资质要求：服务商需选择服务类型，代理商需将辖区选到区县。',
                  })}
                </li>
              </ul>
            </div>
          </div>

          {/* ── 所属区域 ──
              🔴 管理总台为全球唯一的全域管理员（虚拟团队），不依赖任何辖区：
              「加入 × 管理总台」整段字段/选项隐藏，提交亦显式传 null（后端兜底）。 */}
          {!isConsoleJoin && (
          <div>
            <Label required={!isJoin}>
              {t('userCenter.apply.region.label')}
              {isJoin && (
                <span className="ml-1.5 font-normal text-[#6e5f4a]">
                  （{t('userCenter.apply.region.optional')}）
                </span>
              )}
            </Label>
            <div className="grid gap-2.5 md:grid-cols-3">
              <select
                className={selectCls('region')}
                value={provinceId}
                onChange={(e) => {
                  setProvinceId(e.target.value);
                  setCityId('');
                  setDistrictId('');
                  clearErr('region');
                }}
              >
                <option value="">{t('userCenter.apply.region.province')}</option>
                {provinces.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <select
                className={selectCls('region')}
                value={cityId}
                disabled={!provinceId}
                onChange={(e) => {
                  setCityId(e.target.value);
                  setDistrictId('');
                  clearErr('region');
                }}
              >
                <option value="">{t('userCenter.apply.region.city')}</option>
                {cities.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <select
                className={selectCls('region')}
                value={districtId}
                disabled={!cityId}
                onChange={(e) => {
                  setDistrictId(e.target.value);
                  clearErr('region');
                }}
              >
                <option value="">{t('userCenter.apply.region.district')}</option>
                {districts.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
            {fieldErrors.region && <div className="mt-1 text-[11.5px] text-[#8f1d24]">{fieldErrors.region}</div>}
          </div>
          )}

          {/* ── 服务类型（仅入驻服务商） ── */}
          {!isJoin && layer === 'PROVIDER' && (
            <div>
              <Label required>{t('userCenter.apply.scope.label')}</Label>
              <div className="flex flex-wrap gap-2">
                {SERVICE_SCOPES.map((s) => {
                  const on = scopes.includes(s.value);
                  return (
                    <button
                      key={s.value}
                      type="button"
                      aria-pressed={on}
                      data-testid={`apply-scope-${s.value}`}
                      onClick={() => {
                        setScopes(on ? scopes.filter((x) => x !== s.value) : [...scopes, s.value]);
                        clearErr('scopes');
                      }}
                      className={`rounded-full border px-3 py-1 text-[12.5px] transition ${
                        on
                          ? 'border-[#D24830] bg-[rgba(210,72,48,0.10)] font-semibold text-[#D24830]'
                          : 'border-[rgba(74,60,42,0.14)] text-[#4c4236] hover:border-[#D24830]/40'
                      }`}
                    >
                      {t(`common:${s.key}`)}
                    </button>
                  );
                })}
              </div>
              {fieldErrors.scopes && <div className="mt-1 text-[11.5px] text-[#8f1d24]">{fieldErrors.scopes}</div>}
            </div>
          )}

          {/* ── 归属团队（仅加入隧道，管理总台为虚拟团队无需选择） ── */}
          {isJoin && !isConsoleJoin && (
            <div>
              <Label required>{t('userCenter.apply.target.label')}</Label>
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <input
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder={t('userCenter.apply.target.search')}
                  className="h-[36px] w-full max-w-[320px] rounded-md border border-[rgba(74,60,42,0.16)] px-2.5 text-[13.5px] outline-none focus:border-[#D24830]"
                />
                <span className="text-[12px] text-[#6e5f4a]">
                  {t('userCenter.apply.target.count')}：{targets.length}
                </span>
              </div>
              <select
                className={selectCls('target')}
                value={targetId}
                onChange={(e) => {
                  setTargetId(e.target.value);
                  clearErr('target');
                }}
              >
                <option value="">{t('userCenter.apply.target.placeholder')}</option>
                {targets.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                    {o.regionLabel ? ` · ${o.regionLabel}` : ''}
                  </option>
                ))}
              </select>
              {fieldErrors.target && <div className="mt-1 text-[11.5px] text-[#8f1d24]">{fieldErrors.target}</div>}
            </div>
          )}

        </div>
      </Panel>

      {/* ── 主体资质材料：从「申请类型」板块拆出，作为其下方独立板块 ──
          组件 / 字段 / 布局严格对齐运营端 UserApplyForm 的同名 Panel：
          标题栏（Panel title）+ 浅米底字段区（bg-[#faf7f1]），字段 = 账户详情「身份认证资料」User 表 9 字段。
          🔴 data-testid 放在外层包裹 div（含标题栏），保证既有 E2E 的板块文本 / 位置 / 截图断言不漂移。
          入驻 + 加入×服务商/代理商 仍共用同一段 JSX，禁止复制第二份实现。 */}
      {showMaterialPanel && (
        <div data-testid="panel-identity-material">
          <Panel title={t('userCenter.apply.material.title', { defaultValue: '主体资质材料' })}>
            <div className="bg-[#faf7f1] px-4 py-4">
              <p className="mb-2 text-[12px] leading-snug text-[#6e5f4a]">
                {t('userCenter.apply.material.hint', {
                  defaultValue: '材料随申请一并提交，代理商据此做资质一审；请填写与证件一致的信息。',
                })}
              </p>
              <p className="mb-3 text-[12px] leading-snug text-[#14676b]">
                {t('userCenter.apply.material.autofillHint', {
                  defaultValue: '已根据账户资料自动回填已有信息，请核对；资料中缺失的字段请手动填写（带 * 为必填）。',
                })}
              </p>

              {/* 行内标签布局：左 5 / 中 2 / 右 5 的三列网格，第二行住址跨右两列 */}
              <div className="grid grid-cols-12 gap-x-3 gap-y-3">
                <div className="col-span-12 md:col-span-5">
                  <MaterialInline
                    label={t('userCenter.apply.material.applicantNameLabel', { defaultValue: '申请人姓名' })}
                    required
                    errKey="realName"
                    labelWidth={76}
                  >
                    <input
                      className={inputCls('realName')}
                      value={identity.realName}
                      onChange={(e) => setId('realName', e.target.value)}
                      placeholder={t('userCenter.apply.material.applicantNamePh', { defaultValue: '请填写真实姓名' })}
                      data-testid="material-realName"
                    />
                  </MaterialInline>
                </div>
                <div className="col-span-6 md:col-span-2">
                  <MaterialInline
                    label={t('userCenter.apply.material.genderLabel', { defaultValue: '性别' })}
                    required
                    errKey="gender"
                    labelWidth={30}
                  >
                    <select
                      className={selectCls('gender')}
                      value={identity.gender}
                      onChange={(e) => setId('gender', e.target.value)}
                      data-testid="material-gender"
                    >
                      <option value="">{t('userCenter.apply.material.selectPh', { defaultValue: '请选择' })}</option>
                      {GENDER_OPTIONS.map((g) => (
                        <option key={g.value} value={g.value}>
                          {g.label}
                        </option>
                      ))}
                    </select>
                  </MaterialInline>
                </div>
                <div className="col-span-6 md:col-span-5">
                  <MaterialInline
                    label={t('userCenter.apply.material.nationLabel', { defaultValue: '民族' })}
                    required
                    errKey="nation"
                    labelWidth={30}
                  >
                    <select
                      className={selectCls('nation')}
                      value={identity.nation}
                      onChange={(e) => setId('nation', e.target.value)}
                      data-testid="material-nation"
                    >
                      <option value="">{t('userCenter.apply.material.selectPh', { defaultValue: '请选择' })}</option>
                      {NATIONS_56.map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </MaterialInline>
                </div>

                <div className="col-span-12 md:col-span-5">
                  <MaterialInline
                    label={t('userCenter.apply.material.certNoLabel', { defaultValue: '证件号码' })}
                    required
                    errKey="idCard"
                    labelWidth={76}
                  >
                    <input
                      className={inputCls('idCard')}
                      value={identity.idCard}
                      onChange={(e) => setId('idCard', e.target.value)}
                      placeholder={t('userCenter.apply.material.certNoPh', {
                        defaultValue: '身份证号 / 统一社会信用代码',
                      })}
                      data-testid="material-idCard"
                    />
                  </MaterialInline>
                </div>
                <div className="col-span-12 md:col-span-7">
                  <MaterialInline
                    label={t('userCenter.apply.material.addressLabel', { defaultValue: '住址' })}
                    required
                    errKey="idCardAddress"
                    labelWidth={40}
                  >
                    <input
                      className={inputCls('idCardAddress')}
                      value={identity.idCardAddress}
                      onChange={(e) => setId('idCardAddress', e.target.value)}
                      placeholder={t('userCenter.apply.material.addressPh', { defaultValue: '请填写家庭住址' })}
                      data-testid="material-idCardAddress"
                    />
                  </MaterialInline>
                </div>

                <div className="col-span-12 md:col-span-5">
                  <MaterialInline
                    label={t('userCenter.apply.material.certExpireLabel', { defaultValue: '证件有效期' })}
                    required={!identity.idCardLongTerm}
                    errKey="idCardExpire"
                    labelWidth={86}
                  >
                    <input
                      type="date"
                      className={inputCls('idCardExpire')}
                      value={identity.idCardExpire}
                      disabled={identity.idCardLongTerm}
                      onChange={(e) => setId('idCardExpire', e.target.value)}
                      data-testid="material-idCardExpire"
                    />
                  </MaterialInline>
                </div>
                <div className="col-span-12 flex items-center md:col-span-7">
                  <label className="flex cursor-pointer items-center gap-2 text-[12.5px] text-[#4c4236]">
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5"
                      checked={identity.idCardLongTerm}
                      onChange={(e) => {
                        setId('idCardLongTerm', e.target.checked);
                        clearErr('idCardExpire');
                      }}
                      data-testid="material-idCardLongTerm"
                    />
                    {t('userCenter.apply.material.certLongTerm', { defaultValue: '证件长期有效' })}
                  </label>
                </div>
              </div>

              {/* 身份证正反面：共享 16:10 证件框（两列内居中），URL 直接写入 User.idCardFront / idCardBack */}
              <div className="mt-3 grid grid-cols-2 gap-3">
                <div className="w-full">
                  {certPhotoBox('front', 'idCardFront', t('userCenter.apply.material.idCardFront', { defaultValue: '身份证 · 人像面' }))}
                </div>
                <div className="w-full">
                  {certPhotoBox('back', 'idCardBack', t('userCenter.apply.material.idCardBack', { defaultValue: '身份证 · 国徽面' }))}
                </div>
              </div>

              {/* 其他资质附件：申请单业务附件，非身份资料副本 */}
              <div className="mt-3">
                <div className="mb-1 text-[12px] text-[#6e5f4a]">
                  {t('userCenter.apply.material.attachmentsLabel', { defaultValue: '其他资质附件' })}
                  <span className="ml-0.5 text-[#D24830]">*</span>
                </div>
                <CertUpload
                  value={attachments}
                  onChange={(next) => {
                    setAttachments(next);
                    clearErr('attachments');
                  }}
                  tone="light"
                  showIcon={false}
                  boxBg="#f4f1ec"
                  accept="image/*,.pdf"
                  hint={t('userCenter.apply.material.attachmentsPh', {
                    defaultValue: '每行一个附件链接（营业执照 / 身份证正反面等）',
                  })}
                />
                {fieldErrors.attachments && (
                  <div className="mt-1 text-[11.5px] text-[#8f1d24]">{fieldErrors.attachments}</div>
                )}
              </div>
            </div>
          </Panel>
        </div>
      )}

      {/* ── 申请说明 ── */}
      <Panel title={t('userCenter.apply.reasonTitle')}>
        <div className="px-4 py-4">
          <LongTextInput
            value={reason}
            maxLength={MAX_REASON}
            onChange={(v) => {
              setReason(v);
              clearErr('reason');
            }}
            rows={5}
            placeholder={t('userCenter.apply.reasonPlaceholder')}
            error={fieldErrors.reason}
            aiScene="apply_reason"
            textareaProps={{ 'data-testid': 'apply-reason-input' } as TextareaHTMLAttributes<HTMLTextAreaElement>}
          />
          <div className="mt-1 text-[12px] text-[#6e5f4a]">{t('userCenter.apply.reasonHint')}</div>
          {error && <p className="mt-2 text-[13px] text-[#8f1d24]">{error}</p>}
          {toast && <p className="mt-2 text-[13px] text-[#0f5a4e]">{toast}</p>}
          <div className="mt-3 flex justify-end gap-3">
            {/* 暂存：保存已修改内容但保持未提交状态（与运营端同位置 / 同文案 / 同链路） */}
            <button
              type="button"
              data-testid="apply-draft-btn"
              disabled={submitting}
              onClick={saveDraft}
              className="rounded-lg border border-[rgba(74,60,42,0.22)] bg-[#fffefb] px-5 py-2 text-sm text-[#4c4236] transition hover:border-[#14676b]/50 hover:text-[#14676b] disabled:opacity-50"
            >
              {t('userCenter.apply.saveDraft', { defaultValue: '暂存' })}
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={cancelBack}
              className="rounded-lg border border-[rgba(74,60,42,0.22)] bg-[#fffefb] px-5 py-2 text-sm text-[#4c4236] transition hover:border-[#D24830]/40 hover:text-[#D24830] disabled:opacity-50"
            >
              {t('userCenter.apply.cancelBack', { defaultValue: '取消返回' })}
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={submit}
              className="rounded-lg bg-[#D24830] px-5 py-2 text-sm font-medium text-white transition hover:bg-[#B23A22] disabled:opacity-50"
            >
              {submitting
                ? t('common:userCenter.loading')
                : editingId
                  ? editOriginStatus === 'WITHDRAWN'
                    ? t('userCenter.apply.resubmitAgain', { defaultValue: '重新提交' })
                    : t('userCenter.apply.submitEdit', { defaultValue: '提交修改' })
                  : t('userCenter.apply.submit')}
            </button>
          </div>
        </div>
      </Panel>
    </div>
  );
}
