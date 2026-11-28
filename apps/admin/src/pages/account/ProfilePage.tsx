import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Avatar, AutoComplete, Button, Checkbox, DatePicker, Input, Modal, Select, Spin, Tooltip, message } from 'antd';
import { LongTextArea } from '../../components/ui/LongTextArea';
import dayjs from 'dayjs';
import {
  EditOutlined,
  SaveOutlined,
  CloseOutlined,
  IdcardOutlined,
  LockOutlined,
  WechatOutlined,
  QqOutlined,
  AlipayOutlined,
} from '@ant-design/icons';
import { T, S } from '../../config/theme';
import '../../styles/profile.css';
import { API_URL, authHeaders, getStoredUser, USER_KEY, formatCents } from '../../utility';
import { roleText, serviceRolesText, cleanCode } from '../../config/labels';
import { SUPPORTED_LANGS } from '../../i18n';
import { t } from '../../i18n/t';
import { StatusTag } from '../../components/common/StatusTag';
import { PageHead } from '../../components/ui/PageHead';
import { useLayer } from '../../providers/layerContext';
import { AvatarCropperModal } from '../../components/ui/AvatarCropperModal';
import { RegionCascader } from '../../components/RegionCascader';
// 2026-11-12：证件影像框与「业务申请表单 · 主体资质材料」共用同一共享组件（16:10 + hover 三按钮）。
// 2026-11-14：「身份认证资料」抽取为共享标准模块，四视角共用同一套字段顺序 / 联动 / 回填 / 校验 / 提示。
import {
  CertPhotoBox,
  IdentityMaterialPanel,
  useIdentityCertLinkage,
  type IdentityCertFieldSpec,
  type IdentityMaterialValues,
} from '@h5design/qualification-ui';
import {
  isValidIdCard as isValidIdCardCore,
  normalizeIdCardInput,
  IDENTITY_CERT_TEXT,
  type IdentityCertState,
  type IdentityCertFieldKey,
} from '@h5design/qualification';

/** 账户详情页（运营端）：四层角色通用，按角色渲染 4 个全宽 panel。仅 operator 自身可编辑。 */

export interface AccountProfile {
  id: string;
  phone?: string | null;
  wxOpenid?: string | null;
  nickname?: string | null;
  avatar?: string | null;
  realName?: string | null;
  bio?: string | null;
  email?: string | null;
  idCard?: string | null;
  /** 身份证人像面影像 URL（/uploads/xxx） */
  idCardFront?: string | null;
  /** 身份证国徽面影像 URL */
  idCardBack?: string | null;
  realNameStatus?: 'UNVERIFIED' | 'PENDING' | 'APPROVED' | 'REJECTED';
  realNameVerifiedAt?: string | null;
  vipLevel?: number;
  /** 会员态：0=预备会员(PRE_ACTIVE) / 1=正式会员(ACTIVE)，基础数据「认证状态」依据它渲染 */
  memberState?: number;
  memberStateUpdatedAt?: string | null;
  locale?: string;
  /** 身份认证资料：性别（M/F/U）、民族、出生日期(YYYY-MM-DD)、证件住址、联系/通讯地址 */
  gender?: string | null;
  nation?: string | null;
  idCardBirthDate?: string | null;
  idCardAddress?: string | null;
  /** 证件有效期（YYYY-MM-DD）与「长期有效」：与「主体资质材料」共用同一份 User 表资料，不另建表 */
  idCardExpire?: string | null;
  idCardLongTerm?: boolean;
  contactAddress?: string | null;
  registrationRole?: string | null;
  identityMaterialVerified?: boolean;
  identityMaterialCheckStatus?: string | null;
  identityMaterialCheckMessage?: string | null;
  role?: 'USER' | 'SERVICE_PROVIDER' | 'AGENT' | 'ADMIN';
  serviceRoles?: string[];
  pendingServiceRoles?: string[];
  providerStatus?: 'PENDING' | 'APPROVED';
  regionId?: string | null;
  agentId?: string | null;
  regionPath?: string | null;
  /** 完整区域名称路径（省 / 市 / 区），服务端按 regionPath 派生（2026-11-26） */
  regionNamePath?: string | null;
  /** 所属主管部门（按 region 自动匹配：辖区用户→服务商；城市服务商→代理商） */
  superiorOrg?: {
    name: string;
    phone: string | null;
    role: 'SERVICE_PROVIDER' | 'AGENT' | null;
    regionNamePath: string | null;
  } | null;
  status?: 'ACTIVE' | 'DISABLED';
  providerWallet?: { balance: number; frozen: number; totalIncome: number; withdrawn: number } | null;
  region?: { id: string; code: string; name: string; regionPath: string } | null;
  agent?: { id: string; nickname?: string | null; phone?: string | null } | null;
  _count?: { projects: number; templates: number; orders: number; withdrawals: number };
  createdAt?: string;
  lastLoginAt?: string | null;
  points?: number;
  totalSpent?: number;
  userBalance?: number;
  followingProviderCount?: number;
  // 角色衍生字段
  monthlyTurnover?: number;
  commission?: number;
  userCount?: number;
  providerCount?: number;
  monthlyOrders?: number;
  pendingProviderReviews?: number;
  onSaleServices?: number;
  monthlyIncome?: number;
  adminRole?: string;
  permissionLevel?: number;
  permissionTags?: string[];
  vipTier?: string;
  activeOrders?: number;
}

/** 页内简写（组件内部大量使用，避免全量改名） */
type Profile = AccountProfile;

/** 实名认证状态 → i18n 文案 + StatusTag 色调（文案调用时解析，随语言切换） */
const REALNAME_TONE: Record<string, 'ok' | 'warn' | 'bad' | 'mut'> = {
  UNVERIFIED: 'mut',
  PENDING: 'warn',
  APPROVED: 'ok',
  REJECTED: 'bad',
};
const realnameStatus = (
  s?: string | null,
): { text: string; tone: 'ok' | 'warn' | 'bad' | 'mut' } => {
  const key = s ?? 'UNVERIFIED';
  return { text: t(`status.realname.${key}`), tone: REALNAME_TONE[key] ?? 'mut' };
};

const EDITABLE = [
  'nickname',
  'realName',
  'email',
  'bio',
  'locale',
  'idCard',
  'idCardFront',
  'idCardBack',
  'avatar',
  'gender',
  'nation',
  'idCardBirthDate',
  'idCardAddress',
  // 2026-11-12：证件有效期与表单「主体资质材料」同源；「长期有效」是 boolean，
  // 不进 form（string 映射），由独立 longTerm state 承载并按变化提交。
  'idCardExpire',
  // 🔴 用户等级不进通用表单：系统按等级规则自动计算，仅超级管理员可在账号板块（Hero）单独修改
  //    （走 saveVipLevel → ADMIN 端点 + 审计理由），避免通用保存回写覆盖刚调整的等级。
  'regionId',
] as const;
type EditableKey = (typeof EDITABLE)[number];

/** 板块级编辑的板块标识：账号板块之外，五个可编辑板块各自独立进入/退出编辑态 */
type EditSection = 'basis' | 'identity' | 'scope' | 'role' | 'security';
/** 每个板块右上角独立的编辑操作回调集合 */
type SectionEditProps = {
  section: EditSection;
  editing: boolean;
  save: () => void;
  cancel: () => void;
};

/* ───────── 字段校验（与服务端 AuthService 同口径，前端只做即时提示，服务端仍二次校验） ───────── */

/** 手机号：大陆 11 位、1 开头、第二位 3-9 */
export const isPhone = (v?: string | null) => !!v && /^1[3-9]\d{9}$/.test(v.trim());

/** 邮箱：宽松通用格式 */
export const isEmail = (v?: string | null) => !!v && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());

/**
 * 大陆二代身份证号：18 位 + GB 11643-1999 mod 11-2 校验位验真。
 * 与服务端 `AuthService.isValidIdCard` 同一算法；实现已收敛到共享规则内核，
 * 避免 web / 运营端各写一份造成口径漂移。
 */
export const isValidIdCard = isValidIdCardCore;

/** 上传图片到素材库：返回 URL，失败抛错 */
async function uploadImageFile(file: File): Promise<string> {
  const fd = new FormData();
  fd.append('file', file);
  const res = await fetch(API_URL + '/assets/upload', { method: 'POST', headers: authHeaders(), body: fd });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.url) throw new Error(data?.message || '上传失败');
  return data.url as string;
}

const absUrl = (u?: string | null) =>
  !u ? '' : u.startsWith('http') ? u : API_URL.replace(/\/api$/, '') + u;

const maskPhone = (phone?: string | null) => {
  if (!phone || phone.length < 7) return phone || '—';
  return `${phone.slice(0, 3)}****${phone.slice(-4)}`;
};

const formatDate = (d?: string | null) => {
  if (!d) return '—';
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('zh-CN');
};

const formatDateTime = (d?: string | null) => {
  if (!d) return '—';
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('zh-CN', { hour12: false });
};

// 金额（分）→ ¥ 字符串：统一收敛到 @h5design/core 的 formatCents（修复此前丢失两位小数：¥123 应显示 ¥123.00）
const yuan = formatCents;

const num = (n?: number | null) => (n == null ? '—' : n.toLocaleString('zh-CN'));

/* ───────── 与 web 端「账户详情」对齐所需的常量与映射 ───────── */

