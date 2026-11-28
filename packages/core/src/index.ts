export * from './schema';
export * from './constants';
export * from './transform';
export * from './sanitize';
export * from './publish';
export * from './fonts';
export * from './color';
export * from './fill';
export * from './text';
export * from './code';
export * from './money';
export * from './staff-roles';
// 入团用户身份改造（v2.1.0）：成员工作台落点 / 逻辑授权态真源（前后端共用）
export * from './member-landing';
// 运营端权限分配模块（v1.0）：与 JOIN 管线解耦的授权规则模型（纯类型/常量，前后端共用）
export * from './authorization-model';
// 批量请柬：名单字段定义（前后端单一真值）+ 个性化引擎（纯函数，服务端/浏览器共用）
export * from './guest-fields';
export * from './collect-fields';
export * from './personalize';
export * from './field-format';
export * from './textFit';

// 渲染管线归一化工具（与 @h5design/render 共享单点入口）
export { normalizeSchema, CURRENT_SCHEMA_VERSION } from './schema';
