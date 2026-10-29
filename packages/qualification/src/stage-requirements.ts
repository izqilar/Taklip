import type { PipelineStage, RiskLevel } from './types';

export interface RequirementItem {
  /** 要求项编码（落 QualificationStageCheck.itemCode） */
  itemCode: string;
  /** 要求标题 */
  title: string;
  /** 必填性 */
  required: boolean;
  /** 未满足时的影响级别 */
  level: RiskLevel;
  /** 校验方式说明（展示给审核人） */
  verify: string;
  /** 不满足项说明模板；`{missing}` 会被替换为缺失项列表 */
  failHint: string;
  /** 仅对某 kind 生效；缺省表示通用 */
  kind?: 'provider' | 'agent';
}

/**
 * 各环节「资格要求 + 所需资质材料 + 校验结果 + 不满足项说明」静态定义。
 * 双端据此外挂渲染 `StageRequirementsPanel`，运行时实测结果来自 `QualificationStageCheck`。
 */
export const STAGE_REQUIREMENTS: Record<PipelineStage, RequirementItem[]> = {
  SUBMIT: [
    {
      itemCode: 'SUB_REASON',
      title: '申请理由',
      required: true,
      level: 'HIGH',
      verify: '非空且不超过 500 字',
      failHint: '请填写申请理由',
    },
    {
      itemCode: 'SUB_SCOPES',
      title: '服务类型',
      required: true,
      level: 'HIGH',
      verify: '至少勾选 1 项且在合法枚举内',
      failHint: '请至少选择一项服务类型',
      kind: 'provider',
    },
    {
      itemCode: 'SUB_REGION',
      title: '开展服务区域 / 代理辖区',
      required: true,
      level: 'HIGH',
      verify: 'regionPath 非空；代理商须选到区县（深度 3）',
      failHint: '请选择开展服务的区域',
    },
    {
      itemCode: 'SUB_CERT_UNIQUE',
      title: '证件主体唯一性',
      required: true,
      level: 'HIGH',
      verify: '证件号未命中已入驻主体、未命中他人在途申请',
      failHint: '该证件号码已是平台入驻主体，或已有在途申请',
    },
    {
      itemCode: 'SUB_MATERIALS',
      title: '主体资质材料',
      required: true,
      level: 'HIGH',
      verify: '姓名 / 手机 / 证件类型 / 证件号 / 有效期 / 附件六项齐全',
      failHint: '资料不完整，请补充：{missing}',
    },
  ],
  FIRST_REVIEW: [
    {
      itemCode: 'FR_MATERIALS',
      title: '材料完整性复核',
      required: true,
      level: 'HIGH',
      verify: '六项资质材料齐全且与附件一致',
      failHint: '材料缺失：{missing}',
    },
    {
      itemCode: 'FR_REGION',
      title: '区域归属确认',
      required: true,
      level: 'HIGH',
      verify: '申请 regionPath 落在审方辖区前缀内',
      failHint: '超出辖区范围',
    },
    {
      itemCode: 'FR_CERT',
      title: '主体唯一性复核',
      required: true,
      level: 'HIGH',
      verify: '证件号无冲突',
      failHint: '疑似重复主体',
    },
  ],
  MATERIAL: [
    { itemCode: 'MAT_NAME', title: '申请人姓名', required: true, level: 'HIGH', verify: '非空', failHint: '请填写申请人姓名' },
    { itemCode: 'MAT_PHONE', title: '联系手机', required: true, level: 'HIGH', verify: '11 位数字', failHint: '请填写 11 位手机号' },
    { itemCode: 'MAT_CERT_TYPE', title: '证件类型', required: true, level: 'HIGH', verify: '枚举合法', failHint: '请选择证件类型' },
    { itemCode: 'MAT_CERT_NO', title: '证件编号', required: true, level: 'HIGH', verify: '非空', failHint: '请填写证件编号' },
    {
      itemCode: 'MAT_CERT_EXPIRE',
      title: '证件有效期',
      required: true,
      level: 'HIGH',
      verify: '有效期非空或勾选长期有效',
      failHint: '请选择有效期或勾选长期有效',
    },
    { itemCode: 'MAT_ATTACHMENTS', title: '资质附件', required: true, level: 'HIGH', verify: '至少 1 个附件', failHint: '请上传资质附件' },
  ],
  FINAL_REVIEW: [
    { itemCode: 'FX_FIRST_PASSED', title: '一审已通过', required: true, level: 'HIGH', verify: 'status = FINAL_PENDING', failHint: '一审未通过，不可终审' },
    { itemCode: 'FX_MATERIAL_SUBMITTED', title: '材料已正式提交', required: true, level: 'HIGH', verify: 'materialSubmittedAt 非空', failHint: '材料尚未正式提交' },
    { itemCode: 'FX_DUPLICATE_SUBJECT', title: '非重复主体', required: false, level: 'HIGH', verify: '证件号未命中已入驻主体', failHint: '疑似重复入驻主体' },
    { itemCode: 'FX_DUPLICATE_PENDING', title: '无他人在途冲突', required: false, level: 'MID', verify: '证件号未被他人在途申请占用', failHint: '存在他人在途申请' },
    { itemCode: 'FX_CERT_EXPIRED', title: '证件在有效期内', required: false, level: 'HIGH', verify: '有效期 >= 当前日期或长期有效', failHint: '证件已过期' },
    { itemCode: 'FX_MATERIAL_MISSING', title: '材料完整', required: false, level: 'HIGH', verify: '六项齐全', failHint: '资料缺失：{missing}' },
    { itemCode: 'FX_NO_AGENT_COVERAGE', title: '辖区有代理商覆盖', required: false, level: 'MID', verify: 'regionPath 命中 ACTIVE 代理商', failHint: '所选区域暂无代理商覆盖' },
    { itemCode: 'FX_ACCOUNT_ABNORMAL', title: '申请人账户正常', required: false, level: 'HIGH', verify: 'User.status = ACTIVE', failHint: '申请人账户状态异常' },
    { itemCode: 'FX_RESUBMIT_HISTORY', title: '历史驳回 / 撤回', required: false, level: 'LOW', verify: '统计历史终态单数', failHint: '申请人存在历史驳回 / 撤回记录' },
  ],
  SETTLE: [
    { itemCode: 'ST_ROLE', title: '身份变更落地', required: true, level: 'HIGH', verify: 'User.role / providerStatus 已更新', failHint: '身份变更未落地' },
    { itemCode: 'ST_OWNERSHIP', title: '区域与归属固化', required: false, level: 'MID', verify: 'regionPath / agentId 已写入', failHint: '区域归属未固化' },
    { itemCode: 'ST_REALNAME', title: '实名联动', required: true, level: 'HIGH', verify: 'realNameStatus = APPROVED', failHint: '实名未联动' },
    { itemCode: 'ST_WALLET', title: '钱包初始化', required: true, level: 'HIGH', verify: 'ProviderWallet 存在', failHint: '钱包未初始化' },
    { itemCode: 'ST_CONTRACT', title: '主合同草稿', required: true, level: 'MID', verify: 'ProviderContract(MAIN/AGENCY) 存在', failHint: '合同草稿未生成' },
  ],
};

export const STAGE_ORDER: PipelineStage[] = [
  'SUBMIT',
  'FIRST_REVIEW',
  'MATERIAL',
  'FINAL_REVIEW',
  'SETTLE',
];

/** 环节中文名 */
export const STAGE_LABEL: Record<PipelineStage, string> = {
  SUBMIT: '提交申请',
  FIRST_REVIEW: '代理商一审',
  MATERIAL: '补充材料',
  FINAL_REVIEW: '总台终审',
  SETTLE: '资格落地',
};

export function requirementsOf(stage: PipelineStage, kind?: 'provider' | 'agent'): RequirementItem[] {
  return (STAGE_REQUIREMENTS[stage] ?? []).filter((r) => !r.kind || !kind || r.kind === kind);
}