/** 我国 56 个民族（与 web 端 NATIONS_56 同源） */
export const NATIONS_56: string[] = [
  '汉族', '蒙古族', '回族', '藏族', '维吾尔族', '苗族', '彝族', '壮族', '布依族', '朝鲜族',
  '满族', '侗族', '瑶族', '白族', '土家族', '哈尼族', '哈萨克族', '傣族', '黎族', '傈僳族',
  '佤族', '畲族', '高山族', '拉祜族', '水族', '东乡族', '纳西族', '景颇族', '柯尔克孜族', '土族',
  '达斡尔族', '仫佬族', '羌族', '布朗族', '撒拉族', '毛南族', '仡佬族', '锡伯族', '阿昌族', '普米族',
  '塔吉克族', '怒族', '乌孜别克族', '俄罗斯族', '鄂温克族', '德昂族', '保安族', '裕固族', '京族', '塔塔尔族',
  '独龙族', '鄂伦春族', '赫哲族', '门巴族', '珞巴族', '基诺族',
];

const GENDER_OPTS = [
  { value: 'M', label: '男' },
  { value: 'F', label: '女' },
  { value: 'U', label: '未知' },
];

/** 会员等级名（索引 = vipLevel）：普通用户=0 / 银卡会员=1 / 金卡会员=2 / 黑金会员=3 */
const VIP_TIERS = ['普通用户', '银卡会员', '金卡会员', '黑金会员'];
const vipTierName = (v?: number | null) => VIP_TIERS[Math.max(0, Math.min(3, v ?? 0))] || '普通用户';
/** 星标数量严格等于会员等级（0—3 ★），与 web 端一致 */
const starStr = (v?: number | null) => '★'.repeat(Math.max(0, Math.min(3, v ?? 0)));

/** 会员态：memberState=0 预备会员 / 1 正式会员（与 web 端 isPreActive 同口径） */
const isPreActive = (p?: { memberState?: number | null }) => (p?.memberState ?? 1) === 0;
const memberStateText = (p?: { memberState?: number | null }) =>
  isPreActive(p) ? '预备会员' : '正式会员';
const genderLabel = (g?: string | null) =>
  ({ M: '男', F: '女', U: '未知' } as Record<string, string>)[g ?? ''] ?? '—';

const tagColor = (type?: 'ok' | 'warn' | 'bad' | 'mut' | 'ac') => {
  switch (type) {
    case 'ok':
      return { color: T.up, bg: T.upBg };
    case 'warn':
      return { color: T.warn, bg: T.warnBg };
    case 'bad':
      return { color: T.down, bg: T.downBg };
    case 'ac':
      return { color: T.accent, bg: T.accentSoft };
    case 'mut':
    default:
      return { color: T.ink3, bg: T.mutBg };
  }
};

/** 把 theme 令牌注入 CSS 变量，供 profile.css 引用（保持配色唯一来源，禁止在 CSS 里硬编码色值） */
export const profileCssVars = {
  '--line': T.border,
  '--accent': T.accent,
  '--accent-soft': T.accentSoft,
  '--ink1': T.ink1,
  '--ink3': T.ink3,
} as React.CSSProperties;

/**
 * 只读版账户详情分区（不含 Hero / 编辑按钮）。
 * 供 ProfileDrawer 在监督视角复用，保证「账户详情」页与「用户资料」抽屉同一套布局。
 */
export const AccountDetailSections = ({ profile }: { profile: AccountProfile }) => (
  <div className="profile-sections" style={profileCssVars}>
    <RoleSections profile={profile} editingSection={null} form={{}} setForm={() => {}} readOnly />
  </div>
);

