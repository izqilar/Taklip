/**
 * 「身份认证资料」标准化板块（唯一渲染出口）。
 *
 * web 端「账户详情」与运营端四视角「账户详情」都只调用本组件：
 *  - 字段集合 / 顺序 / 标签 / testId：由 `IDENTITY_CERT_FIELD_ORDER` 驱动，
 *    宿主不再手写顺序（2026-11-14「身份证号 ↔ 出生日期」互换一处生效）；
 *  - 联动 / 回填 / 校验：由 `useIdentityCertLinkage` 返回的控制器统一挂到 onEdit；
 *  - 提示：由 `IdentityCertNotice` 统一渲染，文案取自共享规则内核；
 *  - 视觉控件（web Tailwind Cell / 运营端 antd Input、DatePicker、CertPhotoBox）
 *    由宿主通过 `renderField` 适配，保证既有外观与测试钩子零回归。
 *
 * 全部新增样式内联，不依赖宿主 Tailwind 扫描 / antd 主题。
 */
import { Fragment, useEffect, useMemo, type ComponentType, type ReactNode } from 'react';
import {
  IDENTITY_CERT_FIELD_LABELS,
  IDENTITY_CERT_FIELD_ORDER,
  IDENTITY_CERT_FIELD_TESTIDS,
  type IdentityCertFieldKey,
} from '@h5design/qualification';
import { IdentityCertNotice } from './IdentityCertNotice';
import type { IdentityCertLinkage } from './useIdentityCertLinkage';

/** 板块 10 个字段的编辑态 / 查看态投影（字段名与 User 表一一对应） */
export interface IdentityMaterialValues {
  idCardFront: string;
  idCardBack: string;
  realName: string;
  gender: string;
  nation: string;
  idCard: string;
  idCardBirthDate: string;
  idCardAddress: string;
  idCardExpire: string;
  idCardLongTerm: boolean;
}

export interface IdentityCertFieldSpec {
  key: IdentityCertFieldKey;
  label: string;
  testId: string;
  /** 在板块中的序号（0 起），便于 E2E 断言字段顺序 */
  index: number;
  editing: boolean;
  readOnly: boolean;
  /** 编辑态字符串值 */
  value: string;
  /** 编辑态布尔值（仅 idCardLongTerm 使用） */
  checked: boolean;
  /** 有效期至在「长期有效」勾选时禁用 */
  disabled: boolean;
  /** 证件号行内错误（共享文案） */
  error?: string;
  /** 统一写回入口；证件四字段已挂接联动，其余字段走 onPlainEdit */
  onEdit: (v: string | boolean) => void;
  /** 查看态原始值（脱敏 / 待完善 / 是·否 由宿主决定） */
  viewValue: string;
  /** 证件影像 URL（编辑态取表单值、查看态取档案值） */
  url: string;
  onPickPhoto?: (file: File) => void;
  onRemovePhoto?: () => void;
  onPreviewPhoto?: (url: string) => void;
}

export interface IdentityMaterialPanelProps {
  linkage: IdentityCertLinkage;
  /** 编辑态值（宿主表单） */
  form: IdentityMaterialValues;
  /** 查看态值（唯一真源 profile / dashboard.profile） */
  view: IdentityMaterialValues;
  editing: boolean;
  readOnly?: boolean;
  /** 非联动字段（姓名 / 性别 / 民族 / 住址 / 证件影像）的写回适配器 */
  onPlainEdit: (key: IdentityCertFieldKey, v: string) => void;
  onPickPhoto?: (side: 'front' | 'back', file: File) => void;
  onRemovePhoto?: (side: 'front' | 'back') => void;
  onPreviewPhoto?: (url: string) => void;
  /**
   * 单个字段的完整渲染（宿主自己的控件 + 外框）。
   * 🔴 宿主必须把 `data-field-key={spec.key}` / `data-field-index={spec.index}`
   *    挂在字段根元素上：共享模块不包额外 div，避免破坏
   *    `.profile-grid > .pfield:nth-child(odd)` 与 web `odd:border-e` 的网格选择器。
   */
  renderField: (spec: IdentityCertFieldSpec) => ReactNode;
  /** 面板外壳（web / admin 各自的 Panel；签名为 title / hint / children，宽松类型兼容两端必填性差异） */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  Panel: ComponentType<any>;
  panelTitle?: string;
  panelHint?: string;
  /**
   * 板块右上角独立操作（账户详情各板块的「编辑 / 保存 / 取消」）。
   * 🔴 必须由共享面板原生透传，宿主不可通过内联 `Panel={(p)=>...}` 注入——
   *    内联组件类型每次渲染都变，会让 React 卸载重建整个面板子树，导致内部受控输入
   *    （民族 / 出生日期组合框）的下拉状态在 setForm 触发的重渲染后丢失。
   */
  panelAction?: ReactNode;
  /** 网格外壳；admin 的 Panel 自带 .profile-grid，故缺省为不包裹 */
  renderGrid?: (children: ReactNode) => ReactNode;
  labels?: Partial<Record<IdentityCertFieldKey, string>>;
  /** 编辑态附加工具行（web 的「识别并填充」） */
  footer?: ReactNode;
  /** 是否显示共享的「按身份证号重新计算」按钮 */
  showRecompute?: boolean;
}

