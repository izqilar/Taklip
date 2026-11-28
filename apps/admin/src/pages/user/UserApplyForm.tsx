/**
 * 用户视角 · 业务申请表单（运营端镜像，路由 /user/apply-form）
 *
 * 2026-11-13：「资格申请」详情页以 web 端 /user/apply 为唯一基准对齐后，
 * 详情页只保留「我的身份」+「我的申请」，新建业务统一经页头「新建业务申请」
 * 按钮进入本独立表单页（与 web 端 /user/apply-form 同构）。
 *
 * 本页内容 = 原内联于 UserApply.tsx 的「申请方式 / 主体资质材料 / 申请说明」
 * 三块**原样迁移**：字段、控件、校验、身份资料回填（user/dashboard.profile）、
 * 附件上传、双隧道提交契约全部不变；仅把「申请方式」面板标题收编为页面标题
 * 「业务申请表单」，并把提交后的反馈改为回到列表页展示回执（与 web 同款）。
 *
 * 双隧道语义（勿混淆）：
 *   ① 加入 JOIN：加入已有服务商 / 代理商团队，身份仍是普通用户 → 目标团队拥有者审批。
 *   ② 入驻 SETTLE：资格升级，User.role 变更 → 总台 ADMIN 初审 / 终审。
 *
 * 数据作用域：所有端点都带 `userId=<objectScope.id>`，服务端
 * `UserConsoleController.resolveUserId` 决定归属（USER 恒取本人，ADMIN/AGENT 走辖区校验）。
 *
 * ⚠️ 术语：正式文案统一「入驻」，不用「入住」。
 *
 * 🔴 2026-11-13 第六轮：「申请类型」板块与 web `ApplyForm.tsx` 严格对齐 ——
 *    申请类型 / 申请层次改为「单选圆圈 + 朱砂描边」单选卡，第三列补同款蓝色「操作提示」卡；
 *    字段按链路呈现：加入×服务商/代理商 → 所属区域（选填）+ 归属团队 *；
 *    入驻×服务商 → 所属区域 * + 服务类型 *（胶囊多选）；入驻×代理商 → 所属区域 *。
 *    「主体资质材料」保持独立 Panel 不变（本轮 web 端改为对齐此实现）。
 *
 * 🔴 2026-11-13 第九轮：新增「编辑原申请内容并重新提交」模式（与 web `ApplyForm.tsx` 同构）。
 *    运营端侧账号（SERVICE_PROVIDER / AGENT / USER 自助）无法登录 web 端，故旧版详情页
 *    「编辑并重新提交」只弹「请在 web 端操作」等于功能缺失。现由详情页带
 *    `?edit=<id>&kind=JOIN|SETTLE` 进入本页：载入原单详情 → 逐字段回填（含区域反查、
 *    原团队兜底、身份资料、附件）→ 编辑期锁定申请类型 → 提交走 `/resubmit` 端点
 *    （沿用原单号与审批流，不新建申请）。新建路径的字段、校验、提交契约零改动。
 *
 * 🔴 2026-11-13 第十轮：本页同时是「运营端服务商视角」/sp/qualification-apply 的编辑重提
 *    落点。ADMIN 视察他人时 objectScope 只存在 React state，跨路由 / 刷新即丢失；
 *    不带 userId 时服务端 resolveUserId 会回落演示用户（详情 404 / 串档）。故深链新增：
 *      · userId=<被视察对象> —— uid 的 URL 兜底（objectScope 优先）；
 *      · from=sp —— 提交 / 取消后回跳 /sp/qualification-apply，而非错跳 /user/apply。
 *    from 缺省时行为与第九轮完全一致（回 /user/apply），web 端零改动。
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Input, Select, Checkbox, message } from 'antd';
import { LongTextArea } from '../../components/ui/LongTextArea';
import { useCustom } from '@refinedev/core';
import { PageHead } from '../../components/ui/PageHead';
import { Panel } from '../../components/ui/Panel';
import { useLayer } from '../../providers/layerContext';
import { t } from '../../i18n/t';
import { T } from '../../config/theme';
import { API_URL, authHeaders, jsonHeaders } from '../../utility';
import type { ApplyKind, OrgLayer } from '../../components/user/applyDetail';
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
import {
  clearApplyDraft,
  formatDraftTime,
  readApplyDraft,
  writeApplyDraft,
  type ApplyDraftForm,
} from '@h5design/qualification-ui';

type ApplyMode = ApplyKind;

/** 申请层次合法枚举（草稿恢复时做形状校验；与 web `ApplyForm.tsx` 同一组值） */
const ORG_LAYERS: OrgLayer[] = ['PROVIDER', 'AGENT', 'CONSOLE'];

interface RegionNode {
  id: string;
  name: string;
  level: number;
  regionPath: string | null;
  children?: RegionNode[];
}

interface JoinTarget {
  id: string;
  name: string;
  phone: string | null;
  regionLabel: string | null;
  regionPath: string | null;
}

/** 6 种服务类型（键指向 common:userCenter.svc.*；zh 兜底与 web zh-CN 完全同文案） */
const SERVICE_SCOPES: { value: string; key: string; zh: string }[] = [
  { value: 'DESIGN', key: 'design', zh: '婚礼设计' },
  { value: 'PHOTO', key: 'photo', zh: '摄影跟拍' },
  { value: 'VENUE', key: 'venue', zh: '宴会场地' },
  { value: 'FLORAL', key: 'floral', zh: '花艺布置' },
  { value: 'STEWARD', key: 'steward', zh: '婚庆主持' },
  { value: 'PERFORM', key: 'perform', zh: '演出表演' },
];

/** 与 web ApplyForm.tsx「操作提示」卡同色（web 端硬编码蓝，双端文案与视觉零差异） */
const TIP_TITLE = '#1d4ed8';
const TIP_TEXT = '#2563eb';
/** 单选卡选中态底色：与 web 端 `rgba(210,72,48,0.06)` 完全一致 */
const RADIO_CHECKED_BG = 'rgba(210,72,48,0.06)';

const MAX_REASON = 500;

/** 可「编辑并重新提交」的状态：与 web `Apply.tsx` / 表格 `applyTable.tsx` / 后端两个 resubmit 端点同口径 */
const EDITABLE_STATUSES = ['REJECTED', 'WITHDRAWN'];

/** 根据 regionPath（如 "65/6501/650103"）反查三级联动选中项（与 web ApplyForm.tsx 同一算法） */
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
  return { provinceId: province.id, cityId: city?.id ?? '', districtId: district?.id ?? '' };
}