export const ProfilePage = () => {
  const [params, setParams] = useSearchParams();
  const { view, objectScope, isOwnView, role } = useLayer();
  /**
   * 超级管理员：role=ADMIN ⇒ 数据作用域 ALL（后端 buildDataScope 对 ADMIN 返回空 where），
   * 因此四个视角下都能检索到该视角的全部对象，并具备「代管编辑」权。
   * 真实 SERVICE_PROVIDER / AGENT / USER 登录时 role≠ADMIN，走 isOwnView 分支只能编辑自己。
   */
  const isSuperAdmin = role === 'ADMIN';
  /** 可编辑 = 自身工作台（含真实角色登录）或超级管理员在任一视角代管编辑 */
  const canEdit = isOwnView || isSuperAdmin;
  /** 脱敏项（手机号 / 身份证号）在查看态的「显示完整」开关：仅超级管理员可开 */
  const [revealPii, setRevealPii] = useState(false);
  /** 代管编辑的审计理由（保存前弹窗填写，服务端必填留痕） */
  const [reasonOpen, setReasonOpen] = useState(false);
  const [reasonText, setReasonText] = useState('超级管理员代管修改');
  // boolean（idCardLongTerm）也要能进 payload：服务端 DTO 是 @IsBoolean()，不能转成字符串提交。
  const [pendingPayload, setPendingPayload] = useState<Record<string, string | number | boolean> | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  // 视察模式：非总台视角 + 已选定被视察对象 → 只读展示该对象档案，禁止代编辑
  const [inspecting, setInspecting] = useState(false);
  /** 板块级编辑：一次只有一个板块进入编辑态，各板块编辑互不干涉（参考图：每板块右上角独立「编辑」按钮） */
  const [editingSection, setEditingSection] = useState<EditSection | null>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<Partial<Record<EditableKey, string | null>>>({});
  /** 「长期有效」为 boolean，独立于 form（string 映射），避免类型失真 */
  const [longTerm, setLongTerm] = useState(false);
  // 头像裁切：选择文件 → 预览 → 裁切弹窗 → 确认裁剪后**立即上传并落库**（与 web 端同链路）
  const [cropperOpen, setCropperOpen] = useState(false);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  const load = async () => {
    setLoading(true);
    setEditingSection(null);
    setForm({});
    // 自身视角（ADMIN 总台自查 + 真实 SERVICE_PROVIDER/AGENT/USER 自有工作台）：
    // 展示当前登录账号自身，可编辑。注意：isOwnView 才是正确判据，不能只看 view==='console'，
    // 否则真实角色登录运营端会被误判为「视察」去拉 /admin/users/:id（objectScope 为空=崩溃）。
    // 仅仅 ADMIN 在 agent/provider/user 视察他人（非自身视角）才走只读分支。
    if (isOwnView) {
      setInspecting(false);
      const res = await fetch(API_URL + '/auth/me', { headers: authHeaders() });
      const data = await res.json();
      setProfile(data);
    } else {
      setInspecting(true);
      const res = await fetch(`${API_URL}/admin/users/${encodeURIComponent(objectScope!.id)}`, {
        headers: authHeaders(),
      });
      const data = await res.json();
      setProfile(res.ok ? data : null);
    }
    setLoading(false);
    if (params.get('mode') === 'edit' && !isOwnView) setEditingSection('basis');
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, objectScope?.id]);

  // 若以 ?mode=edit 进入（外部直达同路由），组件已挂载、mount 效应不会重跑，
  // 故这里监听 query 变化，进入页面即进入编辑态（仅自身账号允许）。
  useEffect(() => {
    if (profile && params.get('mode') === 'edit' && !editingSection && !inspecting) {
      startEdit('basis');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, profile]);

  /** 仅进入指定板块的编辑态：初始化整份表单，但只有该板块字段可见可改，其它板块保持查看态 */
  const startEdit = (section: EditSection = 'basis') => {
    if (!profile || !canEdit) return;
    setForm({
      nickname: profile.nickname ?? '',
      realName: profile.realName ?? '',
      email: profile.email ?? '',
      bio: profile.bio ?? '',
      locale: profile.locale ?? 'zh-CN',
      idCard: profile.idCard ?? '',
      idCardFront: profile.idCardFront ?? '',
      idCardBack: profile.idCardBack ?? '',
      avatar: profile.avatar ?? '',
      gender: profile.gender ?? '',
      nation: profile.nation ?? '',
      idCardBirthDate: profile.idCardBirthDate ?? '',
      idCardAddress: profile.idCardAddress ?? '',
      idCardExpire: profile.idCardExpire ?? '',
      regionId: profile.regionId ?? '',
    });
    setLongTerm(!!profile.idCardLongTerm);
    setEditingSection(section);
  };

  /** 子区块（手机号 / 密码 / 证件影像）单独保存后回填最新档案，避免整页刷新丢失编辑态 */
  const onUpdated = (updated: Profile) => {
    setProfile(updated);
    // 代管场景（超级管理员编辑他人）不回写 localStorage：被视察对象的档案不是登录者身份快照
    if (!isOwnView) return;
    const SAFE = ['id', 'role', 'nickname', 'avatar', 'locale', 'regionPath', 'regionId', 'agentId'];
    const src = updated as unknown as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    SAFE.forEach((k) => {
      if (k in src) patch[k] = src[k];
    });
    localStorage.setItem(USER_KEY, JSON.stringify({ ...getStoredUser(), ...patch }));
  };

  const cancel = () => {
    setForm({});
    setEditingSection(null);
    setParams({});
  };

  /** 头像：弹出系统文件选择，选中后读为预览图并打开裁切弹窗 */
  const openAvatarPicker = () => avatarInputRef.current?.click();
  const onAvatarInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setAvatarPreview(reader.result as string);
      setCropperOpen(true);
    };
    reader.readAsDataURL(file);
  };
  /**
   * 裁切确认：上传裁剪后的 Blob（包装为 File 保留文件名）→ **立即持久化并回填**。
   *
   * 🔴 历史缺陷：这里原先只 `setForm({avatar})` 并提示「保存后生效」。
   *   而 Hero 头像读的是 `profile.avatar`，且查看态根本不走保存 → 用户完成选图 + 裁剪 + 确认后，
   *   头像仍然保持原样（四个视角都复现）。现改为与 web 端一致：确认裁剪即上传 + 落库 + 刷新档案。
   *   - 自身视角：PATCH /auth/me（同步 localStorage 会话里的 avatar）；
   *   - 超管代管：PATCH /admin/users/:id/profile，reason 自动填写并留审计；
   *   - 同时把结果写回 form，避免用户随后点「保存」把头像又改回旧值。
   */
  const onAvatarCropped = async (blob: Blob) => {
    if (!profile) return;
    setAvatarBusy(true);
    try {
      const file = new File([blob], 'avatar.png', { type: 'image/png' });
      const fd = new FormData();
      fd.append('file', file);
      const up = await fetch(API_URL + '/assets/upload', { method: 'POST', headers: authHeaders(), body: fd });
      const asset = await up.json().catch(() => null);
      if (!up.ok || !asset?.url) {
        message.error((asset as any)?.message || '头像上传失败，请重试');
        return;
      }
      const own = isOwnView;
      const res = await fetch(
        own ? API_URL + '/auth/me' : `${API_URL}/admin/users/${encodeURIComponent(profile.id)}/profile`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: JSON.stringify(own ? { avatar: asset.url } : { avatar: asset.url, reason: '超级管理员代管更新头像' }),
        },
      );
      const updated = await res.json().catch(() => null);
      if (!res.ok || !updated) {
        message.error((updated as any)?.message || '头像保存失败，请重试');
        return;
      }
      // 回填档案（含 Hero 头像）+ 同步表单，编辑态不会因随后保存而回退
      onUpdated(updated as Profile);
      setForm((f) => ({ ...f, avatar: asset.url }));
      message.success(own ? '头像已更新' : '头像已更新（审计已留痕）');
    } catch {
      message.error('头像上传失败，请重试');
    } finally {
      setAvatarBusy(false);
      setCropperOpen(false);
      setAvatarPreview(null);
    }
  };

  const save = async () => {
    if (!profile || !canEdit) return;
    const payload: Record<string, string | number | boolean> = {};
    EDITABLE.forEach((k) => {
      const v = form[k];
      if (v === undefined) return;
      const prev = (profile as any)[k];
      if ((v ?? '') === (prev ?? '')) return;
      payload[k] = v as string;
    });
    // 「长期有效」是 boolean：仅在相对原值变化时提交，避免每次保存都触发
    // 服务端「证件材料变更 → 撤销 identityMaterialVerified」的无谓复核。
    if (longTerm !== !!profile.idCardLongTerm) payload.idCardLongTerm = longTerm;
    if (Object.keys(payload).length === 0) {
      cancel();
      return;
    }
    // 保存前校验（手机号 / 邮箱 / 身份证号）：与服务端同口径，命中即中止并提示，避免 400 后才发现填错
    const idCardInput = typeof payload.idCard === 'string' ? payload.idCard : undefined;
    const emailInput = typeof payload.email === 'string' ? payload.email : undefined;
    if (idCardInput !== undefined && idCardInput !== '' && !isValidIdCard(idCardInput)) {
      // 文案与 web 端、共享面板行内错误同源
      message.error(IDENTITY_CERT_TEXT.invalidIdCard);
      return;
    }
    if (emailInput !== undefined && emailInput !== '' && !isEmail(emailInput)) {
      message.error('邮箱格式不正确');
      return;
    }
    // 代管编辑（超级管理员在非自身视角）：先填审计理由，再提交 ADMIN 专用接口
    if (!isOwnView) {
      setPendingPayload(payload);
      setReasonOpen(true);
      return;
    }
    await submitProfile(payload);
  };

  /**
   * 用户等级变更：系统按等级规则自动计算，默认只读；仅超级管理员可改。
   * 自身 PATCH /auth/me 的 DTO 不含 vipLevel（服务端天然拒绝自助改等级），
   * 故统一走 ADMIN 代管端点（带审计理由），非 ADMIN 点击由服务端 RolesGuard 拒绝。
   */
  const saveVipLevel = async (level: number) => {
    if (!profile) return;
    const res = await fetch(`${API_URL}/admin/users/${encodeURIComponent(profile.id)}/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ vipLevel: level, reason: '超级管理员调整用户等级' }),
    });
    const updated = await res.json().catch(() => null);
    if (!res.ok) {
      message.error(updated?.message || '用户等级修改失败');
      return;
    }
    onUpdated(updated as Profile);
    message.success('用户等级已更新（审计已留痕）');
  };

  /**
   * 提交档案变更：
   * - 自身工作台 → PATCH /auth/me（当前账号）；
   * - 超级管理员代管（四视角视察他人）→ PATCH /admin/users/:id/profile（必带 reason，服务端审计）。
   * 代管保存**不写 localStorage 会话**：那是被视察对象的档案，不是登录者自己的身份快照。
   */
  const submitProfile = async (payload: Record<string, string | number | boolean>, reason?: string) => {
    if (!profile) return;
    const own = isOwnView;
    setSaving(true);
    const res = await fetch(
      own ? API_URL + '/auth/me' : `${API_URL}/admin/users/${encodeURIComponent(profile.id)}/profile`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify(own ? payload : { ...payload, reason }),
      },
    );
    const updated = await res.json().catch(() => null);
    setSaving(false);
    if (!res.ok) {
      message.error(updated?.message || '保存失败');
      return;
    }
    setProfile(updated);
    // 仅同步非敏感会话字段，避免把手机号 / 身份证 / 微信 openid / 邮箱 / 真实姓名等 PII 写入 localStorage
    if (own) {
      const SAFE_SESSION_KEYS = [
        'id', 'role', 'nickname', 'avatar', 'locale', 'regionPath', 'regionId', 'agentId', 'agent',
        'region', 'status', 'providerStatus', 'vipLevel', 'realNameStatus', 'serviceRoles', 'pendingServiceRoles',
      ];
      const safeUpdated = Object.fromEntries(
        SAFE_SESSION_KEYS.filter((k) => k in (updated as Record<string, unknown>)).map((k) => [
          k,
          (updated as Record<string, unknown>)[k],
        ]),
      );
      localStorage.setItem(USER_KEY, JSON.stringify({ ...getStoredUser(), ...safeUpdated }));
    }
    setForm({});
    setEditingSection(null);
    setPendingPayload(null);
    message.success(own ? '资料已保存' : '已代管保存（审计已留痕）');
  };

  // 非自身视角（仅为 ADMIN 视察他人）且未选定任何被视察对象 → 提示先选对象
  const needSelection = !isOwnView && !objectScope?.id;
  if (loading) {
    return (
      <div style={{ padding: 48, display: 'grid', placeItems: 'center' }}>
        <Spin />
      </div>
    );
  }
  if (!profile) {
    return (
      <div style={{ padding: 48, display: 'grid', placeItems: 'center', gap: 8, color: T.ink3 }}>
        {needSelection ? (
          <span>请在顶部检索框选择具体对象后，再查看其账号详情</span>
        ) : (
          <span>未找到该对象的账号档案</span>
        )}
      </div>
    );
  }

  return (
    <div className="profile-page" style={{ padding: '20px 24px 32px', ...profileCssVars }}>
      {/* 页面标题与侧栏菜单「账户详情」共用 menu.account.profile 同一真值，避免两处文案漂移 */}
      <PageHead
        title={t('menu.account.profile', '账户详情')}
        chip={inspecting ? (canEdit ? '总台 · 代管编辑' : '总台 · 视察') : undefined}
      />
      <Hero
        profile={profile}
        editing={!!editingSection}
        saving={saving}
        inspecting={inspecting}
        canEdit={canEdit}
        isSuperAdmin={isSuperAdmin}
        onEdit={() => startEdit('basis')}
        onSave={save}
        onCancel={cancel}
        onAvatarClick={canEdit ? openAvatarPicker : undefined}
        avatarBusy={avatarBusy}
        onVipLevelChange={saveVipLevel}
      />
      {/* 原型 .profile-hero 的 margin-bottom: 14px */}
      <div className="profile-sections" style={{ marginTop: 14 }}>
        <RoleSections
          profile={profile}
          editingSection={editingSection}
          form={form}
          setForm={setForm}
          longTerm={longTerm}
          setLongTerm={setLongTerm}
          readOnly={!canEdit}
          revealPii={revealPii}
          selfView={isOwnView}
          onUpdated={onUpdated}
          onStartEdit={startEdit}
          onSaveEdit={save}
          onCancelEdit={cancel}
          saving={saving}
          canEdit={canEdit}
        />
      </div>
      {/* 头像：选择图片 → 裁切所选区域 → 上传（仅非视察态可操作） */}
      <input
        ref={avatarInputRef}
        type="file"
        accept="image/*"
        data-testid="avatar-file-input"
        style={{ display: 'none' }}
        onChange={onAvatarInputChange}
      />
      <AvatarCropperModal
        open={cropperOpen}
        imageSrc={avatarPreview}
        onCancel={() => {
          setCropperOpen(false);
          setAvatarPreview(null);
        }}
        onCropped={onAvatarCropped}
      />
      {/* 代管编辑：保存前必须填写审计理由（服务端强制，前端先行校验避免 400） */}
      <Modal
        open={reasonOpen}
        title="填写编辑理由（审计留痕）"
        okText="确认保存"
        cancelText="取消"
        confirmLoading={saving}
        onOk={() => {
          if (!reasonText.trim()) {
            message.error('请填写编辑理由');
            return;
          }
          const payload = pendingPayload;
          setReasonOpen(false);
          if (payload) submitProfile(payload, reasonText.trim());
        }}
        onCancel={() => {
          setReasonOpen(false);
          setPendingPayload(null);
        }}
      >
        <div style={{ display: 'grid', gap: 10, padding: '8px 0' }}>
          <div style={{ fontSize: 12.5, color: T.ink3 }}>
            正在代管编辑：{profile.nickname || profile.realName || profile.id}（{roleText(profile.role)}）
            <br />
            变更将写入操作审计（操作者 / 时间 / 理由 / 变更字段清单），敏感值在审计快照中保持脱敏。
          </div>
          <LongTextArea
            rows={3}
            value={reasonText}
            data-testid="edit-reason"
            placeholder="例如：用户致电申请更正手机号，已核验身份"
            onChange={(e) => setReasonText(e.target.value)}
            aiScene="note"
          />
        </div>
      </Modal>
    </div>
  );
};

/* ───────── 顶部 Hero ───────── */
const Hero = ({
  profile,
  editing,
  saving,
  inspecting,
  canEdit,
  isSuperAdmin,
  onEdit,
  onSave,
  onCancel,
  onAvatarClick,
  avatarBusy,
  onVipLevelChange,
}: {
  profile: Profile;
  editing: boolean;
  saving: boolean;
  inspecting: boolean;
  /** 当前登录者是否有权编辑该档案（自身工作台 或 超级管理员代管） */
  canEdit: boolean;
  isSuperAdmin: boolean;
  onEdit: () => void;
  onSave: () => void;
  onCancel: () => void;
  onAvatarClick?: () => void;
  /** 头像上传中：头像区置灰并禁止重复点击 */
  avatarBusy?: boolean;
  /** 用户等级变更（仅超级管理员可触发） */
  onVipLevelChange?: (level: number) => void;
}) => {
  const displayName = profile.realName || profile.nickname || profile.phone || '未命名';
  const id = cleanCode(profile.id);
  const vipColor = (profile.vipLevel ?? 0) >= 1 ? 'ac' : 'warn';
  const memberOk = !isPreActive(profile);
  const [vipOpen, setVipOpen] = useState(false);
  const vipEditable = isSuperAdmin && canEdit && !vipOpen;

  return (
    <div
      className="profile-hero"
      style={{
        ...S.panel,
        padding: '18px 20px', // 原型 .profile-hero
      }}
    >
      <span
        data-testid="hero-avatar"
        onClick={avatarBusy ? undefined : onAvatarClick}
        title={onAvatarClick ? '点击更换头像' : undefined}
        style={{
          display: 'inline-flex',
          flex: 'none',
          cursor: onAvatarClick ? (avatarBusy ? 'progress' : 'pointer') : 'default',
          opacity: avatarBusy ? 0.55 : 1,
          transition: 'opacity .15s',
        }}
      >
        <Avatar
          size={64}
          src={absUrl(profile.avatar) || undefined}
          style={{
            background: `linear-gradient(135deg, ${T.accent}, #a93a20)`,
            color: '#fff',
            fontSize: 26, // 原型 .profile-hero .pav
            fontWeight: 700,
            flex: 'none',
          }}
        >
          {(displayName || '?').slice(0, 1)}
        </Avatar>
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <b style={{ fontSize: 18, color: T.ink1 }}>{displayName}</b>
          {/* 🔴 用户等级（系统按等级规则自动计算；仅超级管理员可修改）与认证状态集成到账号板块 */}
          {vipOpen ? (
            <Select
              size="small"
              autoFocus
              data-testid="edit-vip-level"
              value={String(profile.vipLevel ?? 0)}
              style={{ width: 132 }}
              options={VIP_TIERS.map((name, i) => ({
                value: String(i),
                label: `${name} ${'★'.repeat(i)}`.trim(),
              }))}
              onChange={(v) => {
                setVipOpen(false);
                onVipLevelChange?.(Number(v));
              }}
              onBlur={() => setVipOpen(false)}
            />
          ) : (
            <span
              data-testid="hero-vip-level"
              title={isSuperAdmin && canEdit ? '点击调整用户等级（仅超级管理员）' : undefined}
              onClick={() => { if (isSuperAdmin && canEdit) setVipOpen(true); }}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 4,
                cursor: isSuperAdmin && canEdit ? 'pointer' : 'default',
              }}
            >
              <StatusTag type={vipColor}>{vipTierName(profile.vipLevel)}</StatusTag>
              {!!profile.vipLevel && (
                <span style={{ color: '#EAB308', fontSize: 14, letterSpacing: 1 }}>{starStr(profile.vipLevel)}</span>
              )}
            </span>
          )}
          <span data-testid="hero-member-state">
            <StatusTag type={memberOk ? 'ok' : 'warn'}>{memberStateText(profile)}</StatusTag>
          </span>
          {inspecting && canEdit && <StatusTag type="warn">总台 · 代管编辑</StatusTag>}
        </div>
        {/* 🔴 账号板块仅保留 ID：手机号 / 注册时间 / 区域已移出（手机号在基础数据板块） */}
        <div style={{ fontSize: 12.5, color: T.ink3, marginTop: 4 }} data-testid="hero-id">
          ID {id}
        </div>
      </div>
      {/* 🔴 账号信息板块不设「编辑」按钮（2026-11-26）：资料编辑统一由下方「基础数据」板块
          右上角的 SectionAction 进入；此处保留占位以维持头像/昵称的右对齐留白。 */}
      <div style={{ marginLeft: 'auto', flex: 'none', width: 8 }} />
    </div>
  );
};

