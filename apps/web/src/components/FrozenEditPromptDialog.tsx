/**
 * 编辑提示对话框（批量生成期作品）— web 端
 *
 * 产品要求的固定交互（不走 i18n，文案与按钮均按需求原文固定）：
 * 作品处于批量生成期时，列表页点击「编辑」**不跳转**，先弹本对话框：
 *   「该作品处于批量生成期，如果编辑，部分自动化内容可能会失效。是否确实进行编辑，或创建其副本」
 * - 「编辑」    → 进入编辑状态（允许编辑和保存；服务端冻结闸门已按产品决策放宽）
 * - 「创建副本」→ 基于当前作品生成完整副本（新作品，不继承批量绑定）
 * - 「取消」    → 关闭对话框，停留原页面
 *
 * 为什么允许编辑：批量渲染在每次 job 开始时实时读 draftSchema ?? schema
 * （RenderSnapshot 只存 recordIds/variableMapping，不存 schema），只要不改变
 * 占位符 key 名称，既有映射与后续重渲/续渲仍有效——这正是警告文案所指的风险面。
 */

/** 产品要求的固定提示文案（见文件头） */
export const FROZEN_EDIT_PROMPT_TEXT =
  '该作品处于批量生成期，如果编辑，部分自动化内容可能会失效。是否确实进行编辑，或创建其副本';

export function FrozenEditPromptDialog({
  title,
  onEdit,
  onCreateCopy,
  onCancel,
  copying = false,
}: {
  /** 作品标题，展示在标题行「编辑提示」后，便于用户确认操作对象 */
  title?: string;
  onEdit: () => void;
  onCreateCopy: () => void;
  onCancel: () => void;
  /** 副本创建中：禁用全部按钮，防重复提交 */
  copying?: boolean;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70"
      onClick={() => { if (!copying) onCancel(); }}
    >
      <div
        className="w-full max-w-sm rounded-xl bg-white p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 text-[14.5px] font-bold text-gray-800">
          编辑提示
          {title ? <span className="ml-1 font-normal text-gray-500">· {title}</span> : null}
        </div>
        <p className="mb-5 text-[13.5px] leading-relaxed text-gray-700">
          {FROZEN_EDIT_PROMPT_TEXT}
        </p>
        <div className="flex gap-2">
          <button
            onClick={onEdit}
            disabled={copying}
            className="flex-1 rounded-lg bg-[#D24830] py-2 text-sm font-medium text-white transition hover:bg-[#B23A22] disabled:opacity-50"
          >
            编辑
          </button>
          <button
            onClick={onCreateCopy}
            disabled={copying}
            className="flex-1 rounded-lg border border-gray-300 py-2 text-sm text-gray-700 transition hover:bg-gray-50 disabled:opacity-50"
          >
            {copying ? '创建中…' : '创建副本'}
          </button>
          <button
            onClick={onCancel}
            disabled={copying}
            className="flex-1 rounded-lg border border-gray-300 py-2 text-sm text-gray-700 transition hover:bg-gray-50 disabled:opacity-50"
          >
            取消
          </button>
        </div>
      </div>
    </div>
  );
}

export default FrozenEditPromptDialog;