const TOOLBAR_STYLE = {
  display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10,
  padding: '9px 14px', borderTop: '1px solid rgba(74,60,42,0.10)',
} as const;

const RECOMPUTE_STYLE = {
  border: '1px solid rgba(74,60,42,0.18)', background: '#fff', color: '#6e5f4a',
  borderRadius: 7, padding: '5px 10px', fontSize: 12, cursor: 'pointer',
} as const;

export function IdentityMaterialPanel({
  linkage,
  form,
  view,
  editing,
  readOnly = false,
  onPlainEdit,
  onPickPhoto,
  onRemovePhoto,
  onPreviewPhoto,
  renderField,
  Panel,
  panelTitle = '身份认证资料',
  panelHint = '实名认证与证件影像',
  panelAction,
  renderGrid = (children) => <>{children}</>,
  labels,
  footer,
  showRecompute = true,
}: IdentityMaterialPanelProps) {
  const active = editing && !readOnly;
  // 退出编辑 / 保存成功 / 取消编辑时清空联动提示与待回填定时器（五视角一致）。
  useEffect(() => {
    if (!active) linkage.clear();
  }, [active, linkage.clear]);
  const specs = useMemo<IdentityCertFieldSpec[]>(() => {
    const stringOf = (k: keyof IdentityMaterialValues, source: IdentityMaterialValues): string => {
      const v = source[k];
      return typeof v === 'string' ? v : '';
    };
    return IDENTITY_CERT_FIELD_ORDER.map((key, index) => {
      const isPhoto = key === 'idCardFront' || key === 'idCardBack';
      const side: 'front' | 'back' = key === 'idCardFront' ? 'front' : 'back';
      const onEdit = (v: string | boolean) => {
        switch (key) {
          case 'idCard': linkage.setIdCard(String(v)); break;
          case 'idCardBirthDate': linkage.setBirthDate(String(v)); break;
          case 'idCardExpire': linkage.setExpire(String(v)); break;
          case 'idCardLongTerm': linkage.setLongTerm(!!v); break;
          default: onPlainEdit(key, String(v)); break;
        }
      };
      return {
        key,
        index,
        label: labels?.[key] ?? IDENTITY_CERT_FIELD_LABELS[key],
        testId: IDENTITY_CERT_FIELD_TESTIDS[key],
        editing: active,
        readOnly,
        value: stringOf(key as keyof IdentityMaterialValues, form),
        checked: key === 'idCardLongTerm' ? (active ? form.idCardLongTerm : view.idCardLongTerm) : false,
        disabled: key === 'idCardExpire' && (active ? form.idCardLongTerm : view.idCardLongTerm),
        error: key === 'idCard' ? linkage.idCardError : undefined,
        onEdit,
        viewValue: stringOf(key as keyof IdentityMaterialValues, view),
        url: isPhoto ? (active ? stringOf(key as keyof IdentityMaterialValues, form) : stringOf(key as keyof IdentityMaterialValues, view)) : '',
        onPickPhoto: isPhoto && onPickPhoto ? (f) => onPickPhoto(side, f) : undefined,
        onRemovePhoto: isPhoto && onRemovePhoto ? () => onRemovePhoto(side) : undefined,
        onPreviewPhoto: isPhoto ? onPreviewPhoto : undefined,
      };
    });
  }, [linkage, form, view, active, readOnly, labels, onPlainEdit, onPickPhoto, onRemovePhoto, onPreviewPhoto]);

  return (
    <Panel title={panelTitle} hint={panelHint} action={panelAction}>
      {/* 字段必须作为网格的直接子节点：宿主 renderGrid 决定外壳，共享模块不插包裹层。 */}
      {renderGrid(specs.map((spec) => (
        <Fragment key={spec.key}>{renderField(spec)}</Fragment>
      )))}
      {active && (
        <div data-testid="identity-cert-toolbar" style={TOOLBAR_STYLE}>
          {showRecompute && (
            <button
              type="button"
              data-testid="identity-cert-recompute"
              onClick={linkage.recompute}
              style={RECOMPUTE_STYLE}
            >
              按身份证号重新计算
            </button>
          )}
          {footer}
        </div>
      )}
      <div style={{ padding: '0 12px 10px' }}>
        <IdentityCertNotice notice={linkage.notice} onDismiss={linkage.clear} />
      </div>
    </Panel>
  );
}