/* ───────── 按角色渲染分区 ───────── */
/** 四层角色分区的公共入参：身份/安全区块需要的「只读标记 + 保存回填」额外透传 */
type SectionProps = {
  profile: Profile;
  /** 当前进入编辑态的板块：各板块独立判断，互不干涉 */
  editingSection: EditSection | null;
  form: Partial<Record<EditableKey, string | null>>;
  setForm: React.Dispatch<React.SetStateAction<Partial<Record<EditableKey, string | null>>>>;
  /** 只读（视察他人 / 抽屉复用）：隐藏编辑与上传入口，手机号等敏感字段脱敏 */
  readOnly?: boolean;
  /** 脱敏项是否显示明文（超级管理员查看态开关；编辑态恒为明文以便核对修改） */
  revealPii?: boolean;
  /**
   * 是否为「登录账号自身」的档案：
   * - true  → 手机号 / 密码走 /auth/me 自助通道（需要原密码）；
   * - false → 超级管理员代管，走 /admin/users/:id/* 管理通道（带审计理由，不需要原密码）。
   */
  selfView?: boolean;
  /** 子区块单独保存成功后的档案回填 */
  onUpdated?: (profile: Profile) => void;
  /** 「长期有效」boolean 独立于 form（string 映射）；只读占位可不传 */
  longTerm?: boolean;
  setLongTerm?: (v: boolean) => void;
  /** 板块编辑操作（各板块右上角的编辑 / 保存 / 取消）；只读版复用时不传 */
  onStartEdit?: (s: EditSection) => void;
  onSaveEdit?: () => void;
  onCancelEdit?: () => void;
  saving?: boolean;
  /** 是否允许展示编辑按钮（自身视角或超管代管） */
  canEdit?: boolean;
};

const RoleSections = ({
  profile,
  editingSection,
  form,
  setForm,
  readOnly,
  revealPii,
  selfView,
  onUpdated,
  longTerm,
  setLongTerm,
  onStartEdit,
  onSaveEdit,
  onCancelEdit,
  saving,
  canEdit,
}: SectionProps) => {
  const role = profile.role;
  const p = {
    profile, editingSection, form, setForm, readOnly, revealPii, selfView, onUpdated,
    longTerm, setLongTerm, onStartEdit, onSaveEdit, onCancelEdit, saving, canEdit,
  };
  if (role === 'ADMIN') return <AdminSections {...p} />;
  if (role === 'AGENT') return <AgentSections {...p} />;
  if (role === 'SERVICE_PROVIDER') return <ProviderSections {...p} />;
  return <UserSections {...p} />;
};

/**
 * 账户详情「相同板块」—— 四层角色视角共用，严格对齐 web 端「用户视角 · 账户详情」的
 * 基础数据 / 身份认证资料 / 账号安全 / 归属与作用域 / 账户状态 五个板块的字段集合、字段顺序、
 * 信息层级与模块排列。仅第 4 区块（职能与权限 / 辖区经营 / 服务与资质 / 会员与资产）与少量
 * 角色感知标签随视角不同，由四个视角壳层传入 meta 控制，确保「四端一致、与 web 端一致」。
 */
