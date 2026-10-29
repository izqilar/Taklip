/**
 * 资格申请结果回执文案（申请人侧 Message）。
 *
 * 统一真值：原本散落在 user-console / agent-console 两个控制器的私有 map，
 * 现收敛到共享内核，三端与服务端复用同一份，杜绝文案漂移。
 *
 * `action` 取值与「审核流转动作」对齐（见 user-console review 的 actionMap）：
 *   FIRST_REVIEW_PASS / FINAL_REVIEW_PASS / FINAL_REVIEW_REJECT /
 *   FIRST_REVIEW_REJECT / FINAL_REVIEW_RETURN
 * 撤回 / 催办等不向申请人发回执的动作返回 null。
 */

export interface ResultNotice {
  title: string;
  content: string;
}

interface NoticeTpl {
  /** 标题模板，{layer} 替换为「服务商 / 代理商」 */
  title: string;
  /** 有审核意见 / 驳回或打回原因时的正文 */
  withNote: (note: string) => string;
  /** 无原因时的兜底正文 */
  withoutNote: string;
}

const RESULT_NOTICE_MAP: Record<string, NoticeTpl> = {
  FIRST_REVIEW_PASS: {
    title: '{layer}资格初审通过',
    withNote: () => '您的资格申请已通过辖区代理商初审，请补充完整资料后进入管理总台终审。',
    withoutNote: '您的资格申请已通过辖区代理商初审，请补充完整资料后进入管理总台终审。',
  },
  FINAL_REVIEW_PASS: {
    title: '{layer}资格申请已通过',
    withNote: () => '您的资格申请已通过管理总台终审，资质已生效，登录后将进入对应工作台。',
    withoutNote: '您的资格申请已通过管理总台终审，资质已生效，登录后将进入对应工作台。',
  },
  FINAL_REVIEW_REJECT: {
    title: '{layer}资格申请未通过',
    withNote: (note) => `未通过原因：${note}。请修改后重新提交。`,
    withoutNote: '您的资格申请未通过，请修改后重新提交。',
  },
  FIRST_REVIEW_REJECT: {
    title: '{layer}资格申请未通过初审',
    withNote: (note) => `初审未通过原因：${note}。请修改后重新提交。`,
    withoutNote: '您的资格申请未通过初审，请修改后重新提交。',
  },
  FINAL_REVIEW_RETURN: {
    title: '{layer}资格申请需补充材料',
    withNote: (note) => `总台终审退回，整改要求：${note}。请修改资料后重新提交终审。`,
    withoutNote: '请修改资料后重新提交终审。',
  },
};

/**
 * 按动作码组装回执。
 * @param kind   申请层次：provider=服务商 / agent=代理商
 * @param action 流转动作码（见 RESULT_NOTICE_MAP）
 * @param note   审核意见 / 驳回或打回原因；为空时退回通用文案
 * @param code   申请单号末 6 位（用于标题标注，便于申请人核对）
 */
export function composeResultNotice(
  kind: string,
  action: string,
  note: string | null,
  code: string,
): ResultNotice | null {
  const tpl = RESULT_NOTICE_MAP[action];
  if (!tpl) return null;
  const layer = kind === 'agent' ? '代理商' : '服务商';
  const title = tpl.title.replace('{layer}', layer) + `（${code}）`;
  const content = note ? tpl.withNote(note) : tpl.withoutNote;
  return { title, content };
}