const A = (k: string, zh: string) => t(`common:userCenter.apply.${k}`, zh);

export const UserApplyForm = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const { objectScope, readonly } = useLayer();
  /** 视察对象优先取 objectScope；ADMIN 从服务商视角带 ?userId= 进入 / 刷新时用它兜底，
   *  否则服务端 resolveUserId 会回落到演示用户，导致详情 404 或串档。 */
  const uid = objectScope?.id || params.get('userId') || '';
  const qs = uid ? `?userId=${uid}` : '';
  /** 来源视角：服务商视角的「资格申请」独立页，提交 / 取消后须回本页（缺省回用户视角） */
  const from = params.get('from');
  const returnTo = from === 'sp' ? '/sp/qualification-apply' : from === 'agent' ? '/agent/role-apply' : '/user/apply';
  /** 编辑重提：原申请 id / 所属隧道（JOIN | SETTLE），由详情页「编辑并重新提交」按钮带入 */
  const editId = params.get('edit') || '';
  const editKindParam = (params.get('kind') || '').toUpperCase();
  /** 🔴 代理商视角「新建」资格申请：代理商只能加入管理总台团队 —— 表单收敛为唯一
   *  「加入管理总台团队」隧道（orgType=CONSOLE），隐藏申请类型 / 层次 / 区域 / 归属团队 / 材料。
   *  编辑重提（带 edit=）保留完整表单，避免破坏历史 JOIN/SETTLE 原单的就地重提契约。 */
  const isAgentNewApply = from === 'agent' && !editId;

  /* ── 表单状态 ── */
  const [mode, setMode] = useState<ApplyMode>('JOIN');
  const [layer, setLayer] = useState<OrgLayer>('PROVIDER');
  const [tree, setTree] = useState<RegionNode[]>([]);
  const [provinceId, setProvinceId] = useState('');
  const [cityId, setCityId] = useState('');
  const [districtId, setDistrictId] = useState('');
  const [keyword, setKeyword] = useState('');
  const [targetId, setTargetId] = useState('');
  const [scopes, setScopes] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  /* ── 主体资质材料：与账户详情「身份认证资料」同一份 User 表资料（单一数据源） ── */
  const [identity, setIdentity] = useState<IdentityMaterialFields>(EMPTY_IDENTITY_MATERIAL);
  const [attachments, setAttachments] = useState<string[]>([]);
  const [certBusy, setCertBusy] = useState<'front' | 'back' | ''>('');
  const [submitting, setSubmitting] = useState(false);
  /* ── 编辑重提状态 ── */
  /** 正在编辑的原申请 id（非空 = 重提模式，提交走 /resubmit） */
  const [editingId, setEditingId] = useState<string | null>(null);
  /** 原单隧道：纵深防御，提交端点以它为准（编辑期申请类型已锁定） */
  const [editKind, setEditKind] = useState<ApplyMode>('SETTLE');
  const [editOriginStatus, setEditOriginStatus] = useState<'REJECTED' | 'WITHDRAWN' | null>(null);
  const [editOriginCode, setEditOriginCode] = useState('');
  /** 原单区域：区域树反查失败 / 用户未重选时沿用，避免重提把辖区清空 */
  const [fallbackRegion, setFallbackRegion] = useState<{ regionPath: string | null; label: string | null } | null>(null);
  const [editRegionPath, setEditRegionPath] = useState<string | null>(null);
  /** 原目标团队：可能已不在检索候选（改名 / 区域变更 / 停用），兜底保留为可选项 */
  const [targetFallback, setTargetFallback] = useState<JoinTarget | null>(null);
  const [editLoading, setEditLoading] = useState(!!editId);
  const [loadError, setLoadError] = useState('');
  /* ── 本地暂存（草稿）：端 + 视察对象 + 原单 id 隔离，与 web 端同一存储契约 ── */
  const draftScope = `admin:${uid || 'self'}:${editId || 'new'}`;
  /** 已恢复的暂存快照（提示条显示时间 + 清除入口） */
  const [draftRestored, setDraftRestored] = useState<{ savedAt: number } | null>(null);
  /** 「暂存」内联回执（与 web 端同款：明确「申请仍未提交」） */
  const [draftToast, setDraftToast] = useState('');
  /** 每个 scope 只自动恢复一次；重提详情载入完成后才执行，避免被原单回填覆盖 */
  const draftRestoredRef = useRef(false);
  /** 用户手动改过的身份字段（含草稿恢复值）：dashboard profile 异步到达时不得回灌覆盖 */
  const touchedRef = useRef<Set<keyof IdentityMaterialFields>>(new Set());

  const isJoin = mode === 'JOIN';
  /** 加入管理总台：虚拟团队（orgId='console'），无辖区、无归属团队、无主体资质材料 */
  const isConsoleJoin = isJoin && layer === 'CONSOLE';
  /** 「主体资质材料」显示范围：入驻全层次 + 加入 × 服务商 / 代理商（与 web 端同口径）。
   *  🔴 2026-11-12：与 web 表单共用同一段板块 JSX，不在运营端另建第二份实现。 */
  const showMaterialPanel = !isAgentNewApply && (!isJoin || layer === 'PROVIDER' || layer === 'AGENT');
  const provinces = useMemo(() => tree.filter((r) => r.level === 1), [tree]);
  const cities = useMemo(() => provinces.find((p) => p.id === provinceId)?.children ?? [], [provinces, provinceId]);
  const districts = useMemo(() => cities.find((c) => c.id === cityId)?.children ?? [], [cities, cityId]);

  /** 当前已选区域（取最末一级） */
  const selectedRegion = useMemo(() => {
    const p = provinces.find((x) => x.id === provinceId);
    if (!p) return null;
    const c = cities.find((x) => x.id === cityId);
    const d = districts.find((x) => x.id === districtId);
    const last = d ?? c ?? p;
    const names = [p.name, c?.name, d?.name].filter(Boolean) as string[];
    return { id: last.id, label: names.join(' / '), regionPath: last.regionPath ?? null };
  }, [provinces, cities, districts, provinceId, cityId, districtId]);

  /* ── 身份资料权威来源（账户详情「身份认证资料」） ── */
  const { data: dashData } = useCustom<any>({
    url: `user/dashboard${qs}`,
    method: 'get',
    queryOptions: { retry: false },
  });
  const profile = dashData?.data?.profile;
  /** 身份资料快照键：稳定触发自动回填，避免 useCustom 每次 render 的新对象引用导致重复 setState */
  const profileKey = profile ? JSON.stringify(readIdentityMaterial(profile)) : '';

  /* ── 加入隧道的目标团队候选 ── */
  const targets = useCustom<JoinTarget[]>({
    url: `user/join-targets?orgType=${layer}&regionId=${selectedRegion?.id ?? ''}&keyword=${encodeURIComponent(keyword)}`,
    method: 'get',
    // 管理总台为虚拟团队，没有可检索的归属团队候选
    queryOptions: { retry: false, enabled: isJoin && !isConsoleJoin },
  }).data?.data;
  /** 重提时把原团队并入候选：否则原团队已下线 / 改名时下拉里选不到，提交会被「请选择团队」拦死 */
  const targetOptions = useMemo(() => {
    const list = targets ?? [];
    return targetFallback && !list.some((x) => x.id === targetFallback.id)
      ? [targetFallback, ...list]
      : list;
  }, [targets, targetFallback]);

  /* ── 主体资质材料：从「身份认证资料」(user/dashboard profile) 自动回填 ──
   * 逐字段合并而非整体覆盖：dashboard.profile 恒为完整 User 表投影，可补齐登录态缺的 8 个字段；
   * 同时不覆盖用户已输入 / 修改的值（运营端代管他人时 profile 会异步刷新）。 */
  useEffect(() => {
    if (!profile) return;
    setIdentity((prev) => {
      const merged = mergeIdentityMaterial(prev, readIdentityMaterial(profile));
      if (touchedRef.current.size === 0) return merged;
      const out: IdentityMaterialFields = { ...merged };
      touchedRef.current.forEach((k) => {
        (out as unknown as Record<string, unknown>)[k] = prev[k];
      });
      return out;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileKey]);

  /* ── 编辑重提：载入原申请详情并逐字段回填（?edit=<id>&kind=JOIN|SETTLE）──
   * 双隧道共用入口，端点都带 objectScope 的 userId，自助 / 监督视角取数口径一致。
   * 后端两个 resubmit 端点与此处、列表页按钮共用「仅 REJECTED / WITHDRAWN 可编辑」守卫。 */
  useEffect(() => {
    if (!editId) return;
    let alive = true;
    const load = (url: string) =>
      fetch(`${API_URL}/${url}`, { headers: authHeaders() }).then(async (r) => {
        const b = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(b?.message || '原申请加载失败');
        return b?.data ?? b;
      });
    const joinUrl = `user/join-applications/${editId}${qs}`;
    const settleUrl = `user/qualifications/${editId}${qs}`;
    const pending = editKindParam === 'JOIN' ? load(joinUrl) : load(settleUrl).catch(() => load(joinUrl));
    pending
      .then((q: any) => {
        if (!alive || !q) return;
        if (!EDITABLE_STATUSES.includes(q.status)) {
          setLoadError(A('editNotAllowed', '该申请当前状态不可编辑（仅被驳回 / 已撤回的申请可编辑并重新提交）'));
          setEditingId(null);
          setEditLoading(false);
          return;
        }
        setEditingId(q.id);
        setEditOriginStatus(q.status === 'WITHDRAWN' ? 'WITHDRAWN' : 'REJECTED');
        setEditOriginCode(q.code ?? '');
        setReason(q.reason ?? '');
        // 管理总台是全球唯一全域管理员，不依赖辖区：重提时不回填 / 不提示区域，也不做区域反查
        const isConsoleOrigin = q.orgType === 'CONSOLE';
        setFallbackRegion(
          isConsoleOrigin ? null : { regionPath: q.regionPath ?? null, label: q.regionLabel ?? null },
        );
        setEditRegionPath(isConsoleOrigin ? null : q.regionPath ?? null);
        if (q.orgType || editKindParam === 'JOIN') {
          // JOIN 隧道：TeamJoinApplication 有 orgType；资格申请为 kind
          setEditKind('JOIN');
          setMode('JOIN');
          // 🔴 CONSOLE 不得回落成 PROVIDER：否则重提会把 orgType 改错并带上虚拟 orgId='console'
          //    去查真实 User，后端必然 404「目标团队不存在」
          setLayer(isConsoleOrigin ? 'CONSOLE' : q.orgType === 'AGENT' ? 'AGENT' : 'PROVIDER');
          setTargetId(isConsoleOrigin ? '' : q.orgId ?? '');
          setTargetFallback(
            isConsoleOrigin || !q.orgId
              ? null
              : {
                  id: q.orgId,
                  name: q.orgName ?? A('originalTeam', '原团队'),
                  phone: null,
                  regionLabel: q.regionLabel ?? null,
                  regionPath: q.regionPath ?? null,
                },
          );
        } else {
          setEditKind('SETTLE');
          setMode('SETTLE');
          setLayer(q.kind === 'agent' ? 'AGENT' : 'PROVIDER');
          setScopes(Array.isArray(q.serviceScopes) ? q.serviceScopes : []);
          // 详情 assemble() 已把身份资料从 User 表装配出来，逐字段回填（空值沿用资料回填结果）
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
        }
        setEditLoading(false);
      })
      .catch((e: any) => {
        if (!alive) return;
        setLoadError(e?.message || A('progressLoadFailed', '原申请加载失败'));
        setEditingId(null);
        setEditLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editId]);

  /* ── 区域树 ── */
  useEffect(() => {
    fetch(`${API_URL}/regions/tree`, { headers: authHeaders() })
      .then((r) => r.json())
      .then((b) => setTree(Array.isArray(b) ? b : []))
      .catch(() => setTree([]));
  }, []);

  /* ── 区域树就绪后：消费编辑重提的 regionPath 反查三级联动 ── */
  useEffect(() => {
    if (!editRegionPath || tree.length === 0) return;
    const r = resolveRegionByPath(tree, editRegionPath);
    if (r) {
      setProvinceId(r.provinceId);
      setCityId(r.cityId);
      setDistrictId(r.districtId);
    }
    setEditRegionPath(null);
  }, [tree, editRegionPath]);

  /* ── 目标切换：旧选择不再在候选列表里则清空（候选为空时不判定，避免异步竞态清空重提的原团队） ── */
  useEffect(() => {
    if (editLoading || targetOptions.length === 0) return;
    if (!targetOptions.some((x) => x.id === targetId)) setTargetId('');
  }, [targetOptions, targetId, editLoading]);

  /* ── 暂存恢复：重提详情载入完成后一次性把「已修改但尚未提交」的内容灌回表单 ──
   * 与 web `ApplyForm.tsx` 同契约：晚于原单回填（editLoading=false）、短路区域反查、
   * 身份字段登记 touched 防止 dashboard profile 异步回灌；代理商新建收敛为 JOIN × CONSOLE。 */
  useEffect(() => {
    if (editLoading || draftRestoredRef.current) return;
    draftRestoredRef.current = true;
    const d = readApplyDraft(draftScope);
    if (!d) return;
    const restoredMode: ApplyMode = isAgentNewApply ? 'JOIN' : d.mode === 'SETTLE' ? 'SETTLE' : 'JOIN';
    const restoredLayer = isAgentNewApply
      ? ('CONSOLE' as OrgLayer)
      : ORG_LAYERS.includes(d.layer as OrgLayer)
        ? (d.layer as OrgLayer)
        : ('PROVIDER' as OrgLayer);
    setMode(restoredMode);
    setLayer(restoredMode === 'SETTLE' && restoredLayer === 'CONSOLE' ? 'PROVIDER' : restoredLayer);
    setProvinceId(d.provinceId);
    setCityId(d.cityId);
    setDistrictId(d.districtId);
    setKeyword(d.keyword);
    setTargetId(d.targetId);
    setTargetFallback((d.targetFallback as unknown as JoinTarget | null) ?? null);
    setScopes(d.scopes);
    setIdentity({ ...EMPTY_IDENTITY_MATERIAL, ...d.identity } as IdentityMaterialFields);
    Object.keys(d.identity).forEach((k) => touchedRef.current.add(k as keyof IdentityMaterialFields));
    setAttachments(d.attachments);
    setReason(d.reason);
    setEditRegionPath(null);
    setDraftRestored({ savedAt: d.savedAt });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editLoading, draftScope]);

  /** 写入单个身份资料字段（User 表字段，与 web 业务申请表单同契约） */
  const setId = <K extends keyof IdentityMaterialFields>(key: K, value: IdentityMaterialFields[K]) => {
    touchedRef.current.add(key);
    setIdentity((prev) => ({ ...prev, [key]: value }));
  };

  /** 证件影像 / 资质附件上传：复用 POST /assets/upload（运营端带鉴权头） */
  async function uploadFiles(files: File[]): Promise<string[]> {
    const urls: string[] = [];
    for (const f of files) {
      const fd = new FormData();
      fd.append('file', f);
      const res = await fetch(`${API_URL}/assets/upload`, { method: 'POST', headers: authHeaders(), body: fd });
      const b = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(b?.message || '上传失败');
      const url = b?.url ?? b?.data?.url;
      if (url) urls.push(url);
    }
    return urls;
  }

  async function uploadCertImage(file: File, key: 'idCardFront' | 'idCardBack', side: 'front' | 'back') {
    setCertBusy(side);
    try {
      const urls = await uploadFiles([file]);
      if (urls[0]) setId(key, urls[0]);
    } catch (e: any) {
      message.error(e?.message || '上传失败，请重试');
    } finally {
      setCertBusy('');
    }
  }

  async function uploadAttachments(files: FileList | null) {
    try {
      const urls = await uploadFiles(Array.from(files ?? []).slice(0, Math.max(0, 6 - attachments.length)));
      if (urls.length) setAttachments((p) => [...p, ...urls]);
    } catch (e: any) {
      message.error(e?.message || '上传失败，请重试');
    }
  }

  async function submit() {
    const reasonText = reason.trim();
    if (!reasonText) return void message.warning(A('reasonRequired', '请填写申请说明'));
    // 隧道判定：重提以原单所属隧道为准（编辑期申请类型已锁定，此处为纵深防御）
    // 代理商新建强制 JOIN × CONSOLE（管理总台虚拟团队）
    const tunnelJoin = isAgentNewApply ? true : editingId ? editKind === 'JOIN' : isJoin;
    // 管理总台为虚拟团队（orgId='console'）：既不需要归属团队，也不依赖辖区
    if (tunnelJoin && !isAgentNewApply && !isConsoleJoin && !targetId)
      return void message.warning(A('needTarget', '请选择要加入的团队'));
    // 重提时若未重新选择区域，沿用原单区域（新建时 fallbackRegion 恒为 null，契约不变）
    const region = selectedRegion ?? fallbackRegion;
    if (!tunnelJoin && layer === 'AGENT' && !region) return void message.warning(A('needRegion', '代理商入驻须选择完整辖区（省 / 市 / 区县）'));
    if (!tunnelJoin && layer === 'PROVIDER' && scopes.length === 0) return void message.warning(A('needScope', '请至少选择一项服务类型'));
    // 主体资质材料（入驻隧道）：与 web 表单同口径的带 * 字段校验
    if (!tunnelJoin) {
      const miss: string[] = [];
      if (!identity.realName.trim()) miss.push('申请人姓名');
      if (!identity.gender.trim()) miss.push('性别');
      if (!identity.nation.trim()) miss.push('民族');
      if (!identity.idCard.trim()) miss.push('证件号码');
      if (!identity.idCardAddress.trim()) miss.push('住址');
      if (!identity.idCardLongTerm && !identity.idCardExpire.trim()) miss.push('证件有效期');
      if (!attachments.length) miss.push('其他资质附件');
      if (miss.length) return void message.warning(`请补充主体资质材料：${miss.join('、')}`);
    }

    setSubmitting(true);
    try {
      const base = tunnelJoin ? 'user/join-applications' : 'user/qualifications';
      // 🔴 编辑重提：走原单 /resubmit（沿用单号与审批流，不新建申请）；新建仍走集合端点
      const path = editingId ? `${base}/${editingId}/resubmit` : base;
      // 加入管理总台（用户视角单选项 / 代理商新建）都走同一个 CONSOLE 虚拟团队契约
      const consoleJoin = isAgentNewApply || isConsoleJoin;
      const body = tunnelJoin
        ? {
            userId: uid,
            orgType: consoleJoin ? 'CONSOLE' : layer,
            orgId: consoleJoin ? undefined : targetId,
            regionPath: consoleJoin ? null : region?.regionPath ?? null,
            regionLabel: consoleJoin ? null : region?.label ?? null,
            reason: reasonText,
          }
        : {
            userId: uid,
            kind: layer === 'AGENT' ? 'agent' : 'provider',
            reason: reasonText,
            serviceScopes: layer === 'PROVIDER' ? scopes : [],
            regionPath: region?.regionPath ?? null,
            regionLabel: region?.label ?? null,
            // 单一数据源：只提交身份资料对象，服务端同事务写 User 表（不再传材料副本）
            identity: toIdentityMaterialInput(identity),
            attachments,
          };
      const res = await fetch(`${API_URL}/${path}`, {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify(body),
      });
      const b = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(Array.isArray(b?.message) ? b.message.join('; ') : b?.message || '提交失败');
      if (b?.duplicated) {
        message.info(A('duplicated', '你已提交过同类申请，请勿重复提交'));
        return;
      }
      setReason('');
      setScopes([]);
      setTargetId('');
      // 与 web 端同款回执：回到「资格申请」流水页，由列表页展示内联提交回执
      const toast = editingId
        ? A('resubmitted', '已重新提交，等待审核')
        : A('submitted', '申请已提交，请等待审批');
      clearApplyDraft(draftScope); // 已提交：本地草稿失去意义
      navigate(returnTo, { replace: true, state: { toast } });
    } catch (e: any) {
      message.error(e?.message || A('submitFailed', '提交失败，请稍后重试'));
    } finally {
      setSubmitting(false);
    }
  }

  /** 取消返回：优先路由后退；直达进入（无历史）时回申请列表页（与 web 同款） */
  function cancelBack() {
    if (location.key && location.key !== 'default') navigate(-1);
    else navigate(returnTo, { replace: true });
  }

  /** 取消编辑：放弃就地重提，回到「我的申请」列表（与 web `resubmitCancel` 同款） */
  function cancelEdit() {
    navigate(returnTo, { replace: true });
  }

  /** 暂存：只把「已修改但尚未提交」的表单内容写入本地草稿，不校验必填、不调用提交端点、
   *  不跳转、不改变申请单状态（与 web `ApplyForm.tsx.saveDraft` 同契约）。 */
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
    setLoadError('');
    setDraftToast(
      saved
        ? A('draftSaved', '已暂存：修改内容已保存，申请仍为未提交状态')
        : A('draftSaveFailed', '暂存失败：浏览器存储不可用，请检查隐私模式或存储权限'),
    );
  }

  /** 与 web `ApplyForm.tsx` 的 Radio 同款：单选圆圈 + 朱砂描边/浅朱砂底 + 标题/说明两行
   *  disabled：编辑重提期锁定「申请类型」，避免跨隧道改写原单（后端 resubmit 也按原单隧道处理） */
  const radioCard = (
    checked: boolean,
    label: string,
    desc: string,
    onClick: () => void,
    testId: string,
    disabled = false,
  ) => (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      aria-disabled={disabled}
      disabled={disabled}
      data-testid={testId}
      onClick={disabled ? undefined : onClick}
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 10,
        width: '100%',
        textAlign: 'left',
        padding: '10px 12px',
        borderRadius: 10,
        border: `1px solid ${checked ? T.accent : T.border}`,
        background: checked ? RADIO_CHECKED_BG : T.bg,
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.72 : 1,
        marginBottom: 8,
      }}
    >
      <span
        aria-hidden
        data-testid={`${testId}-dot`}
        style={{
          marginTop: 3,
          flex: 'none',
          width: 16,
          height: 16,
          borderRadius: '50%',
          border: `1px solid ${checked ? T.accent : 'rgba(74,60,42,0.30)'}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {checked && <span style={{ width: 8, height: 8, borderRadius: '50%', background: T.accent }} />}
      </span>
      <span style={{ minWidth: 0 }}>
        <div style={{ fontSize: 13.5, fontWeight: checked ? 650 : 500, color: checked ? T.accent : T.ink1 }}>{label}</div>
        <div style={{ fontSize: 12, color: T.ink3, marginTop: 2, lineHeight: 1.4 }}>{desc}</div>
      </span>
    </button>
  );

  /** 字段标签：与 web 端 Label 同款（必填 `*` / 选填「（选填）」） */
  const fieldLabel = (text: string, opts?: { required?: boolean; optional?: boolean }) => (
    <div style={{ marginBottom: 6, fontSize: 12.5, fontWeight: 600, color: T.ink3 }}>
      {text}
      {opts?.required && <span style={{ color: T.accent, marginLeft: 2 }}>*</span>}
      {opts?.optional && (
        <span style={{ marginLeft: 6, fontWeight: 400 }}>（{A('region.optional', '选填')}）</span>
      )}
    </div>
  );

  /** 主体资质材料：行内标签（标签在左、控件在右），与 web 业务申请表单同一布局 */
  const inlineMaterial = (label: string, required: boolean, control: ReactNode, labelWidth = 76) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
      <span style={{ width: labelWidth, flex: 'none', whiteSpace: 'nowrap', fontSize: 12, color: T.ink3 }}>
        {label}
        {required && <span style={{ color: T.accent, marginLeft: 2 }}>*</span>}
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>{control}</div>
    </div>
  );

  /** 证件框统一走共享组件（16:10 + hover 预览 / 替换 / 删除），与 web 端、账户详情同口径 */
  const certImageBox = (
    label: string,
    _inputId: string,
    url: string,
    side: 'front' | 'back',
    key: 'idCardFront' | 'idCardBack',
  ) => (
    <CertPhotoBox
      label={label}
      side={side}
      url={url}
      busy={certBusy === side}
      testId={`material-cert-${side}`}
      onPick={(f) => uploadCertImage(f, key, side)}
      onRemove={() => setId(key, '')}
    />
  );

  return (
    <>
      <PageHead title={A('formTitle', '业务申请表单')} onBack={cancelBack} />

      {/* 原单加载失败 / 状态不可编辑：显式告知，不放任用户在空表单上误提交 */}
      {loadError && (
        <div
          data-testid="apply-edit-error"
          style={{
            borderRadius: 10,
            border: '1px solid rgba(192,43,51,.30)',
            background: 'rgba(192,43,51,.06)',
            padding: '10px 12px',
            fontSize: 12.5,
            color: '#8f1d24',
          }}
        >
          {loadError}
        </div>
      )}

      {/* ── 业务申请表单（申请类型 / 层次 / 区域 / 团队 / 服务类型） ── */}
      <Panel testId="panel-apply-type">
        {/* 编辑重提提示条：强调「沿用原单号、不新建申请」（与 web 端同款） */}
        {editingId && (
          <div
            data-testid="apply-edit-notice"
            style={{
              margin: '12px 16px 0',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
              borderRadius: 10,
              border: '1px solid rgba(210,72,48,.40)',
              background: 'rgba(210,72,48,.06)',
              padding: '8px 12px',
              fontSize: 12.5,
              color: '#8f1d24',
            }}
          >
            <span data-testid="apply-edit-notice-text">
              {editOriginStatus === 'WITHDRAWN'
                ? A('editWithdrawnTip', '正在编辑「已撤回」的申请：修改内容后点击底部「重新提交」，沿用原单号与审批流重新进入审核（不新建申请）')
                : A('editResubmitTip', '正在编辑原申请：依据驳回意见修改内容后重新提交（不新建申请）')}
              {editOriginCode ? ` · ${A('code', '单号')}：${editOriginCode}` : ''}
              {fallbackRegion?.label ? ` · ${A('resubmitRegion', '区域')}：${fallbackRegion.label}` : ''}
            </span>
            <button
              type="button"
              onClick={cancelEdit}
              style={{
                border: '1px solid rgba(210,72,48,.40)',
                background: 'transparent',
                color: '#8f1d24',
                borderRadius: 6,
                padding: '4px 10px',
                fontSize: 12.5,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {A('resubmitCancel', '取消编辑')}
            </button>
          </div>
        )}

        {/* 暂存恢复提示条：与 web 端同文案 / 同位置（申请类型板块顶部） */}
        {draftRestored && (
          <div
            data-testid="apply-draft-notice"
            style={{
              margin: '12px 16px 0',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
              borderRadius: 10,
              border: '1px solid rgba(20,103,107,.35)',
              background: 'rgba(20,103,107,.06)',
              padding: '8px 12px',
              fontSize: 12.5,
              color: '#14676b',
            }}
          >
            <span data-testid="apply-draft-notice-text">
              {A('draftRestored', '已恢复上次暂存的内容')}（{formatDraftTime(draftRestored.savedAt)}），{A('draftNotSubmitted', '申请仍未提交')}
            </span>
            <button
              type="button"
              onClick={() => {
                clearApplyDraft(draftScope);
                setDraftRestored(null);
              }}
              style={{
                border: '1px solid rgba(20,103,107,.35)',
                background: 'transparent',
                color: '#14676b',
                borderRadius: 6,
                padding: '4px 10px',
                fontSize: 12.5,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {A('draftDiscard', '清除暂存')}
            </button>
          </div>
        )}

        {isAgentNewApply ? (
          /* ── 代理商新建：代理商只能加入管理总台团队，收敛为唯一单选项 + 专属操作提示 ── */
          <div style={{ padding: '14px 16px', display: 'grid', gap: 16, gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
            <div style={{ minWidth: 0 }}>
              {fieldLabel(A('mode.label', '申请类型'))}
              {radioCard(
                true,
                A('mode.joinConsole', '加入管理总台团队'),
                A('mode.joinConsoleDesc', '加入平台管理总台员工团队，由平台管理员审核'),
                () => {},
                'apply-radio-JOIN_CONSOLE',
                true,
              )}
            </div>
            <div
              data-testid="apply-operation-tip"
              style={{
                minWidth: 0,
                borderRadius: 10,
                border: `1px solid ${T.border}`,
                background: T.bg,
                padding: '10px 12px',
              }}
            >
              <div style={{ marginBottom: 4, fontSize: 13, fontWeight: 600, color: TIP_TITLE }}>
                {A('operationTipTitle', '操作提示')}
              </div>
              <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 4, fontSize: 12, lineHeight: 1.45, color: TIP_TEXT }}>
                <li>
                  {A(
                    'agentConsoleTip',
                    '你将加入管理总台的员工团队或组织，管理员审批通过后，获得团队员工身份。',
                  )}
                </li>
              </ul>
            </div>
          </div>
        ) : (
          /* 三栏：申请类型 / 申请层次 / 操作提示 —— 与 web 端 md:grid-cols-3 同构 */
          <div style={{ padding: '14px 16px', display: 'grid', gap: 16, gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
            <div style={{ minWidth: 0 }}>
              {fieldLabel(A('mode.label', '申请类型'))}
              {radioCard(isJoin, A('mode.join', '加入'), A('mode.joinDesc', '加入已有的服务商 / 代理商团队，身份仍为普通用户'), () => setMode('JOIN'), 'apply-radio-JOIN', !!editingId)}
              {radioCard(!isJoin, A('mode.settle', '入驻'), A('mode.settleDesc', '资格升级成为服务商 / 代理商主体，由总台审批'), () => {
                // 管理总台层次仅属于「加入」隧道；切到入驻时回落服务商，避免非法组合（与 web 同款）
                if (layer === 'CONSOLE') setLayer('PROVIDER');
                setMode('SETTLE');
              }, 'apply-radio-SETTLE', !!editingId)}
            </div>
            <div style={{ minWidth: 0 }}>
              {fieldLabel(A('layer.label', '申请层次'))}
              {radioCard(layer === 'PROVIDER', A('layer.provider', '服务商'), A('layer.providerDesc', '提供婚礼服务，管理作品与模板'), () => setLayer('PROVIDER'), 'apply-radio-PROVIDER')}
              {radioCard(layer === 'AGENT', A('layer.agent', '代理商'), A('layer.agentDesc', '管辖指定辖区（省 / 市 / 区县）'), () => setLayer('AGENT'), 'apply-radio-AGENT')}
              {/* 管理总台：与 web `apply-radio-CONSOLE` 同枚举 / 同文案 / 同位置，仅「加入」隧道可选 */}
              {isJoin &&
                radioCard(
                  layer === 'CONSOLE',
                  A('layer.console', '管理总台'),
                  A('layer.consoleDesc', '加入平台管理总台员工团队，由平台管理员审核'),
                  () => {
                    setLayer('CONSOLE');
                    // 全域管理员不依赖辖区 / 归属团队：清掉可能残留的选择
                    setProvinceId('');
                    setCityId('');
                    setDistrictId('');
                    setTargetId('');
                  },
                  'apply-radio-CONSOLE',
                )}
            </div>
            {/* 操作提示：与 web 端同款蓝色说明卡，位于「申请层次」右侧 */}
            <div
              data-testid="apply-operation-tip"
              style={{
                minWidth: 0,
                borderRadius: 10,
                border: `1px solid ${T.border}`,
                background: T.bg,
                padding: '10px 12px',
              }}
            >
              <div style={{ marginBottom: 4, fontSize: 13, fontWeight: 600, color: TIP_TITLE }}>
                {A('operationTipTitle', '操作提示')}
              </div>
              <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 4, fontSize: 12, lineHeight: 1.45, color: TIP_TEXT }}>
                <li>{A('operationTip1', '想加入已有的服务商 / 代理商 / 管理总台团队，请选择「加入」，通过后获得团队员工身份。')}</li>
                <li>{A('operationTip2', '想成为独立的服务商 / 代理商主体，请选择「入驻」，由辖区代理商一审、管理总台终审。')}</li>
                <li>{A('operationTip3', '申请层次决定资质要求：服务商需选择服务类型，代理商需将辖区选到区县。')}</li>
              </ul>
            </div>
          </div>
        )}

        {/* 管理总台为全球唯一全域管理员，不依赖辖区：整段「所属区域」隐藏（与 web 同款） */}
        {!isAgentNewApply && !isConsoleJoin && (
          <div style={{ padding: '0 16px 14px' }}>
            {/* 与 web 同口径：加入隧道「所属区域（选填）」，入驻隧道「所属区域 *」 */}
            {fieldLabel(A('region.label', '所属区域'), { required: !isJoin, optional: isJoin })}
          <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))' }}>
            <Select
              value={provinceId || undefined}
              placeholder={A('region.province', '请选择省份')}
              allowClear
              options={provinces.map((p) => ({ value: p.id, label: p.name }))}
              onChange={(v) => {
                setProvinceId(v ?? '');
                setCityId('');
                setDistrictId('');
              }}
            />
            <Select
              value={cityId || undefined}
              placeholder={A('region.city', '请选择城市')}
              disabled={!provinceId}
              allowClear
              options={cities.map((c) => ({ value: c.id, label: c.name }))}
              onChange={(v) => {
                setCityId(v ?? '');
                setDistrictId('');
              }}
            />
            <Select
              value={districtId || undefined}
              placeholder={A('region.district', '请选择区县')}
              disabled={!cityId}
              allowClear
              options={districts.map((d) => ({ value: d.id, label: d.name }))}
              onChange={(v) => setDistrictId(v ?? '')}
            />
          </div>
          </div>
        )}

        {/* 归属团队：仅「加入」隧道可见（「入驻」为资格升级，无需选择目标团队） */}
        {isJoin && !isAgentNewApply && !isConsoleJoin && (
          <div style={{ padding: '0 16px 14px' }}>
            {fieldLabel(A('target.label', '归属团队'), { required: true })}
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
              <Input
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder={A('target.search', '搜索团队名称 / 手机号…')}
                style={{ maxWidth: 320 }}
                allowClear
              />
              <span style={{ fontSize: 12, color: T.ink3 }}>
                {A('target.count', '匹配团队')}：{targets?.length ?? 0}
              </span>
            </div>
            <Select
              value={targetId || undefined}
              placeholder={A('target.placeholder', '请选择要加入的团队')}
              style={{ width: '100%' }}
              options={targetOptions.map((o) => ({
                value: o.id,
                label: `${o.name}${o.regionLabel ? ` · ${o.regionLabel}` : ''}`,
              }))}
              onChange={(v) => setTargetId(v ?? '')}
            />
          </div>
        )}

        {/* 服务类型：仅「入驻服务商」需要；与 web 同款胶囊多选（替代 antd 方框图控件） */}
        {!isJoin && layer === 'PROVIDER' && (
          <div style={{ padding: '0 16px 14px' }}>
            {fieldLabel(A('scope.label', '服务类型'), { required: true })}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {SERVICE_SCOPES.map((s) => {
                const on = scopes.includes(s.value);
                return (
                  <button
                    key={s.value}
                    type="button"
                    aria-pressed={on}
                    data-testid={`apply-scope-${s.value}`}
                    onClick={() => setScopes(on ? scopes.filter((x) => x !== s.value) : [...scopes, s.value])}
                    style={{
                      borderRadius: 999,
                      border: `1px solid ${on ? T.accent : T.border}`,
                      background: on ? T.accentSoft : 'transparent',
                      color: on ? T.accent : T.ink2,
                      fontSize: 12.5,
                      fontWeight: on ? 600 : 400,
                      padding: '4px 12px',
                      cursor: 'pointer',
                    }}
                  >
                    {t(`common:userCenter.svc.${s.key}`, s.zh)}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </Panel>

      {/* ── 主体资质材料（入驻 + 加入×服务商/代理商 共用）：字段 = 账户详情「身份认证资料」User 表字段 ── */}
      {showMaterialPanel && (
        <Panel title={A('material.title', '主体资质材料')} testId="apply-material-panel">
          <div style={{ padding: '14px 16px', background: '#faf7f1' }} data-testid="panel-identity-material">
            <div style={{ fontSize: 12, color: T.ink3, lineHeight: 1.6, marginBottom: 4 }}>
              {A('material.hint', '材料随申请一并提交，代理商据此做资质一审；请填写与证件一致的信息。')}
            </div>
            <div style={{ fontSize: 12, color: '#14676b', lineHeight: 1.6, marginBottom: 12 }}>
              {A(
                'material.autofillHint',
                '已根据账户资料自动回填已有信息，请核对；资料中缺失的字段请手动填写（带 * 为必填）。',
              )}
            </div>

            {/* 行内标签布局：5 / 2 / 5 三列；住址与长期有效各跨右两列 */}
            <div style={{ display: 'grid', gridTemplateColumns: '5fr 2fr 5fr', gap: 10 }}>
              {inlineMaterial(
                A('material.applicantNameLabel', '申请人姓名'),
                true,
                <Input
                  value={identity.realName}
                  onChange={(e) => setId('realName', e.target.value)}
                  placeholder={A('material.applicantNamePh', '请填写真实姓名')}
                  data-testid="material-realName"
                />,
                76,
              )}
              {inlineMaterial(
                A('material.genderLabel', '性别'),
                true,
                <Select
                  style={{ width: '100%' }}
                  value={identity.gender || undefined}
                  onChange={(v) => setId('gender', v ?? '')}
                  placeholder={A('material.selectPh', '请选择')}
                  options={GENDER_OPTIONS.map((g) => ({ value: g.value, label: g.label }))}
                  data-testid="material-gender"
                />,
                30,
              )}
              {inlineMaterial(
                A('material.nationLabel', '民族'),
                true,
                <Select
                  style={{ width: '100%' }}
                  value={identity.nation || undefined}
                  onChange={(v) => setId('nation', v ?? '')}
                  placeholder={A('material.selectPh', '请选择')}
                  showSearch
                  options={NATIONS_56.map((n) => ({ value: n, label: n }))}
                  data-testid="material-nation"
                />,
                30,
              )}
              {inlineMaterial(
                A('material.certNoLabel', '证件号码'),
                true,
                <Input
                  value={identity.idCard}
                  onChange={(e) => setId('idCard', e.target.value)}
                  placeholder={A('material.certNoPh', '身份证号 / 统一社会信用代码')}
                  data-testid="material-idCard"
                />,
                76,
              )}
              <div style={{ gridColumn: 'span 2' }}>
                {inlineMaterial(
                  A('material.addressLabel', '住址'),
                  true,
                  <Input
                    value={identity.idCardAddress}
                    onChange={(e) => setId('idCardAddress', e.target.value)}
                    placeholder={A('material.addressPh', '请填写家庭住址')}
                    data-testid="material-idCardAddress"
                  />,
                  40,
                )}
              </div>
              {inlineMaterial(
                A('material.certExpireLabel', '证件有效期'),
                !identity.idCardLongTerm,
                <Input
                  type="date"
                  value={identity.idCardExpire}
                  disabled={identity.idCardLongTerm}
                  onChange={(e) => setId('idCardExpire', e.target.value)}
                  data-testid="material-idCardExpire"
                />,
                86,
              )}
              <div style={{ gridColumn: 'span 2', display: 'flex', alignItems: 'center' }}>
                <Checkbox
                  checked={identity.idCardLongTerm}
                  onChange={(e) => setId('idCardLongTerm', e.target.checked)}
                  data-testid="material-idCardLongTerm"
                >
                  {A('material.certLongTerm', '证件长期有效')}
                </Checkbox>
              </div>
            </div>

            {/* 身份证正反面：共享 16:10 证件框（两列内居中），与账户详情同口径 */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 12 }}>
              <div style={{ width: '100%', maxWidth: 248, margin: '0 auto' }}>
                {certImageBox(
                  A('material.idCardFront', '身份证 · 人像面'),
                  'admin-apply-cert-front',
                  identity.idCardFront,
                  'front',
                  'idCardFront',
                )}
              </div>
              <div style={{ width: '100%', maxWidth: 248, margin: '0 auto' }}>
                {certImageBox(
                  A('material.idCardBack', '身份证 · 国徽面'),
                  'admin-apply-cert-back',
                  identity.idCardBack,
                  'back',
                  'idCardBack',
                )}
              </div>
            </div>

            {/* 其他资质附件：申请单业务附件，非身份资料副本 */}
            <div style={{ marginTop: 12 }}>
              <div style={{ fontSize: 12, color: T.ink3, marginBottom: 4 }}>
                {A('material.attachmentsLabel', '其他资质附件')}
                <span style={{ color: T.accent, marginLeft: 2 }}>*</span>
              </div>
              <label
                htmlFor="admin-apply-attachments"
                style={{
                  display: 'block',
                  borderRadius: 10,
                  border: '1px dashed rgba(74,60,42,0.28)',
                  background: '#f4f1ec',
                  padding: '18px 12px',
                  textAlign: 'center',
                  cursor: 'pointer',
                }}
              >
                <input
                  id="admin-apply-attachments"
                  type="file"
                  multiple
                  accept="image/*,.pdf"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    uploadAttachments(e.target.files);
                    e.target.value = '';
                  }}
                />
                <div style={{ fontSize: 13, color: T.ink1 }}>
                  {A('material.uploadPick', '点击或拖拽身份证 / 证件照片到此处上传')}
                </div>
                <div style={{ fontSize: 11.5, color: T.ink3, marginTop: 4 }}>
                  {A('material.uploadTip', '支持 JPG / PNG / PDF · 单个文件 ≤ 10MB · 最多 6 个')}
                </div>
              </label>
              {attachments.length > 0 && (
                <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {attachments.map((u) => (
                    <span
                      key={u}
                      style={{ fontSize: 11.5, color: T.ink3, border: `1px solid ${T.border}`, borderRadius: 6, padding: '2px 8px' }}
                    >
                      {decodeURIComponent(u.split('/').pop() ?? u)}
                      <button
                        type="button"
                        onClick={() => setAttachments((p) => p.filter((x) => x !== u))}
                        style={{ border: 'none', background: 'transparent', color: '#8f1d24', cursor: 'pointer', marginLeft: 6 }}
                      >
                        ✕
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div style={{ fontSize: 11.5, color: T.ink3, marginTop: 4 }}>
                {A('material.attachmentsPh', '每行一个附件链接（营业执照 / 身份证正反面等）')}
              </div>
            </div>
          </div>
        </Panel>
      )}

      <Panel title={A('reasonTitle', '申请说明')}>
        <div style={{ padding: '14px 16px' }}>
          <LongTextArea
            value={reason}
            maxLength={MAX_REASON}
            rows={5}
            onChange={(e) => setReason(e.target.value)}
            placeholder={A('reasonPlaceholder', '请填写你的特长或申请理由，便于团队负责人了解…')}
            aiScene="apply_reason"
            data-testid="apply-reason-input"
          />
          <div style={{ marginTop: 6, fontSize: 12, color: T.ink3 }}>
            {A('reasonHint', '岗位由团队负责人在接收时确定，细粒度权限随后配置')}
          </div>
          {/* 「暂存」回执：与 web 端同文案，明确「申请仍未提交」 */}
          {draftToast && (
            <div data-testid="apply-draft-toast" style={{ marginTop: 6, fontSize: 12.5, color: '#0f5a4e' }}>
              {draftToast}
            </div>
          )}
          <div style={{ marginTop: 12, display: 'flex', justifyContent: 'flex-end', gap: 12, alignItems: 'center' }}>
            {readonly && (
              <span style={{ fontSize: 12, color: T.ink3 }}>
                {A('readonlyFormHint', '当前为只读观测模式，如需提交请在顶栏「权限模式」切换为超级管理员')}
              </span>
            )}
            {/* 暂存：与 web 端同位置（取消返回左侧）/ 同文案 / 同数据链路 */}
            <Button
              data-testid="apply-draft-btn"
              disabled={submitting || readonly}
              onClick={saveDraft}
            >
              {A('saveDraft', '暂存')}
            </Button>
            <Button disabled={submitting} onClick={editingId ? cancelEdit : cancelBack}>
              {A('cancelBack', '取消返回')}
            </Button>
            <Button
              type="primary"
              loading={submitting}
              disabled={readonly || editLoading || !!loadError}
              data-testid="apply-submit-btn"
              onClick={submit}
            >
              {editingId
                ? editOriginStatus === 'WITHDRAWN'
                  ? A('resubmit', '重新提交')
                  : A('submitEdit', '提交修改')
                : A('submit', '提交申请')}
            </Button>
          </div>
        </div>
      </Panel>
    </>
  );
};

export default UserApplyForm;