const CommonSections = ({
  profile,
  editingSection,
  form,
  setForm,
  readOnly,
  revealPii,
  selfView,
  onUpdated,
  longTerm = false,
  setLongTerm = () => {},
  idLabel,
  systemRole,
  scopeText,
  loginLevel,
  writePerm,
  onStartEdit,
  onSaveEdit,
  onCancelEdit,
  saving = false,
  canEdit = false,
}: SectionProps & {
  idLabel: string;
  systemRole: string;
  scopeText: string;
  loginLevel: string;
  writePerm: React.ReactNode;
}) => {
  // 🔴 完整区域路径优先（2026-11-26）：服务端下发 regionNamePath（省 / 市 / 区），
  //    不再只显示辖区名（profile.region.name）；逐级回退保证老数据/抽屉复用不空。
  const regionName = profile.regionNamePath || profile.region?.name || profile.regionPath || '未设置';
  // 「所属主管部门」按 region 自动匹配（辖区用户→服务商 / 城市服务商→代理商）；
  // 2026-11-26：代理商的平台主管部门统一为「庆柬云文化传媒有限公司」（不再显示「管理总台」）；
  // 管理员本身即最高层 → 管理总台；未匹配到的普通账号显示「—」。
  const superiorText = profile.superiorOrg?.name
    ? `${profile.superiorOrg.name}（${profile.superiorOrg.role === 'SERVICE_PROVIDER' ? '服务商' : '代理商'}）`
    : profile.role === 'AGENT'
      ? '庆柬云文化传媒有限公司'
      : profile.role === 'ADMIN'
        ? '管理总台'
        : '—';
  const [phoneOpen, setPhoneOpen] = useState(false);
  // 每板块独立编辑态：只有当前板块进入编辑时其字段可改，其它板块保持查看态
  const basisEditing = editingSection === 'basis';
  const scopeEditing = editingSection === 'scope';
  const fullPhone = !readOnly && (basisEditing || !!revealPii);
  const action = (section: EditSection) => (
    <SectionAction
      section={section}
      editing={editingSection === section}
      canEdit={canEdit && !readOnly}
      saving={saving}
      onEdit={onStartEdit ?? (() => {})}
      onSave={onSaveEdit ?? (() => {})}
      onCancel={onCancelEdit ?? (() => {})}
    />
  );

  return (
    <>
      {/*
        基础数据（参考图最终布局，8 格 4 行）：
          用户 ID | 昵称  ·  手机号 | 注册时间  ·  电子邮箱 | 最后登录  ·  个人简介 | 写操作权限
        🔴 用户等级 / 认证状态已集成到上方「账号」板块；「账户状态」板块内容（注册时间 / 最后登录 /
        写操作权限）合并到本板块；账户状态标签与代管停用/恢复按钮并入「写操作权限」格。
      */}
      <Panel title="基础数据" hint="账号与身份标识信息" action={action('basis')}>
        <Field label={idLabel} value={cleanCode(profile.id)} />
        <EditableField
          label="昵称"
          fieldKey="nickname"
          profile={profile}
          editing={basisEditing}
          form={form}
          setForm={setForm}
          placeholder="未填写"
        />
        <div className="pfield">
          <span className="pf-label">手机号</span>
          <span className="pf-val">
            {fullPhone ? profile.phone || '—' : maskPhone(profile.phone)}
            {basisEditing && !readOnly && (
              <Button size="small" type="link" data-testid="edit-phone" onClick={() => setPhoneOpen(true)}>
                修改
              </Button>
            )}
          </span>
        </div>
        <Field label="注册时间" value={formatDate(profile.createdAt)} />
        <EditableField
          label="电子邮箱"
          fieldKey="email"
          profile={profile}
          editing={basisEditing}
          form={form}
          setForm={setForm}
          placeholder="未绑定"
        />
        <Field label="最后登录" value={formatDateTime(profile.lastLoginAt)} />
        <EditableField
          label="个人简介"
          fieldKey="bio"
          profile={profile}
          editing={basisEditing}
          form={form}
          setForm={setForm}
          placeholder="未填写"
          empty="—"
        />
        <Field
          label="写操作权限"
          value={
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {writePerm}
              {/* 账户状态（原「账户状态」板块）：超管代管可停用 / 恢复，二次确认防误停 */}
              <StatusTag type={profile.status === 'ACTIVE' ? 'ok' : 'bad'}>
                {t(profile.status === 'ACTIVE' ? 'status.ACTIVE' : 'status.DISABLED')}
              </StatusTag>
              {!selfView && !readOnly && (
                <Button
                  size="small"
                  type="link"
                  data-testid="toggle-account-status"
                  onClick={() => {
                    const next = profile.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
                    Modal.confirm({
                      title: next === 'DISABLED' ? '停用该账号？' : '恢复该账号？',
                      content:
                        next === 'DISABLED'
                          ? '停用后该账号即刻无法登录（已签发令牌的下一次校验即失效），可随时恢复。'
                          : '恢复后该账号可重新登录并使用既有功能。',
                      okText: next === 'DISABLED' ? '确认停用' : '确认恢复',
                      cancelText: '取消',
                      onOk: async () => {
                        const res = await fetch(
                          `${API_URL}/admin/users/${encodeURIComponent(profile.id)}/status`,
                          {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json', ...authHeaders() },
                            body: JSON.stringify({ status: next }),
                          },
                        );
                        const data = await res.json().catch(() => null);
                        if (!res.ok) {
                          message.error(data?.message || '状态变更失败');
                          return;
                        }
                        message.success(next === 'DISABLED' ? '账号已停用' : '账号已恢复');
                        onUpdated?.({ ...profile, status: next });
                      },
                    });
                  }}
                >
                  {profile.status === 'ACTIVE' ? '停用' : '恢复'}
                </Button>
              )}
            </span>
          }
        />
      </Panel>

      <IdentityPanel
        profile={profile}
        editing={editingSection === 'identity'}
        form={form}
        setForm={setForm}
        longTerm={longTerm}
        setLongTerm={setLongTerm}
        readOnly={readOnly}
        revealPii={revealPii}
        action={action('identity')}
      />
      {/* 🔴 账号安全为只读板块（2026-11-26）：不设板块级「编辑」按钮；密码 / 第三方绑定走各自独立入口 */}
      <SecurityPanel
        profile={profile}
        readOnly={readOnly}
        selfView={selfView}
        onUpdated={onUpdated}
      />

      {/* 归属与作用域（与 web 一致：角色类型 | 所在省/市/区域 | 数据作用域 | 所属主管部门） */}
      <Panel title="归属与作用域" hint="角色层级与数据可见范围" action={action('scope')}>
        <Field label="角色类型" value={systemRole} />
        {/* 区域是档案字段（可写，服务端派生 regionPath）；角色类型 / 数据作用域 / 所属主管部门为派生结果，只读 */}
        {scopeEditing && !readOnly ? (
          <div className="pfield">
            <span className="pf-label">所在省/市/区域</span>
            <RegionCascader
              value={form.regionId ?? ''}
              onChange={(v) => setForm((f) => ({ ...f, regionId: v }))}
              placeholder="选择省 / 市 / 区"
            />
          </div>
        ) : (
          <Field label="所在省/市/区域" value={regionName} />
        )}
        <Field label="数据作用域" value={scopeText} />
        <Field label="所属主管部门" value={superiorText} />
      </Panel>

      <PhoneModal
        open={phoneOpen}
        current={fullPhone ? profile.phone : maskPhone(profile.phone)}
        selfView={selfView}
        targetId={profile.id}
        onClose={() => setPhoneOpen(false)}
        onUpdated={onUpdated}
      />
    </>
  );
};

/**
 * 「写操作权限」取值：只读 / 本人可写 / 总台代管可写。
 * 与真实能力一一对应——超管在四视角视察他人时确实可写，不能再显示「只读」误导操作者。
 */
const writePermTag = (p: SectionProps, ownText: string) =>
  p.readOnly ? (
    <StatusTag type="mut">只读</StatusTag>
  ) : p.selfView === false ? (
    <StatusTag type="ok">可写（总台代管）</StatusTag>
  ) : (
    <StatusTag type="ok">{ownText}</StatusTag>
  );

const AdminSections = (p: SectionProps) => (
  <>
    <CommonSections
      {...p}
      idLabel="管理员 ID"
      systemRole="管理员"
      scopeText="全平台"
      loginLevel="管理总台"
      writePerm={writePermTag(p, '可写（可代操作）')}
    />
    <Panel
      title="职能与权限"
      hint="管理员特有 · 职能角色与权限位阶"
      footer={
        p.profile.permissionTags && p.profile.permissionTags.length > 0 ? (
          <div className="perm-tags">
            {p.profile.permissionTags.map((pt) => (
              <span className="pt" key={pt}>
                {pt}
              </span>
            ))}
          </div>
        ) : undefined
      }
    >
      <Field label="职能角色" value={<StatusTag type="ac">{p.profile.adminRole || '超级管理员'}</StatusTag>} />
      <Field label="权限位阶" value={`${p.profile.permissionLevel ?? 100}（最高）`} />
      <Field label="角色类型" value="内置角色" />
      <Field label="功能权限" value={`${p.profile.permissionTags?.length ?? 0} 项`} />
    </Panel>
  </>
);

const AgentSections = (p: SectionProps) => (
  <>
    <CommonSections
      {...p}
      idLabel="代理商 ID"
      systemRole="代理商"
      scopeText="本辖区"
      loginLevel="代理商中心"
      writePerm={writePermTag(p, '可写（辖区内）')}
    />
    <Panel title="辖区经营" hint="代理商特有 · 辖区经营指标（只读）">
      <Field label="月流水" value={yuan(p.profile.monthlyTurnover)} />
      <Field label="辖区抽成" value={`${yuan(p.profile.commission)}（10%）`} />
      <Field label="辖区用户数" value={num(p.profile.userCount)} />
      <Field label="辖区服务商数" value={num(p.profile.providerCount)} />
      <Field label="本月订单数" value={num(p.profile.monthlyOrders)} />
      <Field
        label="入驻待初审"
        value={
          p.profile.pendingProviderReviews ? (
            <StatusTag type="warn">{p.profile.pendingProviderReviews} 家</StatusTag>
          ) : (
            '—'
          )
        }
      />
    </Panel>
  </>
);

