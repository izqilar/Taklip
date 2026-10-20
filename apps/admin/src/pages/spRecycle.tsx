/**
 * 运营端（服务商视角）· 回收站
 *
 * 薄壳（照 spInvitationBatch.tsx 惯例）：数据作用域由 useLayer()/subject 决定，
 * 与用户视角同一套组件 <UserRecycle>：
 *  - SP 登录运营端后 isOwnView=true（layerContext.tsx:133 `view === viewOfRole(role)`）
 *    → subject=undefined → 拿到的就是 SP 自有 scope（ownerType=ORG/CLIENT）的已删圈；
 *  - ADMIN 切到服务商视角视察某对象时，objectScope.id 作为 subject 透传。
 */
import UserRecycle from './user/UserRecycle';

export function SPRecycle() {
  return <UserRecycle />;
}

export default SPRecycle;
