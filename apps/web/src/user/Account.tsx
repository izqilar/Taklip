/**
 * 账户详情（注册 / 预备会员完善资料的**唯一落点**）。
 *
 * 2026-11-10：独立「完善个人资料」页已下线。注册成功、403 引导、高风险材料引导
 * 一律落到本页；点击 Hero「编辑」后完成资料编辑与转正（POST /api/user/profile/complete）。
 *
 * 查看态严格按原型附件 1—6：
 *  - 附件 1/2：预备会员页内提示卡（正式会员不渲染）、Hero 头像即上传入口；
 *  - 附件 3：基础数据 用户 ID | 昵称 / 手机号 | 用户等级 / 电子邮箱 | 认证状态 / 个人简介；
 *  - 附件 4：身份认证资料 人像面 | 国徽面 / 姓名 | 性别 / 民族 | 身份证号 / 出生日期 | 住址 /
 *    有效期至 | 长期有效（2026-11-14「身份证号 ↔ 出生日期」互换；板块已抽取为共享标准模块
 *    `@h5design/qualification-ui/IdentityMaterialPanel`，字段顺序 / 联动 / 回填 / 校验 / 提示唯一真源）；
 *  - 附件 5：账号安全 登录密码 | 微信 / 支付宝 | QQ；
 *  - 附件 6：归属与作用域 系统角色 | 所在省/市/区域 / 数据作用域 | 登录层级。
 * 编辑态不受附件约束：沿用 GenderSelect / RegionCascadeSelect / CertPhotoArea 等原有控件，
 * 追加转正必填但查看态未列出的字段与「识别并填充」。
 *
 * 数据：GET /api/user/dashboard（profile + 资产）、GET /api/user/member-state（转正缺项）；
 * 保存：POST /api/user/profile/complete（暂存 + 转正判定 + 乐观锁）；
 * 头像：POST /api/assets/upload → PATCH /api/auth/me，独立于编辑态立即生效。
 */
import { useEffect, useRef, useState, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  api,
  type CompleteProfilePayload,
  type MemberStateSummary,
  type OcrRecognizedFields,
} from '@/api/client';
import { useAuthStore } from '@/store/authStore';
import {
  PageHead, Panel, StatusBadge, LoadingDots, tierKeyOf, formatCents,
  cleanCode, maskPhone, ContribTierBadge, ContribTierCard,
} from './shared';
import {
  CertPhotoArea, GenderSelect, RegionCascadeSelect,
  NationCombobox, BirthDatePicker, matchNation,
  regionLabel, useGenderLabel, useMemberText, useRegionOptions,
} from './profileFields';
import { AvatarCropperDialog } from './AvatarCropperDialog';
// 2026-11-14：「身份认证资料」已抽取为共享标准模块（规则内核 + 联动控制器 + 面板 + 提示条）。
// 本页只保留视觉控件适配，字段顺序 / 联动 / 回填 / 校验 / 提示一律不再自己实现。
import {
  normalizeIdCardInput,
  isValidIdCard as isValidIdCardCore,
  type IdentityCertState,
  type IdentityCertFieldKey,
} from '@h5design/qualification';
import {
  IdentityMaterialPanel,
  useIdentityCertLinkage,
  type IdentityCertFieldSpec,
  type IdentityMaterialValues,
} from '@h5design/qualification-ui';
// 2026-11-17：个人简介接入带 AI 润色的长文本标准化模块（onChange 签名与 set('bio') 同构）
import { LongTextInput } from '@h5design/long-text';

/* ───────── 校验（与服务端同口径；前端只做即时提示，服务端仍二次校验） ───────── */

/** 手机号：大陆 11 位、1 开头 */
export const isPhone = (v?: string | null) => !!v && /^1[3-9]\d{9}$/.test(v.trim());

/** 邮箱：宽松通用格式 */
export const isEmail = (v?: string | null) => !!v && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());

/** 大陆二代身份证号：18 位 + GB 11643-1999 mod 11-2 校验位验真（唯一真源在共享规则内核） */
export const isValidIdCard = isValidIdCardCore;

/** 身份证号脱敏：保留前 4 与后 4，中间以 * 填充 */
export function maskIdCard(id?: string | null) {
  const v = (id ?? '').trim();
  if (!v) return '—';
  if (v.length <= 8) return v.slice(0, 2) + '*'.repeat(Math.max(v.length - 2, 1));
  return v.slice(0, 4) + '*'.repeat(v.length - 8) + v.slice(-4);
}

/** 附件 1 预备会员提示卡正文（2026-11-10 二次收口：产品给定原文，不得改写；本卡不是页面底部浮动条） */
const PRE_ACTIVE_NOTICE =
  '你当前处于预备会员状态，无权使用部分功能和服务，请尽快完善个人资料，成为正式会员。转正还需补齐：电子邮箱、身份认证资料、归属与作用域（所在城市、经营 / 通讯地址）等内容';

/* ───────── 编辑表单真源 ───────── */

const FORM_KEYS = [
  'nickname', 'realName', 'bio', 'gender', 'email',
  'idCard', 'idCardFront', 'idCardBack', 'nation', 'idCardBirthDate', 'idCardAddress',
  'idCardExpire', 'regionId', 'contactAddress',
] as const;
type FormKey = (typeof FORM_KEYS)[number];
type FormState = Record<FormKey, string>;

/** 账户详情可编辑板块：账号板块之上，基础数据 / 身份认证 / 归属作用域 / 账号安全 / 会员与资产 / 贡献等级 各自独立编辑 */
type EditSection = 'basis' | 'identity' | 'scope' | 'security' | 'vip' | 'contribution';

/** dashboard.profile 与 store.user 双向兜底：任一侧刷新后都能完整回填编辑表单 */
function formFromProfile(prof: any, user: any): FormState {
  return {
    nickname: prof?.nickname ?? user?.nickname ?? '',
    realName: prof?.realName ?? user?.realName ?? '',
    bio: prof?.bio ?? user?.bio ?? '',
    gender: prof?.gender ?? user?.gender ?? '',
    email: prof?.email ?? user?.email ?? '',
    idCard: prof?.idCard ?? '',
    idCardFront: prof?.idCardFront ?? '',
    idCardBack: prof?.idCardBack ?? '',
    nation: prof?.nation ?? '',
    idCardBirthDate: prof?.idCardBirthDate ?? '',
    idCardAddress: prof?.idCardAddress ?? '',
    // 2026-11-12：证件有效期与「长期有效」纳入同一份 User 表资料（不另建表）。
    // idCardExpire 走 FORM_KEYS 的 diff；idCardLongTerm 是 boolean，单独用 longTerm state 承载。
    idCardExpire: prof?.idCardExpire ?? '',
    regionId: prof?.regionId ?? '',
    contactAddress: prof?.contactAddress ?? user?.contactAddress ?? '',
  };
}

/* ───────── 开发态 OCR 演练样本（生产环境由真实适配器识别，前端不传该参数） ───────── */

const ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const ID_CHECKS = '10X98765432';
const idChecksum = (base17: string) =>
  ID_CHECKS[ID_WEIGHTS.reduce((sum, w, i) => sum + Number(base17[i]) * w, 0) % 11];
const DEMO_ID_BASE = '11010119900101123';
const DEMO_RECOGNIZED: OcrRecognizedFields = {
  name: '张三',
  gender: '男',
  nation: '汉',
  birthDate: '1990-01-01',
  idNumber: `${DEMO_ID_BASE}${idChecksum(DEMO_ID_BASE)}`,
  address: '北京市东城区建国门内大街 1 号',
};

/** 识别结果 → DB 编码：男/M→M，女/F→F */
function toGenderCode(v?: string) {
  const s = String(v ?? '').trim().toLowerCase();
  if (['男', 'm', 'male'].includes(s)) return 'M';
  if (['女', 'f', 'female'].includes(s)) return 'F';
  if (s === 'u' || s === '未知') return 'U';
  return '';
}

/** 识别结果 → 统一日期串：2026年1月5日 / 2026/1/5 → 2026-01-05 */
function toDateStr(v?: string) {
  const s = String(v ?? '').trim();
  const m = s.match(/^(\d{4})[年\-/.](\d{1,2})[月\-/.](\d{1,2})日?$/);
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : s;
}

/* ───────── UI 原语（模块作用域，避免重挂载导致头像/图片闪烁） ───────── */

/** 2 列网格单元格：标签在上、值在下；首列带行尾边框 */
const Cell = ({
  label, num, full, fieldKey, fieldIndex, children,
}: {
  label: string;
  num?: boolean;
  full?: boolean;
  /** 共享「身份认证资料」模块的字段顺序断言钩子（不改变布局） */
  fieldKey?: string;
  fieldIndex?: number;
  children: ReactNode;
}) => (
  <div
    data-field-key={fieldKey}
    data-field-index={fieldIndex}
    className={`flex min-w-0 flex-col gap-1 border-b border-[rgba(74,60,42,0.10)] px-4 py-[11px] odd:border-e odd:border-[rgba(74,60,42,0.10)] ${full ? 'col-span-2' : ''}`}
  >
    {label && <span className="text-[11.5px] font-bold uppercase tracking-[.3px] text-[#6e5f4a]">{label}</span>}
    <span
      className={`flex min-w-0 flex-wrap items-center gap-2 text-[13.5px] text-[#2a2118] ${num ? 'tabular-nums' : ''}`}
      style={num ? { fontFamily: "'Bahnschrift','DIN Alternate',Arial,system-ui,sans-serif" } : undefined}
    >
      {children}
    </span>
  </div>
);

const Field = ({ label, value, num }: { label: string; value: ReactNode; num?: boolean }) => (
  <Cell label={label} num={num}>{value || '—'}</Cell>
);

/** 板块右上角独立「编辑 / 保存 / 取消」按钮组（各板块互不干涉） */
function SectionAction({
  section, editing, saving, onEdit, onSave, onCancel, testId,
}: {
  section: EditSection;
  editing: boolean;
  saving: boolean;
  onEdit: (s: EditSection) => void;
  onSave: () => void;
  onCancel: () => void;
  testId?: string;
}) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-2" data-testid={`section-action-${section}`}>
      {editing ? (
        <>
          <button type="button" data-testid={testId || `section-save-${section}`} disabled={saving} onClick={onSave}
            className="rounded-lg bg-[#D24830] px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">
            {saving ? t('common:userCenter.loading') : t('common:userCenter.account.save')}
          </button>
          <button type="button" onClick={onCancel}
            className="rounded-lg border border-[rgba(74,60,42,0.16)] px-3 py-1.5 text-sm text-[#4c4236]">
            {t('common:button.cancel')}
          </button>
        </>
      ) : (
        <button type="button" data-testid={testId || `section-edit-${section}`} onClick={() => onEdit(section)}
          className="rounded-lg bg-[#D24830] px-3 py-1.5 text-sm font-medium text-white">
          {t('common:userCenter.account.edit')}
        </button>
      )}
    </span>
  );
}

/** 空值统一显示「待完善」徽章（附件 3 / 4） */
function ValueOrPending({ value, render }: { value?: string | null; render?: (v: string) => ReactNode }) {
  const { t } = useTranslation();
  if (!value) return <StatusBadge tone="warn">{t('common:userCenter.account.incomplete')}</StatusBadge>;
  return <>{render ? render(value) : value}</>;
}

/** 编辑态单元格输入框（附件不约束编辑态，沿用原有表单组件风格） */
const EditInput = ({
  value, onChange, placeholder, maxLength, error, testId, transform,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  maxLength?: number;
  error?: string;
  testId?: string;
  transform?: (v: string) => string;
}) => (
  <span className="grid w-full gap-1">
    <input
      value={value}
      maxLength={maxLength}
      data-testid={testId}
      placeholder={placeholder}
      onChange={(e) => onChange(transform ? transform(e.target.value) : e.target.value)}
      className={`w-full rounded-lg border px-3 py-1.5 text-[13.5px] outline-none ${
        error ? 'border-[#c02b33]' : 'border-[rgba(74,60,42,0.16)] focus:border-[#D24830]'
      }`}
    />
    {error && <span className="text-xs text-[#8f1d24]">{error}</span>}
  </span>
);

/** 通用表单弹窗（修改手机号 / 修改登录密码，保持原样） */
const FormModal = ({
  title, onClose, children, footer,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
}) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-[rgba(30,24,16,0.45)] p-4" onClick={onClose}>
      <div
        className="w-full max-w-md rounded-[14px] bg-[#fffefb] p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-[14.5px] font-semibold text-[#2a2118]">{title}</h3>
          <button type="button" onClick={onClose} className="text-[#6e5f4a] hover:text-[#4c4236]">✕</button>
        </div>
        <div className="grid gap-2.5">{children}</div>
        <div className="mt-4 flex justify-end gap-2">{footer}</div>
      </div>
    </div>
  );
};

/** 输入行：标签 + 输入框 + 行内错误提示 */
const Row = ({
  label, value, onChange, placeholder, type = 'text', error, maxLength, digitsOnly,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: 'text' | 'password';
  error?: string;
  maxLength?: number;
  digitsOnly?: boolean;
}) => (
  <label className="grid gap-1">
    <span className="text-[12.5px] text-[#6e5f4a]">{label}</span>
    <input
      type={type}
      value={value}
      maxLength={maxLength}
      placeholder={placeholder}
      onChange={(e) => onChange(digitsOnly ? e.target.value.replace(/\D/g, '') : e.target.value)}
      className={`w-full rounded-lg border px-3 py-2 text-[13.5px] outline-none ${
        error ? 'border-[#c02b33]' : 'border-[rgba(74,60,42,0.16)] focus:border-[#D24830]'
      }`}
    />
    {error && <span className="text-xs text-[#8f1d24]">{error}</span>}
  </label>
);

