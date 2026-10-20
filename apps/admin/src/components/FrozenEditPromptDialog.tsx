/**
 * 编辑提示对话框（批量生成期作品）— 运营端（antd Modal）
 *
 * 产品要求的固定交互（不走 i18n，文案与按钮均按需求原文固定，与 web 端
 * components/FrozenEditPromptDialog.tsx 保持逐字一致）：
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
import { Modal } from 'antd';

/** 产品要求的固定提示文案（与 web 端逐字一致） */
export const FROZEN_EDIT_PROMPT_TEXT =
  '该作品处于批量生成期，如果编辑，部分自动化内容可能会失效。是否确实进行编辑，或创建其副本';

export function FrozenEditPromptDialog({
  open,
  title,
  onEdit,
  onCreateCopy,
  onCancel,
  copying = false,
}: {
  open: boolean;
  /** 作品标题，展示在标题行「编辑提示」后，便于用户确认操作对象 */
  title?: string;
  onEdit: () => void;
  onCreateCopy: () => void;
  onCancel: () => void;
  /** 副本创建中：禁用全部按钮，防重复提交 */
  copying?: boolean;
}) {
  return (
    <Modal
      open={open}
      title={`编辑提示${title ? ` · ${title}` : ''}`}
      onCancel={onCancel}
      closable={!copying}
      maskClosable={!copying}
      keyboard={!copying}
      width={420}
      footer={[
        <button
          key="edit"
          onClick={onEdit}
          disabled={copying}
          style={{
            height: 32,
            padding: '0 16px',
            borderRadius: 6,
            border: 'none',
            background: '#D24830',
            color: '#fff',
            cursor: copying ? 'not-allowed' : 'pointer',
            opacity: copying ? 0.5 : 1,
          }}
        >
          编辑
        </button>,
        <button
          key="copy"
          onClick={onCreateCopy}
          disabled={copying}
          style={{
            height: 32,
            padding: '0 16px',
            borderRadius: 6,
            border: '1px solid #d9d9d9',
            background: '#fff',
            color: 'rgba(0,0,0,0.85)',
            cursor: copying ? 'not-allowed' : 'pointer',
            opacity: copying ? 0.5 : 1,
          }}
        >
          {copying ? '创建中…' : '创建副本'}
        </button>,
        <button
          key="cancel"
          onClick={onCancel}
          disabled={copying}
          style={{
            height: 32,
            padding: '0 16px',
            borderRadius: 6,
            border: '1px solid #d9d9d9',
            background: '#fff',
            color: 'rgba(0,0,0,0.85)',
            cursor: copying ? 'not-allowed' : 'pointer',
            opacity: copying ? 0.5 : 1,
          }}
        >
          取消
        </button>,
      ]}
    >
      <p style={{ margin: 0, lineHeight: 1.8, fontSize: 13.5 }}>{FROZEN_EDIT_PROMPT_TEXT}</p>
    </Modal>
  );
}

export default FrozenEditPromptDialog;