const ProviderSections = (p: SectionProps) => {
  const profile = p.profile;
  const mainRole = profile.serviceRoles?.[0] ? serviceRolesText([profile.serviceRoles[0]]) : '—';
  const allRoles = serviceRolesText(profile.serviceRoles);
  const realName = realnameStatus(profile.realNameStatus);
  return (
    <>
      <CommonSections
        {...p}
        idLabel="服务商 ID"
        systemRole="服务商"
        scopeText="自身"
        loginLevel="服务商中心"
        writePerm={writePermTag(p, '可写（自身服务）')}
      />
      <Panel title="服务与资质" hint="服务商特有 · 服务类型与资质认证">
        <Field label="服务类型" value={`${mainRole}（主营）`} />
        <Field
          label="可服务项目"
          value={allRoles ? <StatusTag type="ac">{allRoles}</StatusTag> : '—'}
        />
        <Field
          label="资质认证"
          value={
            <>
              <StatusTag type={realName.tone}>{realName.text}</StatusTag>
              {profile.idCard && (
                <span style={{ marginLeft: 8, color: T.ink3 }}>
                  {p.revealPii ? profile.idCard : maskId(profile.idCard)}
                </span>
              )}
            </>
          }
        />
        <Field label="在售服务数" value={num(profile.onSaleServices)} />
        <Field label="本月收益" value={yuan(profile.monthlyIncome)} />
        <Field label="可提现余额" value={yuan(profile.providerWallet?.balance)} />
      </Panel>
    </>
  );
};

const UserSections = (p: SectionProps) => {
  const profile = p.profile;
  const vipColor = (profile.vipLevel ?? 0) >= 1 ? 'ac' : 'mut';
  return (
    <>
      <CommonSections
        {...p}
        idLabel="用户 ID"
        systemRole="客户"
        scopeText="自身"
        loginLevel="用户视角"
        writePerm={writePermTag(p, '只读（个人资料）')}
      />
      <Panel title="会员与资产" hint="用户特有 · 会员等级与账户资产">
        <Field
          label="会员等级"
          value={<StatusTag type={vipColor}>{profile.vipTier || vipTierName(profile.vipLevel)}</StatusTag>}
        />
        <Field label="积分" value={num(profile.points)} />
        <Field label="钱包余额" value={yuan(profile.userBalance)} />
        <Field label="累计消费" value={yuan(profile.totalSpent)} />
        <Field label="进行中订单" value={num(profile.activeOrders)} />
        <Field label="关注服务商" value={num(profile.followingProviderCount)} />
      </Panel>
    </>
  );
};

/* ───────── 身份认证资料（四层角色通用 · 共享标准模块） ───────── */

/**
 * 共享面板外壳：`raw` 跳过 Panel 自动生成的 `.profile-grid`，
 * 由共享模块把字段网格、工具行、提示条分区渲染，避免工具行被当成网格单元。
 */
const IdentityPanelShell = (p: {
  title: string;
  hint: string;
  children?: React.ReactNode;
  action?: React.ReactNode;
}) => <Panel title={p.title} hint={p.hint} raw action={p.action}>{p.children}</Panel>;

/**
 * 证件影像单元格（2026-11-12）：与「业务申请表单 · 主体资质材料」共用共享 `CertPhotoBox`。
 *  - 固定 16:10 显示区域（不再用 72×45 缩略图）；
 *  - 编辑态 hover 出「预览 / 替换 / 删除」，查看态只读仅「预览」；
 *  - 上传仍走既有素材通道 POST /api/assets/upload，落库随整页「保存」一起提交。
 */
const CertImageField = ({
  label, side, url, editing, readOnly, onChange, fieldKey, fieldIndex,
}: {
  label: string;
  side: 'front' | 'back';
  url?: string | null;
  editing: boolean;
  readOnly?: boolean;
  onChange: (url: string) => void;
  fieldKey?: string;
  fieldIndex?: number;
}) => {
  const [uploading, setUploading] = useState(false);
  const src = url ? absUrl(url) : '';
  const upload = (file: File) => {
    setUploading(true);
    uploadImageFile(file)
      .then((u) => {
        onChange(u);
        message.success('证件影像已选择，保存后生效');
      })
      .catch(() => message.error('证件影像上传失败'))
      .finally(() => setUploading(false));
  };
  return (
    <div className="pfield" data-field-key={fieldKey} data-field-index={fieldIndex}>
      <span className="pf-label">{label}</span>
      <div style={{ width: '100%', maxWidth: 248 }}>
        <CertPhotoBox
          label={label}
          url={src}
          side={side}
          onPick={upload}
          onRemove={() => onChange('')}
          busy={uploading}
          readOnly={!editing || !!readOnly}
        />
      </div>
    </div>
  );
};

/**
 * 运营端四视角（用户 / 服务商 / 代理商 / 管理总台）唯一身份认证资料实现。
 * 2026-11-14：字段顺序、联动、回填、校验、提示全部委托共享模块；
 * 本组件只把 antd 控件适配成共享模块需要的渲染器。
 */