/**
 * 证件影像单元格（2026-11-12）：查看态与编辑态共用同一个 16:10 共享框，
 * 与「业务申请表单 · 主体资质材料」的证件框是同一个组件（单一真源）。
 *  - 正常态：只读，hover 仅「预览」（避免改了却不落库）；
 *  - 编辑态：hover「预览 / 替换 / 删除」三按钮，交互与表单完全一致。
 * 保留 StatusBadge（查看 / 编辑口径不变）与 data-testid 契约，历史验收脚本零改动。
 */
const CertCell = ({
  label, side, url, editing, onPreview, onUpload, onRemove, fieldKey, fieldIndex,
}: {
  label: string;
  side: 'front' | 'back';
  url?: string | null;
  editing: boolean;
  onPreview: (url: string) => void;
  onUpload: (file: File) => void;
  onRemove: () => void;
  fieldKey?: string;
  fieldIndex?: number;
}) => {
  const { t } = useTranslation();
  return (
    <Cell label={label} fieldKey={fieldKey} fieldIndex={fieldIndex}>
      <div style={{ width: '100%', maxWidth: 200 }}>
        <CertPhotoArea
          label={label}
          side={side}
          url={url ?? ''}
          variant="cell"
          readOnly={!editing}
          onPick={onUpload}
          onRemove={onRemove}
          onPreview={onPreview}
        />
      </div>
      <StatusBadge tone={url ? 'ok' : 'mut'}>
        {url ? t('common:userCenter.account.uploaded') : t('common:userCenter.account.notUploaded')}
      </StatusBadge>
    </Cell>
  );
};

/* ───────── 页面 ───────── */

