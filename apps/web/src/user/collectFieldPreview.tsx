/**
 * CollectFieldPreview — 宾客采集字段渲染器（与社交圈「添加成员」弹窗控件口径严格一致）。
 *
 * 设计约束（2026-10-22 定稿）：
 *  - 不按通用 def.kind 裸渲染，而是先经 MEMBER_FIELD_BY_COLLECT_KEY 映射到「成员字段语义」，
 *    再复用「添加成员」弹窗（SocialCircleDetail.renderMemberField / renderExtraKey）的控件决策：
 *      · gender    → 下拉（男 / 女 / 未知），与添加成员弹窗一致；
 *      · relation  → 下拉（亲戚 / 同事 / 同学 / 朋友 / 其他），与添加成员弹窗一致；
 *      · auto(称谓)→ 只读输入框（根据性别自动填充，无需宾客填写），与添加成员弹窗一致；
 *      · textarea  → 多行文本框（占整行 sm:col-span-2）；
 *      · 其余（单行文本 / 自定义占位符 / 桌号 / 夫妻姓名等）→ 单行文本框。
 *  - **必填态与「添加成员」完全一致**：`def.required` ∪ {guest_name, husband_name, wife_name}
 *    （添加成员对姓名与夫妻姓名恒按主要必填处理，标签带 `*`）；
 *  - **占位符与「添加成员」完全一致**：
 *      · 主要必填文本 → 「必填（留空请填一个空格）」；
 *      · 手机号 → 13800138000；
 *      · 夫妻姓名 → 附加「称谓自动对接：先生 / 女士」提示（按当前填写值派生）；
 *      · 其余可选文本 → 无占位符（与添加成员弹窗一致，不散落 def.hint）。
 *  - 标签优先取「活动设计」快照 label（def.label），与添加成员弹窗 designLabel 口径一致；
 *  - 默认渲染为只读（disabled）控件，表达「预览」语义（运营端预览）；
 *  - 传 `editable` + `values` + `onChange` 时切换为**真实可填写控件**（分享邀请码弹窗 /
 *    公开 H5 邀请页），控件口径（下拉 / 只读 / 多行 / 占位符）完全不变，只是去掉 disabled
 *    并接上受控值。
 *
 * 本组件被「活动详情页·分享邀请码对话框」左栏、公开 H5 邀请页与运营端共用，
 * 保证三端字段口径一致（唯一真相源：core 的 MEMBER_FIELD_BY_COLLECT_KEY + 添加成员弹窗）。
 */
import { MEMBER_FIELD_BY_COLLECT_KEY, deriveMemberTitle, type CollectControlKind } from '@h5design/core';
import { LongTextInput } from '@h5design/long-text';
import { MEMBER_GENDERS, MEMBER_RELATIONS } from './socialCircleParts';

/** 采集字段精简本地类型（仅取渲染所需字段，避免强依赖 core 运行时结构） */
export interface CollectFieldLite {
  key: string;
  label: string;
  kind: string;
  required?: boolean;
  values?: string[];
  hint?: string;
  maxLen?: number;
}

const PREVIEW_INPUT =
  'w-full rounded border border-gray-300 px-2.5 py-1.5 text-sm bg-gray-50 text-gray-500 focus:outline-none';
const EDIT_INPUT =
  'w-full rounded border border-gray-300 px-2.5 py-1.5 text-sm bg-white text-gray-800 focus:border-[#0089e6] focus:outline-none';

/**
 * 主要必填键（与「添加成员」弹窗同口径）：
 *  - `guest_name` → memberName，添加成员恒按必填渲染（renderMemberField(it.key, it.key === 'memberName')）；
 *  - `husband_name` / `wife_name` → extra，添加成员恒按必填渲染（renderExtraKey 的 isSpouse）。
 */
const PRIMARY_REQUIRED_KEYS = new Set(['guest_name', 'husband_name', 'wife_name']);

export interface CollectFieldFillProps {
  /** true = 可填写（分享弹窗 / H5 提交页）；缺省 = 只读预览 */
  editable?: boolean;
  /** 受控值：collectKey → 字符串 */
  values?: Record<string, string>;
  /** 值变更回调（仅 editable 生效） */
  onChange?: (key: string, value: string) => void;
}