const IdentityPanel = ({
  profile,
  editing,
  form,
  setForm,
  longTerm,
  setLongTerm,
  readOnly,
  revealPii,
  action,
}: {
  profile: Profile;
  editing: boolean;
  form: Partial<Record<EditableKey, string | null>>;
  setForm: React.Dispatch<React.SetStateAction<Partial<Record<EditableKey, string | null>>>>;
  /** 「长期有效」boolean 独立于 form（string 映射），与业务申请表单同一口径 */
  longTerm: boolean;
  setLongTerm: (v: boolean) => void;
  readOnly?: boolean;
  /** 超管「显示完整信息」：查看态身份证号由掩码切明文（编辑态本就明文） */
  revealPii?: boolean;
  /** 板块右上角独立编辑按钮 */
  action?: React.ReactNode;
}) => {
  const asStr = (v: unknown) => (v == null ? '' : String(v));
  const pick = (k: string, fromView: boolean) =>
    asStr(fromView ? (profile as any)[k] : (form as any)[k]);
  const identityForm: IdentityMaterialValues = {
    idCardFront: pick('idCardFront', !editing),
    idCardBack: pick('idCardBack', !editing),
    realName: pick('realName', !editing),
    gender: pick('gender', !editing),
    nation: pick('nation', !editing),
    idCard: pick('idCard', !editing),
    idCardBirthDate: pick('idCardBirthDate', !editing),
    idCardAddress: pick('idCardAddress', !editing),
    idCardExpire: pick('idCardExpire', !editing),
    idCardLongTerm: editing ? longTerm : !!profile.idCardLongTerm,
  };
  const identityView: IdentityMaterialValues = {
    idCardFront: asStr(profile.idCardFront),
    idCardBack: asStr(profile.idCardBack),
    realName: asStr(profile.realName),
    gender: asStr(profile.gender),
    nation: asStr(profile.nation),
    idCard: asStr(profile.idCard),
    idCardBirthDate: asStr(profile.idCardBirthDate),
    idCardAddress: asStr(profile.idCardAddress),
    idCardExpire: asStr(profile.idCardExpire),
    idCardLongTerm: !!profile.idCardLongTerm,
  };

  /* 共享联动控制器：证件号 → 出生日期 → 周岁 → 有效期 / 长期有效 */
  const identityState: IdentityCertState = {
    idCard: identityForm.idCard,
    idCardBirthDate: identityForm.idCardBirthDate,
    idCardExpire: identityForm.idCardExpire,
    idCardLongTerm: identityForm.idCardLongTerm,
  };
  const patchIdentity = (next: IdentityCertState) => {
    setForm((f) => ({
      ...f,
      idCard: next.idCard,
      idCardBirthDate: next.idCardBirthDate,
      idCardExpire: next.idCardExpire,
    }));
    setLongTerm(next.idCardLongTerm);
  };
  const linkage = useIdentityCertLinkage({
    state: identityState,
    baselineIdCard: asStr(profile.idCard),
    patch: patchIdentity,
  });

  /** 非联动字段写回（姓名 / 性别 / 民族 / 住址 / 证件影像） */
  const onPlainEdit = (key: IdentityCertFieldKey, v: string) => {
    if (!['idCardFront', 'idCardBack', 'realName', 'gender', 'nation', 'idCardAddress'].includes(key)) return;
    setForm((f) => ({ ...f, [key as EditableKey]: v }));
  };

  /** 编辑态控件 / 查看态字段的宿主适配（共享模块决定顺序与 onEdit） */
  const renderField = (spec: IdentityCertFieldSpec): React.ReactNode => {
    const active = spec.editing;
    // data-testid 与 web 端同源（spec.testId）：两端 E2E 可用同一组选择器驱动五视角一致的行为。
    const wrap = (children: React.ReactNode) => (
      <div className="pfield" data-field-key={spec.key} data-field-index={spec.index} data-testid={`identity-field-${spec.key}`}>
        <span className="pf-label">{spec.label}</span>
        <div data-testid={spec.testId}>{children}</div>
      </div>
    );
    const viewField = (value: React.ReactNode) => (
      <Field label={spec.label} value={value} fieldKey={spec.key} fieldIndex={spec.index} />
    );
    const pending = <StatusTag type="warn">待完善</StatusTag>;

    if (spec.key === 'idCardFront' || spec.key === 'idCardBack') {
      const side = spec.key === 'idCardFront' ? 'front' : 'back';
      return (
        <CertImageField
          label={spec.label}
          side={side}
          url={spec.url}
          editing={active}
          readOnly={spec.readOnly}
          onChange={(u) => spec.onEdit(u)}
          fieldKey={spec.key}
          fieldIndex={spec.index}
        />
      );
    }
    if (active) {
      switch (spec.key) {
        case 'realName':
          return wrap(
            <Input
              size="small"
              value={spec.value}
              placeholder="真实姓名"
              onChange={(e) => spec.onEdit(e.target.value)}
            />,
          );
        case 'gender':
          return wrap(
            <Select
              size="small"
              style={{ width: '100%' }}
              value={spec.value || undefined}
              onChange={(v) => spec.onEdit(v)}
              options={GENDER_OPTS}
              placeholder="请选择性别"
            />,
          );
        case 'nation':
          return wrap(
            <AutoComplete
              size="small"
              style={{ width: '100%' }}
              value={spec.value || undefined}
              onChange={(v) => spec.onEdit(v)}
              options={NATIONS_56.map((n) => ({ value: n, label: n }))}
              filterOption={(input, opt) => (opt?.value ?? '').includes(input)}
              placeholder="可输入或选择民族"
            />,
          );
        case 'idCard':
          return wrap(
            <div>
              <Input
                size="small"
                value={spec.value}
                maxLength={18}
                placeholder="18 位身份证号"
                status={spec.error ? 'error' : undefined}
                onChange={(e) => spec.onEdit(normalizeIdCardInput(e.target.value))}
              />
              {spec.error && (
                <div style={{ marginTop: 4, fontSize: 12, color: T.down }}>{spec.error}</div>
              )}
            </div>,
          );
        case 'idCardBirthDate':
          return wrap(
            <DatePicker
              size="small"
              style={{ width: '100%' }}
              value={spec.value ? dayjs(spec.value) : null}
              format="YYYY-MM-DD"
              onChange={(d) => spec.onEdit(d ? d.format('YYYY-MM-DD') : '')}
              placeholder="选择出生日期"
            />,
          );
        case 'idCardAddress':
          return wrap(
            <Input
              size="small"
              value={spec.value}
              placeholder="身份证登记住址"
              onChange={(e) => spec.onEdit(e.target.value)}
            />,
          );
        case 'idCardExpire':
          return wrap(
            <DatePicker
              size="small"
              style={{ width: '100%' }}
              value={spec.value ? dayjs(spec.value) : null}
              format="YYYY-MM-DD"
              disabled={spec.disabled}
              onChange={(d) => spec.onEdit(d ? d.format('YYYY-MM-DD') : '')}
              placeholder="年 /月/日"
            />,
          );
        case 'idCardLongTerm':
          return wrap(
            <Checkbox checked={spec.checked} onChange={(e) => spec.onEdit(e.target.checked)}>
              {spec.label}
            </Checkbox>,
          );
        default:
          return null;
      }
    }
    switch (spec.key) {
      case 'realName':
        return viewField(spec.viewValue || pending);
      case 'gender':
        return viewField(spec.viewValue ? genderLabel(spec.viewValue) : pending);
      case 'nation':
        return viewField(spec.viewValue || pending);
      case 'idCard':
        return viewField(
          profile.idCard ? (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              {revealPii ? profile.idCard : maskId(profile.idCard)}
              {!readOnly && (
                <Tooltip title="提交后需人工审核，审核期间不可再次修改">
                  <IdcardOutlined style={{ color: T.ink3 }} />
                </Tooltip>
              )}
            </span>
          ) : pending,
        );
      case 'idCardBirthDate':
        return viewField(spec.viewValue || pending);
      case 'idCardAddress':
        return viewField(spec.viewValue || pending);
      case 'idCardExpire':
        return viewField(profile.idCardLongTerm ? '长期有效' : (spec.viewValue || pending));
      case 'idCardLongTerm':
        return viewField(profile.idCardLongTerm ? '是' : '否');
      default:
        return null;
    }
  };

  return (
    <IdentityMaterialPanel
      linkage={linkage}
      form={identityForm}
      view={identityView}
      editing={editing}
      readOnly={readOnly}
      onPlainEdit={onPlainEdit}
      renderField={renderField}
      Panel={IdentityPanelShell}
      panelAction={action}
      renderGrid={(children) => (
        <div className="profile-grid" data-testid="panel-identity-material">
          {children}
        </div>
      )}
    />
  );
};

/* ───────── 账号安全（四层角色通用） ───────── */

/** 带操作按钮的单元格（手机号 / 密码 / 第三方绑定） */
const ActionField = ({
  label,
  value,
  action,
}: {
  label: string;
  value: React.ReactNode;
  action?: React.ReactNode;
}) => (
  <div className="pfield">
    <span className="pf-label">{label}</span>
    <span className="pf-val" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      {value}
      {action}
    </span>
  </div>
);

/** 修改手机号：自身走 PATCH /api/auth/me；超级管理员代管走 PATCH /api/admin/users/:id/profile（带审计理由） */
const PhoneModal = ({
  open,
  current,
  selfView,
  targetId,
  onClose,
  onUpdated,
}: {
  open: boolean;
  current?: string | null;
  /** true=登录者本人；false=超级管理员代管他人 */
  selfView?: boolean;
  targetId?: string;
  onClose: () => void;
  onUpdated?: (profile: Profile) => void;
}) => {
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const invalid = !!value && !isPhone(value);

  const submit = async () => {
    if (!isPhone(value)) {
      message.error('请输入正确的 11 位手机号');
      return;
    }
    setSaving(true);
    try {
      const own = selfView !== false;
      const res = await fetch(
        own ? API_URL + '/auth/me' : `${API_URL}/admin/users/${encodeURIComponent(targetId ?? '')}/profile`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: JSON.stringify(
            own
              ? { phone: value.trim() }
              : { phone: value.trim(), reason: '超级管理员代管修改手机号' },
          ),
        },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        message.error(data?.message || '手机号修改失败');
        return;
      }
      message.success('手机号已更新');
      onUpdated?.(data);
      setValue('');
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title="修改手机号"
      okText="确认修改"
      cancelText="取消"
      confirmLoading={saving}
      onOk={submit}
      onCancel={() => {
        setValue('');
        onClose();
      }}
    >
      <div style={{ display: 'grid', gap: 10, padding: '8px 0' }}>
        <div style={{ fontSize: 12.5, color: T.ink3 }}>当前号码：{current || '—'}</div>
        <Input
          value={value}
          maxLength={11}
          placeholder="请输入新的手机号"
          status={invalid ? 'error' : undefined}
          onChange={(e) => setValue(e.target.value.replace(/\D/g, ''))}
        />
        {invalid && <div style={{ fontSize: 12, color: T.down }}>手机号格式不正确（11 位，1 开头）</div>}
      </div>
    </Modal>
  );
};

