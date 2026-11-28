import { t } from './t';

/**
 * 功能权限键 → 面向用户的自然语言文案（i18n）。
 *
 * 真源：各语言 common.json 的 `pages.team.perm.<key>`（zh-CN / en；其余 4 语按项目约定回落 zh-CN）。
 *
 * 🔴 必须传 `nsSeparator: false`：权限键自带冒号（如 `order:view`、`provider:review`），
 *    i18next 默认把 ':' 当命名空间分隔符，会把 `pages.team.perm.order:view`
 *    误解析为命名空间 `pages.team.perm.order` + key `view` 而查不到文案。
 *    此处逐调用覆写，不改全局配置（避免影响其它 `common:xxx` 形式的命名空间用法）。
 *
 * 适用范围：所有「权限键 → 文案」的展示场景——
 *   - 岗位字典「默认权限」列
 *   - 角色模板「功能权限」列
 *   - 成员台账详情「功能权限」
 *   - 权限下拉框 label（value 仍是原始键，落库与红线校验零改动）
 *
 * 缺失键回退：t() 沿 fallbackLng(zh-CN) 查，仍缺失则返回传入的 key 本身（不会空白）。
 */
export const permLabel = (key: string): string =>
  t(`pages.team.perm.${key}`, { nsSeparator: false });

export default permLabel;