export function CollectFieldPreview({
  defs,
  t,
  editable = false,
  values,
  onChange,
}: {
  defs: CollectFieldLite[];
  t: (k: string, opts?: any) => string;
} & CollectFieldFillProps) {
  if (!defs || defs.length === 0) {
    return (
      <p className="col-span-full text-xs text-gray-400">
        {t('common:userCenter.activity.emptyCollectFields', {
          defaultValue: '本次活动未设置采集字段，请先在「活动设计」中勾选需要收集的信息。',
        })}
      </p>
    );
  }

  const inputClass = editable ? EDIT_INPUT : PREVIEW_INPUT;
  const val = (key: string) => (editable ? (values?.[key] ?? '') : '');
  const set = (key: string) => (e: { target: { value: string } }) => onChange?.(key, e.target.value);
  const reqPlaceholder = t('common:userCenter.circle.design.requiredPlaceholder', {
    defaultValue: '必填（留空请填一个空格）',
  });

  return (
    <>
      {defs.map((f) => {
        const memberField = MEMBER_FIELD_BY_COLLECT_KEY[f.key];
        const required = !!f.required || PRIMARY_REQUIRED_KEYS.has(f.key);
        const label = `${f.label}${required ? ' *' : ''}`;
        const isSpouse = f.key === 'husband_name' || f.key === 'wife_name';

        // 性别 → 下拉（与「添加成员」弹窗一致）
        if (memberField === 'gender') {
          return (
            <label key={f.key} className="block">
              <span className="mb-1 block text-xs text-gray-500">{label}</span>
              <select className={inputClass} disabled={!editable} value={val(f.key)} onChange={set(f.key)}>
                <option value="">—</option>
                {MEMBER_GENDERS.map((g) => (
                  <option key={g} value={g}>
                    {t(`common:userCenter.circle.gender.${g}`, { defaultValue: g })}
                  </option>
                ))}
              </select>
            </label>
          );
        }

        // 关系 → 下拉（与「添加成员」弹窗一致；relationship 占位符无论 kind 如何恒为下拉）
        if (memberField === 'relation') {
          return (
            <label key={f.key} className="block">
              <span className="mb-1 block text-xs text-gray-500">{label}</span>
              <select className={inputClass} disabled={!editable} value={val(f.key)} onChange={set(f.key)}>
                <option value="">—</option>
                {MEMBER_RELATIONS.map((r) => (
                  <option key={r} value={r}>
                    {t(`common:userCenter.circle.relation.${r}`, { defaultValue: r })}
                  </option>
                ))}
              </select>
            </label>
          );
        }

        // 自动派生（称谓 guest_title） → 只读输入框（可填写模式下同样只读：服务端不采集 auto 键）
        if ((f.kind as CollectControlKind) === 'auto') {
          return (
            <label key={f.key} className="block">
              <span className="mb-1 block text-xs text-gray-500">{label}</span>
              <input
                className={PREVIEW_INPUT}
                disabled
                placeholder={t('common:userCenter.circle.design.autoHint', {
                  defaultValue: '根据性别自动填充，无需宾客填写',
                })}
              />
            </label>
          );
        }

        // 夫妻姓名：按当前填写值派生「先生 / 女士」称谓提示（与添加成员弹窗 renderExtraKey 一致）
        const spouseTitle = isSpouse ? deriveMemberTitle(null, { [f.key]: val(f.key) }) : '';
        const spouseHint = isSpouse
          ? t('common:userCenter.circle.design.spouseTitleHint', {
              defaultValue: '称谓自动对接：{{title}}',
              title: spouseTitle || '先生 / 女士',
            })
          : undefined;

        // 多行文本
        if ((f.kind as CollectControlKind) === 'textarea') {
          return (
            <label key={f.key} className="block sm:col-span-2">
              <span className="mb-1 block text-xs text-gray-500">{label}</span>
              <LongTextInput
                value={val(f.key)}
                onChange={(v) => set(f.key)({ target: { value: v } })}
                rows={2}
                disabled={!editable}
                maxLength={2000}
                aiScene="note"
              />
            </label>
          );
        }

        // 单行文本 / 自定义占位符 / 桌号 / 夫妻姓名 等 → 文本框（与「添加成员」弹窗一致）
        // 占位符口径：手机号 13800138000；主要必填「必填（留空请填一个空格）」；其余不设占位符。
        const placeholder = f.key === 'phone' ? '13800138000' : required ? reqPlaceholder : undefined;
        return (
          <label key={f.key} className="block">
            <span className="mb-1 block text-xs text-gray-500">{label}</span>
            <input
              className={inputClass}
              disabled={!editable}
              maxLength={f.maxLen ?? 200}
              placeholder={placeholder}
              value={val(f.key)}
              onChange={set(f.key)}
            />
            {spouseHint && <span className="mt-1 block text-[11px] text-gray-400">{spouseHint}</span>}
          </label>
        );
      })}
    </>
  );
}