/** 修改密码：校验原密码通过后再设置新密码（POST /api/auth/change-password） */
const PasswordModal = ({ open, onClose }: { open: boolean; onClose: () => void }) => {
  const [oldPwd, setOldPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirm, setConfirm] = useState('');
  const [saving, setSaving] = useState(false);
  const mismatch = !!confirm && confirm !== newPwd;
  const tooShort = !!newPwd && newPwd.length < 6;

  const submit = async () => {
    if (!oldPwd) {
      message.error('请输入原密码');
      return;
    }
    if (newPwd.length < 6) {
      message.error('新密码至少 6 位');
      return;
    }
    if (newPwd !== confirm) {
      message.error('两次输入的新密码不一致');
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(API_URL + '/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ oldPassword: oldPwd, newPassword: newPwd }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        message.error(data?.message || '原密码不正确，修改失败');
        return;
      }
      message.success('密码已修改，下次登录请使用新密码');
      setOldPwd('');
      setNewPwd('');
      setConfirm('');
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title="修改登录密码"
      okText="确认修改"
      cancelText="取消"
      confirmLoading={saving}
      onOk={submit}
      onCancel={() => {
        setOldPwd('');
        setNewPwd('');
        setConfirm('');
        onClose();
      }}
    >
      <div style={{ display: 'grid', gap: 10, padding: '8px 0' }}>
        <Input.Password
          value={oldPwd}
          placeholder="请输入原密码"
          onChange={(e) => setOldPwd(e.target.value)}
        />
        <Input.Password
          value={newPwd}
          placeholder="请输入新密码（至少 6 位）"
          status={tooShort ? 'error' : undefined}
          onChange={(e) => setNewPwd(e.target.value)}
        />
        <Input.Password
          value={confirm}
          placeholder="请再次输入新密码"
          status={mismatch ? 'error' : undefined}
          onChange={(e) => setConfirm(e.target.value)}
        />
        {tooShort && <div style={{ fontSize: 12, color: T.down }}>新密码至少 6 位</div>}
        {mismatch && <div style={{ fontSize: 12, color: T.down }}>两次输入的新密码不一致</div>}
      </div>
    </Modal>
  );
};

/**
 * 重置他人密码（超级管理员代管）：账户详情「账号安全 · 登录密码」是脱敏项，
 * 代管场景下用它代替「修改密码」——无需原密码，但必须填审计理由，且目标不得为管理员账号。
 */
const ResetPasswordModal = ({
  open,
  targetId,
  targetLabel,
  onClose,
}: {
  open: boolean;
  targetId: string;
  targetLabel?: string;
  onClose: () => void;
}) => {
  const [pwd, setPwd] = useState('');
  const [reason, setReason] = useState('超级管理员代管重置密码');
  const [saving, setSaving] = useState(false);
  const tooShort = !!pwd && pwd.length < 6;

  const submit = async () => {
    if (pwd.length < 6) {
      message.error('新密码至少 6 位');
      return;
    }
    if (!reason.trim()) {
      message.error('请填写重置理由（审计留痕必填）');
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`${API_URL}/admin/users/${encodeURIComponent(targetId)}/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ newPassword: pwd, reason: reason.trim() }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        message.error(data?.message || '密码重置失败');
        return;
      }
      message.success('登录密码已重置（审计已留痕）');
      setPwd('');
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title="重置登录密码（代管）"
      okText="确认重置"
      cancelText="取消"
      confirmLoading={saving}
      onOk={submit}
      onCancel={() => {
        setPwd('');
        onClose();
      }}
    >
      <div style={{ display: 'grid', gap: 10, padding: '8px 0' }}>
        <div style={{ fontSize: 12.5, color: T.ink3 }}>
          目标账号：{targetLabel || targetId} · 重置后立即生效，请线下告知本人
        </div>
        <Input.Password
          value={pwd}
          placeholder="请输入新密码（至少 6 位）"
          status={tooShort ? 'error' : undefined}
          onChange={(e) => setPwd(e.target.value)}
        />
        {tooShort && <div style={{ fontSize: 12, color: T.down }}>新密码至少 6 位</div>}
        <Input value={reason} placeholder="重置理由（审计留痕）" onChange={(e) => setReason(e.target.value)} />
      </div>
    </Modal>
  );
};

const SecurityPanel = ({
  profile,
  readOnly,
  selfView,
  onUpdated,
  action,
}: {
  profile: Profile;
  readOnly?: boolean;
  /** true=登录者本人（改密需原密码）；false/undefined=超级管理员代管（重置密码） */
  selfView?: boolean;
  onUpdated?: (profile: Profile) => void;
  /** 板块右上角独立编辑按钮 */
  action?: React.ReactNode;
}) => {
  const [pwdOpen, setPwdOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const thirdParty = [
    // 顺序严格对齐 web 端「账户详情 · 账号安全」：微信 → 支付宝 → QQ
    { key: 'wechat', label: '微信', icon: <WechatOutlined />, bound: !!profile.wxOpenid },
    { key: 'alipay', label: '支付宝', icon: <AlipayOutlined />, bound: false },
    { key: 'qq', label: 'QQ', icon: <QqOutlined />, bound: false },
  ];
  const adminMode = selfView === false;

  return (
    <Panel title="账号安全" hint="登录密码 / 第三方账号" action={action}>
      <ActionField
        label="登录密码"
        value={
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <LockOutlined style={{ color: T.ink3 }} />
            ••••••••
          </span>
        }
        action={
          !readOnly && (
            <Button
              size="small"
              type="link"
              data-testid="change-password"
              onClick={() => (adminMode ? setResetOpen(true) : setPwdOpen(true))}
            >
              {adminMode ? '重置' : '修改'}
            </Button>
          )
        }
      />
      {thirdParty.map((p) => (
        <ActionField
          key={p.key}
          label={p.label}
          value={
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              {p.icon}
              <StatusTag type={p.bound ? 'ok' : 'mut'}>{p.bound ? '已绑定' : '未绑定'}</StatusTag>
            </span>
          }
          action={
            !readOnly && (
              <Button size="small" type="link" onClick={() => message.info('该功能即将上线')}>
                {p.bound ? '解绑' : '绑定'}
              </Button>
            )
          }
        />
      ))}
      <PasswordModal open={pwdOpen} onClose={() => setPwdOpen(false)} />
      <ResetPasswordModal
        open={resetOpen}
        targetId={profile.id}
        targetLabel={profile.nickname || profile.realName || profile.id}
        onClose={() => setResetOpen(false)}
      />
    </Panel>
  );
};

/* ───────── 原子组件 ───────── */
const Panel = ({
  title,
  hint,
  footer,
  children,
  raw = false,
  action,
}: {
  title: string;
  hint: string;
  footer?: React.ReactNode;
  children: React.ReactNode;
  /**
   * 共享「身份认证资料」面板需要在网格之外再放工具行与提示条，
   * 故允许跳过自动 `.profile-grid` 包裹，由调用方自行提供网格外壳。
   */
  raw?: boolean;
  /** 板块右上角独立操作（编辑 / 保存 / 取消），各板块互不干涉 */
  action?: React.ReactNode;
}) => (
  <div className="profile-panel" style={S.panel}>
    <div className="panel-head" style={S.panelHead}>
      <span className="panel-title">{title}</span>
      <span className="panel-hint" style={S.hint}>
        {hint}
      </span>
      {action}
    </div>
    {raw ? children : <div className="profile-grid">{children}</div>}
    {footer}
  </div>
);

/** 只读统计板块的编辑按钮：点击给出明确提示，保持「每板块右上角都有编辑入口」的一致性 */
const readOnlySectionAction = (canEdit?: boolean) =>
  canEdit ? (
    <Button
      size="small"
      type="primary"
      icon={<EditOutlined />}
      onClick={() => message.info('该板块为系统统计数据，暂不支持手动编辑')}
    >
      编辑
    </Button>
  ) : null;

/** 板块右上角「编辑 / 保存 / 取消」按钮组（与参考图一致： hint 右侧朱砂按钮） */
const SectionAction = ({
  section,
  editing,
  canEdit,
  saving,
  onEdit,
  onSave,
  onCancel,
}: {
  section: EditSection;
  editing: boolean;
  canEdit: boolean;
  saving: boolean;
  onEdit: (s: EditSection) => void;
  onSave: () => void;
  onCancel: () => void;
}) => {
  if (!canEdit) return null;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }} data-testid={`section-action-${section}`}>
      {editing ? (
        <>
          <Button size="small" type="primary" loading={saving} icon={<SaveOutlined />} onClick={onSave}>
            保存
          </Button>
          <Button size="small" icon={<CloseOutlined />} onClick={onCancel}>
            取消
          </Button>
        </>
      ) : (
        <Button size="small" type="primary" icon={<EditOutlined />} onClick={() => onEdit(section)}>
          编辑
        </Button>
      )}
    </span>
  );
};

const Field = ({
  label, value, fieldKey, fieldIndex,
}: {
  label: string;
  value: React.ReactNode;
  /** 共享「身份认证资料」模块的字段顺序断言钩子（不改变布局） */
  fieldKey?: string;
  fieldIndex?: number;
}) => (
  <div className="pfield" data-field-key={fieldKey} data-field-index={fieldIndex}>
    <span className="pf-label">{label}</span>
    <span className="pf-val">{value ?? '—'}</span>
  </div>
);

const EditableField = ({
  label,
  fieldKey,
  profile,
  editing,
  form,
  setForm,
  placeholder = '未填写',
  empty,
}: {
  label: string;
  fieldKey: EditableKey;
  profile: Profile;
  editing: boolean;
  form: Partial<Record<EditableKey, string | null>>;
  setForm: React.Dispatch<React.SetStateAction<Partial<Record<EditableKey, string | null>>>>;
  placeholder?: string;
  /** 查看态空值展示：默认「待完善」徽章（与 web 端 ValueOrPending 同口径） */
  empty?: React.ReactNode;
}) => {
  const value = (editing ? form[fieldKey] : (profile as any)[fieldKey]) ?? '';
  if (!editing) {
    const display = (profile as any)[fieldKey];
    return (
      <Field
        label={label}
        value={display || empty || <StatusTag type="warn">待完善</StatusTag>}
      />
    );
  }

  if (fieldKey === 'locale') {
    return (
      <div className="pfield">
        <span className="pf-label">{label}</span>
        <Select
          size="small"
          style={{ width: '100%' }}
          value={(form.locale ?? 'zh-CN') as string}
          onChange={(v) => setForm((f) => ({ ...f, locale: v }))}
          options={SUPPORTED_LANGS.map((l) => ({ value: l.key, label: l.label }))}
        />
      </div>
    );
  }

  // 2026-11-17：个人简介为长文本，接入带 AI 润色的标准模块（onChange 事件签名在此适配）
  if (fieldKey === 'bio') {
    return (
      <div className="pfield">
        <span className="pf-label">{label}</span>
        <LongTextArea
          rows={3}
          maxLength={500}
          value={value as string}
          onChange={(e) => setForm((f) => ({ ...f, [fieldKey]: e.target.value }))}
          placeholder={placeholder}
          aiScene="note"
        />
      </div>
    );
  }

  return (
    <div className="pfield">
      <span className="pf-label">{label}</span>
      <Input
        size="small"
        value={value as string}
        onChange={(e) => setForm((f) => ({ ...f, [fieldKey]: e.target.value }))}
        placeholder={placeholder}
      />
    </div>
  );
};

const maskId = (id: string) => (id.length > 4 ? `${id.slice(0, 4)}********${id.slice(-4)}` : id);
