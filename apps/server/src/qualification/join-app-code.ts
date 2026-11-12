/**
 * 加入团队申请的业务展示编号 —— 单一真源（JA-YYYYMMDD-XXXX）。
 *
 * 历史缺陷：`staff.service.ts`（团队管理队列）、`user-console.controller.ts`（我的申请）、
 * `team-join-pipeline.service.ts`（流转中心镜像）各自拼了一遍编号，其中镜像侧干脆
 * 用了裸 cuid 作为标题参数，导致流转中心显示「团队加入申请 cmvugn24z…」，
 * 用户无法把它与队列里的 JA-… 申请单对应起来。此处统一口径，四处共用。
 *
 * 编号只用于展示，不是数据库唯一键，也不参与幂等；真正的唯一性由 id 保证。
 */
export function joinAppCode(createdAt: Date | string, id: string): string {
  const d = new Date(createdAt);
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `JA-${ymd}-${(id || '').slice(-4).toUpperCase()}`;
}

/** 镜像单中文兜底标题（titleKey 缺键回退时使用，与多语言模板同语义） */
export function joinAppTitle(createdAt: Date | string, id: string): string {
  return `团队加入申请 ${joinAppCode(createdAt, id)}`;
}
