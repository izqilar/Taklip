/**
 * @h5design/flow-core —— 多层角色交互流转状态机共享内核。
 *
 * 纯 TS、零运行时依赖。请把这里看作「状态的单一真源」：
 * 三端（server / web / admin）都从这里读取状态、动作与权限定义，
 * 任何本地硬编码状态跳转都是缺陷。
 */

export * from './types';
export * from './status';
export * from './actions';
export * from './definitions';
export * from './title';
export * from './invariants';
export * from './notify';