export default function Account() {
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const memberState = useAuthStore((s) => s.memberState);
  const updateProfile = useAuthStore((s) => s.updateProfile);
  const refreshMemberState = useAuthStore((s) => s.refreshMemberState);
  const changePassword = useAuthStore((s) => s.changePassword);
  const [profile, setProfile] = useState<any>(null);
  const [membership, setMembership] = useState<MemberStateSummary | null>(null);
  const [loading, setLoading] = useState(true);
  /** 板块级编辑：一次只有一个板块进入编辑态，各板块编辑互不干涉 */
  const [editingSection, setEditingSection] = useState<EditSection | null>(null);
  const [saving, setSaving] = useState(false);
  const [recognizing, setRecognizing] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  /** 头像裁切：选择图片后先裁切，再上传 */
  const [cropperOpen, setCropperOpen] = useState(false);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [form, setForm] = useState<FormState>(() => formFromProfile(null, null));
  /** 「长期有效」是 boolean，不能塞进 Record<FormKey,string>，单独承载以免类型失真 */
  const [longTerm, setLongTerm] = useState(false);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [pwdOpen, setPwdOpen] = useState(false);
  const [phoneVal, setPhoneVal] = useState('');
  const [oldPwd, setOldPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  const avatarRef = useRef<HTMLInputElement>(null);
  const tr = useMemberText();
  const genderLabel = useGenderLabel();
  const regionOptions = useRegionOptions();

  /** 板块级编辑派生：仅当前板块字段可改，其它板块保持查看态（与 admin 四视角一致） */
  const basisEditing = editingSection === 'basis';
  const identityEditing = editingSection === 'identity';
  const scopeEditing = editingSection === 'scope';
  /** 板块右上角「编辑 / 保存 / 取消」入口；不可编辑板块（统计类）给只读提示 */
  const sectionAction = (section: EditSection) => (
    <SectionAction
      section={section}
      editing={editingSection === section}
      saving={saving}
      onEdit={startEdit}
      onSave={save}
      onCancel={cancelEdit}
    />
  );
  const readOnlySectionAction = (section: EditSection) => (
    <span data-testid={`section-action-${section}`}>
      <button
        type="button"
        onClick={() => setMsg({ text: t('common:userCenter.account.readonlySection', { defaultValue: '该板块为系统统计数据，暂不支持手动编辑' }), ok: true })}
        className="rounded-lg border border-[#D24830] px-3 py-1.5 text-sm font-medium text-[#D24830]"
      >
        {t('common:userCenter.account.edit')}
      </button>
    </span>
  );

  /* ───────── 身份认证资料：共享联动控制器（唯一行为出口） ───────── */
  /** 注意：hooks 必须早于下方 `if (loading && !profile) return`，故档案取值用可选链 */
  const linkProf = profile?.profile ?? {};
  const identityState: IdentityCertState = {
    idCard: form.idCard,
    idCardBirthDate: form.idCardBirthDate,
    idCardExpire: form.idCardExpire,
    idCardLongTerm: longTerm,
  };
  /** 共享控制器 → 本页表单：字符串三字段进 form，boolean 进独立 longTerm state */
  const patchIdentity = (next: IdentityCertState) => {
    setForm((f) => ({
      ...f,
      idCard: next.idCard,
      idCardBirthDate: next.idCardBirthDate,
      idCardExpire: next.idCardExpire,
    }));
    setLongTerm(next.idCardLongTerm);
  };
  const identityLinkage = useIdentityCertLinkage({
    state: identityState,
    baselineIdCard: linkProf.idCard ?? '',
    patch: patchIdentity,
  });

  const reload = () =>
    api.get<any>('/api/user/dashboard').then((d) => setProfile(d)).catch(() => undefined);

  const reloadMembership = () =>
    api.getMemberState().then((m) => setMembership(m)).catch(() => undefined);

  useEffect(() => {
    api.get<any>('/api/user/dashboard')
      .then((d) => setProfile(d))
      .catch(() => setProfile(null))
      .finally(() => setLoading(false));
    void reloadMembership();
  }, []);

  // 高风险功能 403 携带 #identity-material 锚点进入：自动展开编辑态并滚动到身份认证资料。
  useEffect(() => {
    if (location.hash !== '#identity-material' || !profile) return;
    setForm(formFromProfile(profile?.profile ?? {}, user));
    setLongTerm(!!profile?.profile?.idCardLongTerm);
    identityLinkage.clear();
    setEditingSection('identity');
    const timer = window.setTimeout(() => {
      document.getElementById('identity-material')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.hash, profile]);

  if (loading && !profile) return <LoadingDots />;

  const p = profile ?? {};
  // 🔴 派生字段层级兼容（2026-11-26）：/api/user/dashboard 把 regionNamePath / superiorOrg
  //    放在响应顶层（与 /auth/me、/admin/users/:id 一致），而非嵌套在 profile 内。
  //    旧写法 prof = p.profile 会丢失这两个字段，导致「所属主管部门」永远显示「—」。
  //    合并顶层派生字段到 prof，同时保留嵌套写法兼容（老数据 / 抽屉复用不空）。
  const prof = {
    ...(p.profile ?? {}),
    regionNamePath: p.regionNamePath ?? p.profile?.regionNamePath ?? null,
    superiorOrg: p.superiorOrg ?? p.profile?.superiorOrg ?? null,
  };
  const name = prof.nickname || prof.realName || prof.phone || user?.nickname || user?.realName || user?.phone || '—';
  const role = user?.role ?? 'USER';
  const roleLabel = t(`common:role.${role}`);
  const ownTier =
    role === 'SERVICE_PROVIDER'
      ? { role: 'provider' as const, tier: prof.providerTier ?? 0, score: prof.tierScore ?? 0, updatedAt: prof.tierUpdatedAt ?? null }
      : role === 'AGENT'
        ? { role: 'agent' as const, tier: prof.agentTier ?? 0, score: prof.tierScore ?? 0, updatedAt: prof.tierUpdatedAt ?? null }
        : null;
  const vipTier = tierKeyOf(prof.vipLevel);
  // 🔴 完整区域路径优先（2026-11-26）：服务端按 regionPath 下发 regionNamePath（省 / 市 / 区），
  //    不再只显示辖区名；逐级回退到本地树 / 服务端 regionName，保证老数据与竞态不空。
  const regionName = prof.regionNamePath || regionLabel(regionOptions, prof.regionId, prof.regionName) || '未设置';
  // 「所属主管部门」按 region 自动匹配（辖区用户→服务商 / 城市服务商→代理商）；
  // 2026-11-26：代理商的平台主管部门统一为「庆柬云文化传媒有限公司」（不再显示「管理总台」）；
  // 管理员无上级组织 → 管理总台；未匹配到 → 「—」。
  const superiorText: string = prof.superiorOrg?.name
    ? `${prof.superiorOrg.name}（${prof.superiorOrg.role === 'SERVICE_PROVIDER' ? '服务商' : '代理商'}）`
    : role === 'AGENT'
      ? '庆柬云文化传媒有限公司'
      : role === 'ADMIN'
        ? '管理总台'
        : '—';
  const fullId = cleanCode(prof.id);
  const abnormal = prof.status === 'DISABLED' || user?.status === 'DISABLED';
  const phoneText = abnormal ? maskPhone(prof.phone) : prof.phone || '—';
  const isPreActive = (membership?.memberState ?? memberState ?? 1) === 0;
  // 证件号行内错误由共享控制器统一给出（仅本次编辑真的改号且不合法时提示）
  const emailInvalid = !!form.email && !isEmail(form.email);
  const set = (k: FormKey) => (v: string) => setForm((f) => ({ ...f, [k]: v }));

  const startEdit = (section: EditSection = 'basis') => {
    setMsg(null);
    identityLinkage.clear();
    setForm(formFromProfile(prof, user));
    setLongTerm(!!prof.idCardLongTerm);
    setEditingSection(section);
  };

  const cancelEdit = () => {
    identityLinkage.clear();
    setEditingSection(null);
    setMsg(null);
  };

  /** 附件 2：Hero 头像即上传入口，独立于编辑态，避免「编辑未保存」丢图。
   *  2026-11-10：选择图片后先进入裁切弹窗，确认裁剪区域后再上传（与运营端同链路）。 */
  const onAvatarPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setMsg({ text: t('common:member.imageOnly', { defaultValue: '请选择图片文件' }), ok: false });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setAvatarPreview(reader.result as string);
      setCropperOpen(true);
    };
    reader.readAsDataURL(file);
  };

  /** 裁切确认：上传裁剪后的 Blob（包装为 File 保留文件名）→ 立即生效 */
  const onAvatarCropped = async (blob: Blob) => {
    setCropperOpen(false);
    setAvatarPreview(null);
    setAvatarBusy(true);
    try {
      const file = new File([blob], 'avatar.png', { type: 'image/png' });
      const asset = await api.uploadAsset(file);
      const ok = await updateProfile({ avatar: asset.url });
      if (!ok) throw new Error('avatar update failed');
      await reload();
      setMsg({ text: t('common:member.avatarUpdated', { defaultValue: '头像已更新' }), ok: true });
    } catch {
      setMsg({ text: t('common:member.avatarUploadFailed', { defaultValue: '头像上传失败，请重试' }), ok: false });
    } finally {
      setAvatarBusy(false);
    }
  };

  const uploadCert = async (file: File, key: 'idCardFront' | 'idCardBack') => {
    try {
      const asset = await api.uploadAsset(file);
      setForm((f) => ({ ...f, [key]: asset.url }));
      setMsg({ text: t('common:userCenter.account.imageSelected'), ok: true });
    } catch {
      setMsg({ text: t('common:userCenter.account.uploadFailed'), ok: false });
    }
  };

  /** 删除影像写空串：保存后 DB 与查看态同步清空 */
  const removeCert = (key: 'idCardFront' | 'idCardBack') => setForm((f) => ({ ...f, [key]: '' }));

  /** 编辑态「识别并填充」：一次材料合法性校验，识别结果只填空字段，用户确认后点保存才落库 */
  const recognize = async () => {
    setMsg(null);
    if (!form.idCardFront || !form.idCardBack) {
      setMsg({ text: t('common:member.needBothSides', { defaultValue: '请先上传身份证人像面与国徽面照片' }), ok: false });
      return;
    }
    const declared = [form.realName, form.gender, form.nation, form.idCardBirthDate, form.idCard, form.idCardAddress]
      .some((v) => !!v?.trim());
    setRecognizing(true);
    try {
      const res = await api.verifyIdentityMaterial({
        frontKey: form.idCardFront,
        backKey: form.idCardBack,
        realName: form.realName || undefined,
        idCard: form.idCard || undefined,
        gender: form.gender || undefined,
        nation: form.nation || undefined,
        birthDate: form.idCardBirthDate || undefined,
        address: form.idCardAddress || undefined,
        // 仅开发态、且六字段全空时给出演练识别值；生产一律由服务端真实 OCR 返回结果。
        ...(import.meta.env.DEV && !declared ? { recognized: DEMO_RECOGNIZED } : {}),
      });
      if (res.status === 'VERIFIED' && res.recognized) {
        const r = res.recognized;
        // 非联动字段照旧只填空值；证件号 / 出生日期改由共享控制器接管，
        // 保证「识别并填充」与手动输入走完全相同的联动、回填与校验链路。
        setForm((f) => ({
          ...f,
          realName: f.realName || r.name || '',
          gender: f.gender || toGenderCode(r.gender),
          nation: f.nation || matchNation(r.nation) || '',
          idCardAddress: f.idCardAddress || r.address || '',
        }));
        const recognizedId = (r.idNumber || '').toUpperCase();
        const recognizedBirth = toDateStr(r.birthDate);
        if (!form.idCard && recognizedId) {
          identityLinkage.applyRecognized({ idCard: recognizedId });
        } else if (!form.idCardBirthDate && recognizedBirth) {
          identityLinkage.applyRecognized({ birthDate: recognizedBirth });
        }
        setMsg({ text: t('common:member.recognizeSuccess', { defaultValue: '识别成功，已填充到表单，请确认后点击「保存」' }), ok: true });
      } else {
        setMsg({ text: res.message, ok: false });
      }
      await reload();
      await reloadMembership();
    } catch {
      setMsg({ text: t('common:member.verifyFailed', { defaultValue: '材料校验请求失败，请重试' }), ok: false });
    } finally {
      setRecognizing(false);
    }
  };

  /** 编辑态保存 = 原「完善个人资料」转正管线（暂存 → 按角色计算缺项 → 乐观锁转正） */
  const save = async () => {
    setMsg(null);
    if (!form.nickname.trim()) {
      setMsg({ text: t('common:userCenter.account.nicknameRequired'), ok: false });
      return;
    }
    if (identityLinkage.idCardError) {
      // 提示文案与运营端四视角同源（共享规则内核），不再各写一份
      setMsg({ text: identityLinkage.idCardError, ok: false });
      return;
    }
    if (emailInvalid) {
      setMsg({ text: t('common:userCenter.account.invalidEmail'), ok: false });
      return;
    }
    const payload: CompleteProfilePayload = {};
    const src = formFromProfile(prof, user);
    FORM_KEYS.forEach((k) => {
      const v = (form[k] ?? '').trim();
      // 所在地是转正必填，不允许用空串清空；性别 / 证件号 / 影像 / 识别字段均可清空。
      if (!v && k === 'regionId') return;
      if (v !== (src[k] ?? '')) (payload as Record<string, string>)[k] = v;
    });
    // 「长期有效」是 boolean，不走 FORM_KEYS 的字符串 diff；仅在相对原值变化时提交，
    // 避免每次保存都触发服务端「证件材料变更 → 撤销 identityMaterialVerified」的无谓复核。
    if (longTerm !== !!prof.idCardLongTerm) payload.idCardLongTerm = longTerm;
    setSaving(true);
    try {
      const res = await api.completeProfile(payload);
      await reload();
      await reloadMembership();
      if (res.activated) {
        await refreshMemberState();
        setEditingSection(null);
        setMsg({ text: t('common:member.activatedTitle', { defaultValue: '已转为正式会员，平台功能已开放' }), ok: true });
        const next = sessionStorage.getItem('policy:next');
        if (next && !next.startsWith('/user/account')) {
          sessionStorage.removeItem('policy:next');
          navigate(next);
        }
        return;
      }
      const details = [
        ...res.errors.map((e) => e.message),
        ...(res.missing.length
          ? [`${t('common:member.missingTitle', { defaultValue: '转正还需补：' })}${res.missing.map((m) => m.label).join('；')}`]
          : []),
      ];
      setMsg({ text: details.length ? `${res.message} ${details.join('；')}` : res.message, ok: res.errors.length === 0 });
      // 正式会员二次编辑保存成功（无错误、无转正缺项）也必须退出编辑态；
      // 有 errors / missing 时保持编辑态，方便用户继续补齐，避免丢失未提交内容。
      if (res.errors.length === 0 && res.missing.length === 0) setEditingSection(null);
    } catch {
      setMsg({ text: t('common:member.saveFailed', { defaultValue: '保存失败，请稍后重试' }), ok: false });
    } finally {
      setSaving(false);
    }
  };

  const submitPhone = async () => {
    setMsg(null);
    if (!isPhone(phoneVal)) {
      setMsg({ text: t('common:userCenter.account.invalidPhone'), ok: false });
      return;
    }
    setSaving(true);
    try {
      await api.updateProfile({ phone: phoneVal.trim() });
      await reload();
      setPhoneOpen(false);
      setPhoneVal('');
      setMsg({ text: t('common:userCenter.account.phoneUpdated'), ok: true });
    } catch {
      setMsg({ text: t('common:userCenter.account.phoneUpdateFailed'), ok: false });
    } finally {
      setSaving(false);
    }
  };

  const submitPassword = async () => {
    setMsg(null);
    if (!oldPwd) return setMsg({ text: t('common:userCenter.account.oldPasswordRequired'), ok: false });
    if (newPwd.length < 6) return setMsg({ text: t('common:userCenter.account.pwdTooShort'), ok: false });
    if (newPwd !== confirmPwd) return setMsg({ text: t('common:userCenter.account.pwdMismatch'), ok: false });
    setSaving(true);
    const ok = await changePassword(oldPwd, newPwd);
    setSaving(false);
    if (!ok) return setMsg({ text: t('common:userCenter.account.pwdFailed'), ok: false });
    setPwdOpen(false);
    setOldPwd(''); setNewPwd(''); setConfirmPwd('');
    setMsg({ text: t('common:userCenter.account.pwdSuccess'), ok: true });
  };

  // 附件 5 顺序：登录密码 | 微信、支付宝 | QQ
  const thirdParty = [
    { key: 'wechat', label: t('common:userCenter.account.wechat'), bound: !!user?.wxOpenid },
    { key: 'alipay', label: t('common:userCenter.account.alipay'), bound: false },
    { key: 'qq', label: t('common:userCenter.account.qq'), bound: false },
  ];

  // 星标数量严格对应等级数据：普通用户=0★、银卡=1★、金卡=2★、黑金=3★（vipLevel 0..3）。
  const starCount = Math.max(0, Math.min(3, prof.vipLevel ?? 0));

  /* ───────── 身份认证资料：共享标准模块的宿主视觉适配 ─────────
   * 字段顺序 / 联动 / 回填 / 校验 / 提示全部由共享模块驱动，本页只提供
   * Tailwind 风格的控件与外框（Cell），不再手写字段排列与 onChange 分支。 */
  const identityForm: IdentityMaterialValues = {
    idCardFront: form.idCardFront,
    idCardBack: form.idCardBack,
    realName: form.realName,
    gender: form.gender,
    nation: form.nation,
    idCard: form.idCard,
    idCardBirthDate: form.idCardBirthDate,
    idCardAddress: form.idCardAddress,
    idCardExpire: form.idCardExpire,
    idCardLongTerm: longTerm,
  };
  const identityView: IdentityMaterialValues = {
    idCardFront: prof.idCardFront ?? '',
    idCardBack: prof.idCardBack ?? '',
    realName: prof.realName ?? '',
    gender: prof.gender ?? '',
    nation: prof.nation ?? '',
    idCard: prof.idCard ?? '',
    idCardBirthDate: prof.idCardBirthDate ?? '',
    idCardAddress: prof.idCardAddress ?? '',
    idCardExpire: prof.idCardExpire ?? '',
    idCardLongTerm: !!prof.idCardLongTerm,
  };
  const identityLabels: Partial<Record<IdentityCertFieldKey, string>> = {
    idCardFront: t('common:userCenter.account.idCardFront'),
    idCardBack: t('common:userCenter.account.idCardBack'),
    realName: t('common:userCenter.account.name'),
    gender: t('common:userCenter.account.gender', { defaultValue: '性别' }),
    nation: t('common:userCenter.account.nation', { defaultValue: '民族' }),
    idCard: t('common:userCenter.account.idCard'),
    idCardBirthDate: t('common:userCenter.account.birthDate', { defaultValue: '出生日期' }),
    idCardAddress: t('common:userCenter.account.idAddress', { defaultValue: '住址' }),
    idCardExpire: t('common:userCenter.account.certExpire', { defaultValue: '有效期至' }),
    idCardLongTerm: t('common:userCenter.account.longTerm', { defaultValue: '长期有效' }),
  };
  const onIdentityPlainEdit = (key: IdentityCertFieldKey, v: string) => {
    if (key === 'realName' || key === 'gender' || key === 'nation' || key === 'idCardAddress') {
      set((key as FormKey))(v);
    }
  };
  const renderIdentityField = (spec: IdentityCertFieldSpec): ReactNode => {
    const cell = (children: ReactNode) => (
      <Cell label={spec.label} fieldKey={spec.key} fieldIndex={spec.index}>{children}</Cell>
    );
    const ed = spec.editing;
    switch (spec.key) {
      case 'idCardFront':
      case 'idCardBack': {
        const k = spec.key;
        const side = k === 'idCardFront' ? 'front' : 'back';
        return (
          <CertCell
            label={spec.label}
            side={side}
            url={spec.url}
            editing={ed}
            onPreview={setPreview}
            onUpload={(file) => uploadCert(file, k)}
            onRemove={() => removeCert(k)}
            fieldKey={spec.key}
            fieldIndex={spec.index}
          />
        );
      }
      case 'realName':
        return ed
          ? cell(<EditInput value={spec.value} onChange={(v) => spec.onEdit(v)} testId="account-realName" />)
          : cell(<ValueOrPending value={prof.realName} />);
      case 'gender':
        return ed
          ? cell(<GenderSelect variant="account" value={spec.value} onChange={(v) => spec.onEdit(v)} />)
          : cell(<ValueOrPending value={prof.gender} render={(v) => <>{genderLabel(v)}</>} />);
      case 'nation':
        return ed
          ? cell(<NationCombobox value={spec.value} onChange={(v) => spec.onEdit(v)} variant="account" />)
          : cell(<ValueOrPending value={prof.nation} />);
      case 'idCard':
        return ed
          ? cell(
              <EditInput
                value={spec.value}
                onChange={(v) => spec.onEdit(v)}
                maxLength={18}
                transform={normalizeIdCardInput}
                error={spec.error}
                testId="account-idCard"
              />,
            )
          : cell(<ValueOrPending value={prof.idCard} render={(v) => <>{maskIdCard(v)}</>} />);
      case 'idCardBirthDate':
        return ed
          ? cell(<BirthDatePicker value={spec.value} onChange={(v) => spec.onEdit(v)} variant="account" />)
          : cell(<ValueOrPending value={prof.idCardBirthDate} />);
      case 'idCardAddress':
        return ed
          ? cell(<EditInput value={spec.value} onChange={(v) => spec.onEdit(v)} testId="account-address" />)
          : cell(<ValueOrPending value={prof.idCardAddress} />);
      case 'idCardExpire':
        return ed
          ? cell(
              <input
                type="date"
                value={spec.value}
                disabled={spec.disabled}
                onChange={(e) => spec.onEdit(e.target.value)}
                data-testid="account-cert-expire"
                aria-label={spec.label}
                className="w-full rounded-lg border border-[rgba(74,60,42,0.16)] px-3 py-2 text-[13.5px] outline-none focus:border-[#D24830] disabled:bg-[#f5f1ea] disabled:text-[#8a7a64]"
              />,
            )
          : cell(
              <ValueOrPending
                value={prof.idCardLongTerm
                  ? t('common:userCenter.account.longTerm', { defaultValue: '长期有效' })
                  : prof.idCardExpire}
              />,
            );
      case 'idCardLongTerm':
        return ed
          ? cell(
              <label className="inline-flex items-center gap-2 py-2 text-[13.5px] text-[#2a2118]">
                <input
                  type="checkbox"
                  checked={spec.checked}
                  onChange={(e) => spec.onEdit(e.target.checked)}
                  data-testid="account-cert-longterm"
                  aria-label={spec.label}
                  className="h-4 w-4 accent-[#D24830]"
                />
                <span>{spec.label}</span>
              </label>,
            )
          : cell(
              <ValueOrPending
                value={prof.idCardLongTerm
                  ? t('common:userCenter.account.yes', { defaultValue: '是' })
                  : t('common:userCenter.account.no', { defaultValue: '否' })}
              />,
            );
      default:
        return null;
    }
  };

  return (
    <div className="space-y-4">
      <PageHead
        title={t('common:userCenter.account.title')}
        sub={t('common:userCenter.account.subtitle')}
        chip={<StatusBadge tone="accent">{roleLabel}</StatusBadge>}
      />

      {/* 附件 1：预备会员页内提示卡（正式会员 = 附件 2，不渲染）；非页面底部浮动条。
          2026-11-10 二次收口：整卡只有一段产品原文，不再渲染独立标题行 / 动态补齐清单，
          其余页面文案（403 弹窗、各板块 title / hint / 字段标签）保持不变。 */}
      {isPreActive && (
        <div
          data-testid="preactive-notice"
          style={{
            background: '#FFF7EF', border: '1px solid #E8C9A8', borderRadius: 10,
            padding: '14px 18px', boxSizing: 'border-box',
          }}
        >
          <div style={{ fontSize: 13, lineHeight: 1.7, color: '#4c4236' }}>
            {t('common:member.accountNotice', { defaultValue: PRE_ACTIVE_NOTICE })}
          </div>
        </div>
      )}

      {/* Hero（账号板块）：头像点击上传 + 昵称 / 用户等级 / 认证状态 + ID；
          🔴 用户等级系统自动计算、用户无权修改；手机号 / 注册时间已移出本板块 */}
      <Panel>
        <div className="flex flex-wrap items-center gap-4 px-5 py-[18px]">
          <button
            type="button"
            data-testid="avatar-upload"
            disabled={avatarBusy}
            title={t('common:member.avatarUpload', { defaultValue: '点击头像上传或更换个人头像' })}
            onClick={() => avatarRef.current?.click()}
            className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-full p-0 text-2xl font-bold text-white"
            style={{ background: 'linear-gradient(135deg,#D24830,#B23A22)', border: 'none', cursor: avatarBusy ? 'progress' : 'pointer' }}
          >
            {user?.avatar
              ? <img src={user.avatar} alt="" className="h-16 w-16 rounded-full object-cover" />
              : (name ?? 'U').slice(0, 1)}
          </button>
          <input ref={avatarRef} type="file" accept="image/*" data-testid="avatar-file-input" onChange={onAvatarPick} style={{ display: 'none' }} />
          <AvatarCropperDialog
            open={cropperOpen}
            imageSrc={avatarPreview}
            onCancel={() => {
              setCropperOpen(false);
              setAvatarPreview(null);
            }}
            onCropped={onAvatarCropped}
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-[18px] font-semibold text-[#2a2118]">{name}</span>
              {/* 🔴 用户等级（系统按等级规则自动计算，用户无权修改）集成到账号板块 */}
              <span data-testid="hero-vip-level">
                <StatusBadge tone={(prof.vipLevel ?? 0) >= 1 ? 'accent' : 'warn'}>{vipTier}</StatusBadge>
                {!!starCount && (
                  <span style={{ color: '#EAB308', fontSize: 14, letterSpacing: 1 }} aria-label={`${starCount}星`}>
                    {'★'.repeat(starCount)}
                  </span>
                )}
              </span>
              <span data-testid="hero-member-state">
                <StatusBadge tone={isPreActive ? 'warn' : 'ok'}>
                  {t(`common:member.${isPreActive ? 'preActive' : 'active'}`, {
                    defaultValue: isPreActive ? '预备会员' : '正式会员',
                  })}
                </StatusBadge>
              </span>
              {ownTier && <ContribTierBadge role={ownTier.role} tier={ownTier.tier} score={ownTier.score} showScore />}
            </div>
            {/* 🔴 账号板块仅保留 ID */}
            <div className="mt-1 text-[12.5px] text-[#6e5f4a]" data-testid="hero-id">
              ID {fullId}
            </div>
          </div>
          {/* 🔴 账号信息板块不设「编辑」按钮（2026-11-26）：资料编辑统一由下方「基础数据」
              板块右上角的 SectionAction 进入；保存/取消同在该板块，无功能损失。 */}
          <div className="ms-auto shrink-0" style={{ width: 8 }} />
        </div>
        {msg && (
          <div data-testid="account-message" className={`border-t border-[rgba(74,60,42,0.08)] px-5 py-2 text-xs ${msg.ok ? 'text-emerald-600' : 'text-[#8f1d24]'}`}>
            {msg.text}
          </div>
        )}
      </Panel>

      {/* 基础数据（8 格 4 行，与 admin 四视角一致）：
          用户 ID | 昵称 · 手机号 | 注册时间 · 电子邮箱 | 最后登录 · 个人简介 | 写操作权限
          🔴 用户等级 / 认证状态已集成到上方账号板块；原「账户状态」板块的注册时间 / 最后登录 /
          写操作权限并入本板块，账户状态标签并入「写操作权限」格。 */}
      <Panel title={t('common:userCenter.account.basisData')} hint={t('common:userCenter.account.basisHint', { defaultValue: '账号与身份标识信息' })} action={sectionAction('basis')}>
        <div className="grid grid-cols-2" data-testid="panel-basis">
          <Field label={t('common:userCenter.account.id')} value={fullId} num />
          <Cell label={t('common:userCenter.account.nickname')}>
            {basisEditing
              ? <EditInput value={form.nickname} onChange={set('nickname')} testId="account-nickname" />
              : <ValueOrPending value={prof.nickname} />}
          </Cell>
          <Cell label={t('common:userCenter.account.phone')}>
            {phoneText}
            {basisEditing && (
              <button type="button" onClick={() => setPhoneOpen(true)} className="text-[13px] text-[#D24830] hover:underline">
                {t('common:userCenter.account.changePhone')}
              </button>
            )}
          </Cell>
          <Field label={t('common:userCenter.account.registeredAt')} value={prof.createdAt ? new Date(prof.createdAt).toLocaleDateString('zh-CN') : '—'} />
          <Cell label={t('common:userCenter.account.email')}>
            {basisEditing
              ? <EditInput value={form.email} onChange={set('email')} placeholder={t('common:userCenter.account.email')} error={emailInvalid ? t('common:userCenter.account.invalidEmail') : undefined} testId="account-email" />
              : <ValueOrPending value={prof.email ?? user?.email} />}
          </Cell>
          <Field label={t('common:userCenter.account.lastLogin')} value={p.lastLoginAt ? new Date(p.lastLoginAt).toLocaleString('zh-CN', { hour12: false }) : '—'} />
          <Cell label={t('common:userCenter.account.bio', { defaultValue: '个人简介' })}>
            {basisEditing
              ? <LongTextInput
                  value={form.bio ?? ''}
                  onChange={set('bio')}
                  maxLength={500}
                  rows={3}
                  aiScene="note"
                  placeholder={t('common:userCenter.account.bio', { defaultValue: '个人简介' })}
                  textareaProps={{ 'data-testid': 'account-bio' } as TextareaHTMLAttributes<HTMLTextAreaElement>}
                />
              : (prof.bio || '—')}
          </Cell>
          {/* 写操作权限：本人资料可写；账户状态标签并入本格（原独立「账户状态」板块已合并） */}
          <Cell label={t('common:userCenter.account.writePerm')}>
            <StatusBadge tone="ok">{t('common:userCenter.account.selfWritable', { defaultValue: '本人可写' })}</StatusBadge>
            <span data-testid="basis-account-status">
              <StatusBadge tone={abnormal ? 'bad' : 'ok'}>
                {abnormal ? t('common:userCenter.account.statusDisabled') : t('common:userCenter.account.statusActive')}
              </StatusBadge>
            </span>
          </Cell>
        </div>
      </Panel>

      {/* 附件 4：身份认证资料 —— 2026-11-14 起由共享标准模块唯一渲染。
          字段顺序（身份证号 ↔ 出生日期已互换）、联动、回填、校验与提示在 web 与运营端四视角一致。 */}
      <div id="identity-material">
        <IdentityMaterialPanel
          linkage={identityLinkage}
          form={identityForm}
          view={identityView}
          editing={identityEditing}
          onPlainEdit={onIdentityPlainEdit}
          renderField={renderIdentityField}
          Panel={Panel}
          panelAction={sectionAction('identity')}
          panelTitle={t('common:userCenter.account.identityGroup')}
          panelHint={t('common:userCenter.account.identityHint')}
          labels={identityLabels}
          renderGrid={(children) => (
            <div className="grid grid-cols-2" data-testid="panel-identity" data-standard-panel="identity-material">
              {children}
            </div>
          )}
          footer={
            <>
              <button
                type="button"
                data-testid="account-recognize"
                disabled={recognizing || saving}
                onClick={recognize}
                className="rounded-lg bg-[#D24830] px-3 py-1.5 text-[13px] font-medium text-white disabled:opacity-50"
              >
                {recognizing
                  ? t('common:member.recognizing', { defaultValue: '识别中…' })
                  : t('common:member.recognize', { defaultValue: '识别并填充' })}
              </button>
              <span className="text-[12px] text-[#6e5f4a]">
                {t('common:member.recognizeHint', { defaultValue: '上传身份证正反面后可自动识别填充，或手动填写后与证件内容比对校验' })}
              </span>
            </>
          }
        />
      </div>

      {/* 附件 5：账号安全 —— 登录密码 | 微信 / 支付宝 | QQ（独立弹窗，无内联字段，编辑入口给只读提示） */}
      {/* 🔴 账号安全为只读板块（2026-11-26）：不设板块级「编辑」按钮；密码 / 第三方绑定走各自独立弹窗 */}
      <Panel title={t('common:userCenter.account.securityGroup')} hint={t('common:userCenter.account.securityHint', { defaultValue: '登录密码 / 第三方账号' })}>
        <div className="grid grid-cols-2" data-testid="panel-security">
          <Cell label={t('common:userCenter.account.password')}>
            <span className="text-[#6e5f4a]">{t('common:userCenter.account.passwordMask')}</span>
            <button type="button" onClick={() => setPwdOpen(true)} className="text-[13px] text-[#D24830] hover:underline">
              {t('common:userCenter.account.changePassword')}
            </button>
          </Cell>
          {thirdParty.map((tp) => (
            <Cell key={tp.key} label={tp.label}>
              <StatusBadge tone={tp.bound ? 'ok' : 'mut'}>
                {tp.bound ? t('common:userCenter.account.bound') : t('common:userCenter.account.unbound')}
              </StatusBadge>
              <button
                type="button"
                onClick={() => setMsg({ text: t('common:userCenter.account.comingSoon'), ok: true })}
                className="text-[13px] text-[#D24830] hover:underline"
              >
                {tp.bound ? t('common:userCenter.account.unbind') : t('common:userCenter.account.bind')}
              </button>
            </Cell>
          ))}
        </div>
      </Panel>

      {/* 附件 6：归属与作用域 —— 系统角色 | 所在省 / 市 / 区域 / 数据作用域 | 登录层级。
          标签用新的 `regionCascade` 键，原 `region`（所在城市）文案在其它页面保持不变。 */}
      <Panel title={t('common:userCenter.account.scopeGroup')} hint={t('common:userCenter.account.scopeHint')} action={sectionAction('scope')}>
        <div className="grid grid-cols-2" data-testid="panel-scope">
          <Field label={t('common:userCenter.account.systemRole', { defaultValue: '角色类型' })} value={t('common:userCenter.account.customerUser', { defaultValue: '客户' })} />
          <Cell label={t('common:userCenter.account.regionCascade', { defaultValue: '所在省/市/区域' })}>
            {scopeEditing
              ? <RegionCascadeSelect variant="account" value={form.regionId} onChange={set('regionId')} fallbackName={regionName} />
              : regionName}
          </Cell>
          <Field label={t('common:userCenter.account.scope')} value={t('common:userCenter.account.selfScope', { defaultValue: '自身' })} />
          <Field label={t('common:userCenter.account.loginLevel', { defaultValue: '所属主管部门' })} value={superiorText} />
          {/* 「经营 / 通讯地址」在正常态与编辑态均可见（取消原查看态隐藏逻辑） */}
          <Cell label={tr('contactAddress', '经营 / 通讯地址')} full>
            {scopeEditing
              ? <EditInput value={form.contactAddress} onChange={set('contactAddress')} testId="account-contactAddress" />
              : <ValueOrPending value={prof.contactAddress} />}
          </Cell>
        </div>
      </Panel>

      {/* 🔴 原「账户状态」板块已合并进「基础数据」板块（注册时间 / 最后登录 / 写操作权限含账户状态标签） */}

      {/* 会员与资产（系统统计，只读） */}
      <Panel title={t('common:userCenter.account.vipGroup')} hint={t('common:userCenter.account.vipHint')}>
        <div className="grid grid-cols-2">
          <Field label={t('common:userCenter.account.vipLevel')} value={<StatusBadge tone={(prof.vipLevel ?? 0) >= 1 ? 'accent' : 'mut'}>{vipTier}</StatusBadge>} />
          <Field label={t('common:userCenter.account.points')} value={(p.points ?? 0).toLocaleString('zh-CN')} num />
          <Field label={t('common:userCenter.account.balance')} value={formatCents(p.balanceCents)} num />
          <Field label={t('common:userCenter.account.totalSpent')} value={formatCents(p.totalSpentCents)} num />
          <Field label={t('common:userCenter.account.activeOrders')} value={(p.activeOrders ?? 0).toLocaleString('zh-CN')} num />
          <Field label={t('common:userCenter.account.followingProviders')} value={(p.followingProviderCount ?? 0).toLocaleString('zh-CN')} num />
        </div>
      </Panel>

      {/* 贡献等级（保持原样） */}
      {ownTier && (
        <Panel title={t('common:tierUi.myContrib')} hint={t('common:tierUi.myContribHint', { defaultValue: '基于平台贡献分自动评定，随经营表现升降' })}>
          <ContribTierCard role={ownTier.role} tier={ownTier.tier} score={ownTier.score} updatedAt={ownTier.updatedAt} />
        </Panel>
      )}

      {/* 修改手机号（编辑态基础数据入口，保持原样） */}
      {phoneOpen && (
        <FormModal
          title={t('common:userCenter.account.changePhone')}
          onClose={() => setPhoneOpen(false)}
          footer={
            <>
              <button type="button" onClick={() => setPhoneOpen(false)} className="rounded-lg border border-[rgba(74,60,42,0.16)] px-4 py-1.5 text-sm text-[#4c4236]">
                {t('common:button.cancel')}
              </button>
              <button type="button" disabled={saving} onClick={submitPhone} className="rounded-lg bg-[#D24830] px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50">
                {t('common:userCenter.account.save')}
              </button>
            </>
          }
        >
          <div className="text-[12.5px] text-[#6e5f4a]">
            {t('common:userCenter.account.currentPhone')}：{phoneText}
          </div>
          <Row
            label={t('common:userCenter.account.newPhone')}
            value={phoneVal}
            onChange={setPhoneVal}
            maxLength={11}
            digitsOnly
            error={phoneVal && !isPhone(phoneVal) ? t('common:userCenter.account.invalidPhone') : undefined}
          />
        </FormModal>
      )}

      {/* 修改登录密码（保持原样） */}
      {pwdOpen && (
        <FormModal
          title={t('common:userCenter.account.changePassword')}
          onClose={() => setPwdOpen(false)}
          footer={
            <>
              <button type="button" onClick={() => setPwdOpen(false)} className="rounded-lg border border-[rgba(74,60,42,0.16)] px-4 py-1.5 text-sm text-[#4c4236]">
                {t('common:button.cancel')}
              </button>
              <button type="button" disabled={saving} onClick={submitPassword} className="rounded-lg bg-[#D24830] px-4 py-1.5 text-sm font-medium text-white disabled:opacity-50">
                {t('common:userCenter.account.save')}
              </button>
            </>
          }
        >
          <Row label={t('common:userCenter.account.oldPassword')} value={oldPwd} onChange={setOldPwd} type="password" />
          <Row label={t('common:userCenter.account.newPassword')} value={newPwd} onChange={setNewPwd} type="password" error={newPwd && newPwd.length < 6 ? t('common:userCenter.account.pwdTooShort') : undefined} />
          <Row label={t('common:userCenter.account.confirmPassword')} value={confirmPwd} onChange={setConfirmPwd} type="password" error={confirmPwd && confirmPwd !== newPwd ? t('common:userCenter.account.pwdMismatch') : undefined} />
        </FormModal>
      )}

      {/* 证件影像预览 */}
      {preview && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-[rgba(30,24,16,0.65)] p-6" onClick={() => setPreview(null)}>
          <img src={preview} alt="" className="max-h-[80vh] max-w-full rounded-lg" onClick={(e) => e.stopPropagation()} />
        </div>
      )}
    </div>
  );
}
