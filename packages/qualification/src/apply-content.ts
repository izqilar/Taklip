/**
 * 「资格申请 / 我的申请 / 查看进度」展开区「申请内容」板块 —— 字段真源。
 *
 * 设计约束（web 端与运营端四个视角共用）：
 *  ① 字段集合**按业务申请表单的条件渲染规则动态派生**，与「新建业务申请表单」逐一对应：
 *     · 申请类型 / 申请层次 / 所属区域 / 申请说明 → 所有链路恒显示；
 *     · 归属团队 → 仅「加入」（JOIN）隧道（服务商 / 代理商加入已有团队）；
 *     · 服务类型 → 仅「入驻服务商」（SETTLE × PROVIDER）链路。
 *  ② 值全部取自申请单提交时落库的表单数据，不硬编码任何示例文案；
 *     空值统一占位，保证不同申请类型 / 部分字段未填时布局不重复、不错位。
 *  ③ 纯 TS、零请求、零 React 依赖。标签与枚举文案由宿主注入 i18n 解析器，
 *     共享包只提供中文兜底（与运营端 / web 端 `userCenter.apply.*` 键同源）。
 *
 * 注意：本模块只描述「申请单填写内容」，与流转记录（`TransitionRecord`）无关 ——
 * 流转记录只保留动作 / 操作人 / 时间 / 审核意见。
 */
import { joinParts, regionShortLabel } from './region';

/** 字段标识，顺序即展示顺序（两列网格按此顺序左右交替填充） */
export type ApplyContentKey = 'mode' | 'layer' | 'target' | 'region' | 'scope' | 'reason';

export interface ApplyContentField {
  key: ApplyContentKey;
  /** 已本地化的字段标签（与表单同名） */
  label: string;
  /** 已本地化 / 已格式化的字段值；原值为空时为占位符 */
  value: string;
  /** 原值是否为空（渲染层据此把占位符降为浅色） */
  empty: boolean;
}

export interface ApplyContentInput {
  /** 申请类型：加入已有团队 / 入驻成为主体 */
  kind: 'JOIN' | 'SETTLE';
  /** 申请层次：服务商 / 代理商 / 管理总台（CONSOLE 仅在「加入」隧道出现） */
  layer: 'PROVIDER' | 'AGENT' | 'CONSOLE';
  /** 加入：目标团队名（服务端 decorateJoin 下发）；入驻：可缺省 */
  orgName?: string | null;
  /** 完整行政链，如「新疆维吾尔自治区 / 昌吉回族自治州 / 昌吉市」 */
  regionLabel?: string | null;
  /** 申请说明 / 特长自述（表单文本域落库值） */
  reason?: string | null;
  /** 服务类型枚举值（仅入驻服务商表单填写） */
  serviceScopes?: string[] | null;
  /** 宿主 i18n：传入 `userCenter.apply.*` 下的短键 + 中文兜底 */
  tr?: (key: string, fallback: string) => string;
  /** 服务类型枚举值 → 本地化文案；缺省时直出枚举值 */
  scopeLabel?: (value: string) => string;
  /** 归属团队展示值覆盖；缺省时按「团队 · 层次 · 区域短名」拼装 */
  targetText?: string | null;
  /** 空值占位符，默认 `—` */
  emptyText?: string;
}

interface FieldSpec {
  key: ApplyContentKey;
  labelKey: string;
  fallbackLabel: string;
  /** 仅这些申请类型显示（缺省 = 全部） */
  kinds?: Array<'JOIN' | 'SETTLE'>;
  /** 仅这些申请层次显示（缺省 = 全部） */
  layers?: Array<'PROVIDER' | 'AGENT' | 'CONSOLE'>;
}

/** 字段顺序与表单自上而下的顺序一致，也是附件的两列排布顺序 */
const FIELD_SPECS: FieldSpec[] = [
  { key: 'mode', labelKey: 'mode.label', fallbackLabel: '申请类型' },
  { key: 'layer', labelKey: 'layer.label', fallbackLabel: '申请层次' },
  { key: 'target', labelKey: 'target.label', fallbackLabel: '归属团队', kinds: ['JOIN'] },
  // 管理总台为全球唯一全域管理员，不依赖辖区 ⇒ 详情「申请内容」同样不展示所属区域
  { key: 'region', labelKey: 'region.label', fallbackLabel: '所属区域', layers: ['PROVIDER', 'AGENT'] },
  { key: 'scope', labelKey: 'scope.label', fallbackLabel: '服务类型', kinds: ['SETTLE'], layers: ['PROVIDER'] },
  { key: 'reason', labelKey: 'reasonTitle', fallbackLabel: '申请说明' },
];

/**
 * 生成「申请内容」板块字段列表。
 *
 * 四条链路的字段集合：
 *  · JOIN × PROVIDER / AGENT → 申请类型 / 申请层次 / 归属团队 / 所属区域 / 申请说明
 *  · SETTLE × PROVIDER      → 申请类型 / 申请层次 / 所属区域 / 服务类型 / 申请说明
 *  · SETTLE × AGENT         → 申请类型 / 申请层次 / 所属区域 / 申请说明
 */
export function buildApplyContentFields(input: ApplyContentInput): ApplyContentField[] {
  const { kind, layer, orgName, regionLabel, reason, serviceScopes } = input;
  const tr = input.tr ?? ((_key: string, fallback: string) => fallback);
  const scopeLabel = input.scopeLabel ?? ((value: string) => value);
  const emptyText = input.emptyText ?? '—';

  const modeText = kind === 'JOIN' ? tr('mode.join', '加入') : tr('mode.settle', '入驻');
  const layerText =
    layer === 'AGENT'
      ? tr('layer.agent', '代理商')
      : layer === 'CONSOLE'
        ? tr('layer.console', '管理总台')
        : tr('layer.provider', '服务商');
  const regionText = (regionLabel ?? '').toString().trim();
  const targetText =
    input.targetText != null
      ? input.targetText
      : layer === 'CONSOLE'
        ? // 虚拟团队：orgName 已是「管理总台」，不再重复拼层次 / 区域
          (orgName ?? '').toString().trim() || tr('layer.console', '管理总台')
        : joinParts(orgName ?? '', layerText, regionShortLabel(regionLabel));
  const scopes = Array.isArray(serviceScopes) ? serviceScopes.filter(Boolean) : [];
  const scopeText = scopes.map(scopeLabel).join(' / ');
  const reasonText = (reason ?? '').toString().trim();

  const values: Record<ApplyContentKey, string> = {
    mode: modeText,
    layer: layerText,
    target: targetText,
    region: regionText,
    scope: scopeText,
    reason: reasonText,
  };

  return FIELD_SPECS.filter(
    (spec) =>
      (!spec.kinds || spec.kinds.includes(kind)) && (!spec.layers || spec.layers.includes(layer)),
  ).map((spec) => {
    const raw = (values[spec.key] ?? '').trim();
    return {
      key: spec.key,
      label: tr(spec.labelKey, spec.fallbackLabel),
      value: raw || emptyText,
      empty: !raw,
    };
  });
}
