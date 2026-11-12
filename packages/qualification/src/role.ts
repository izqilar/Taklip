/**
 * 角色展示文案 —— 「资格申请」页两端（web 用户中心 / 运营端视察视角）的唯一真源。
 *
 * 历史缺陷：web 端只把 USER 映射为「普通用户」，其余角色直出原始枚举，
 * 服务商账号在「申请人」列与「我的身份」卡上都显示 `SERVICE_PROVIDER`；
 * 运营端另行硬编码一份 roleLabelOf。两端口径不一（且运营端 profile 不带 role 时回落「普通用户」）。
 *
 * 这里只提供「i18n 键后缀 + 中文兜底」：
 *   · web 端：t(`userCenter.apply.${key}`, { defaultValue: label })
 *   · 运营端：t(`common:userCenter.apply.${key}`, label)
 * 键均落在 userCenter.apply 命名空间内，且复用既有 layer.* / identityUser 键，避免重复文案。
 */
export interface RoleLabelMeta {
  /** userCenter.apply 命名空间下的键后缀（不含前缀，如 'layer.provider'） */
  key: string;
  /** 中文兜底文案（缺键时使用，亦作为 zh-CN 的权威取值） */
  label: string;
}

export const ROLE_LABEL_META: Record<string, RoleLabelMeta> = {
  USER: { key: 'identityUser', label: '普通用户' },
  SERVICE_PROVIDER: { key: 'layer.provider', label: '服务商' },
  AGENT: { key: 'layer.agent', label: '代理商' },
  ADMIN: { key: 'identityAdmin', label: '管理员' },
};

/**
 * 角色 → 展示元数据。
 * 未知角色：原样回显（不伪造文案），但键仍指向 USER 槽位，保证有兜底。
 * 空值：按普通用户处理（历史行为：无 role 的档案一律视作 USER）。
 */
export function roleLabelMeta(role?: string | null): RoleLabelMeta {
  if (!role) return ROLE_LABEL_META.USER;
  return ROLE_LABEL_META[role] ?? { key: ROLE_LABEL_META.USER.key, label: role };
}
