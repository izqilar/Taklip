/**
 * 业务申请展示编号 —— BA-YYMMDD-XXXX（单一真源）。
 *
 * 编号只用于展示/检索，不是数据库唯一键（唯一性由 BusinessApplication.code @unique 保证），
 * 但这里生成的就是写入 code 列的值，故加 @unique 防重。XXXX 取 id 尾 4 位大写。
 * 与 joinAppCode(JA-*) / buildApplicationCode(QA-*) 分属不同业务域，永不相等。
 */
export function businessAppCode(id: string, at: Date = new Date()): string {
  const yy = String(at.getFullYear()).slice(-2);
  const mm = String(at.getMonth() + 1).padStart(2, '0');
  const dd = String(at.getDate()).padStart(2, '0');
  const tail = (id || '').slice(-4).toUpperCase().padEnd(4, '0');
  return `BA-${yy}${mm}${dd}-${tail}`;
}
