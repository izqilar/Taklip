/* ADMIN + subject=SP 监督窗：共享名单展示与物化路径 API 冒烟（E2E 未覆盖该视角） */
const API = 'http://localhost:3000/api';
const api = async (method, p, body, token) => {
  const res = await fetch(`${API}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
};
(async () => {
  const adm = await api('POST', '/auth/login', { type: 'phone', account: '13800000002', password: 'dev123456' });
  const adminToken = adm.data?.accessToken;
  const sp = await api('POST', '/auth/login', { type: 'phone', account: '13800000001', password: 'dev123456' });
  const spToken = sp.data?.accessToken;
  const spId = sp.data?.user?.id;
  console.log('SP id:', spId);

  // 1. ADMIN+subject 拉共享名单（effectiveUserAsRole 落主，防 FORBIDDEN_KIND 误拒）
  const sm = await api('GET', `/social-circles/shared-with-me?kind=PROVIDER&subject=${spId}`, null, adminToken);
  console.log('ADMIN+subject shared-with-me:', sm.status, 'count=', Array.isArray(sm.data) ? sm.data.length : 'n/a');
  const sc = Array.isArray(sm.data) ? sm.data[0] : null;

  if (sc) {
    const mids = sc.members.map((m) => m.id);
    // 2. ADMIN+subject 物化（effectiveUser + resolveScope(ADMIN+subject+CLIENT) → orgId=subject）
    const mat = await api('POST', `/social-circles/${sc.circle.id}/create-guest-list`, {
      fieldKeys: ['memberName', 'table_no'], memberIds: mids, ownerType: 'CLIENT', subject: spId,
    }, adminToken);
    console.log('ADMIN+subject 物化:', mat.status, JSON.stringify(mat.data));
    // 3. 以 SP 本体验证名单归属（ownerId/orgId 均应为 SP，ownerType=CLIENT）
    const cl = await api('GET', '/guest-lists?ownerType=CLIENT', null, spToken);
    const created = (Array.isArray(cl.data) ? cl.data : []).find((l) => l.id === mat.data?.id);
    console.log('SP 视角可见物化名单:', !!created, created ? `name=${created.name}` : '');
    // 4. 清理
    if (mat.data?.id) {
      const del = await api('DELETE', `/guest-lists/${mat.data.id}?ownerType=CLIENT`, null, spToken);
      console.log('清理物化名单:', del.status);
    }
  }
  // 5. 对照：SP 本体物化（真实服务商路径）
  if (sc) {
    const mat2 = await api('POST', `/social-circles/${sc.circle.id}/create-guest-list`, {
      fieldKeys: ['memberName', 'table_no'], memberIds: sc.members.map((m) => m.id), ownerType: 'CLIENT',
    }, spToken);
    console.log('SP 本体物化:', mat2.status, 'created=', mat2.data?.created);
    if (mat2.data?.id) {
      const del2 = await api('DELETE', `/guest-lists/${mat2.data.id}?ownerType=CLIENT`, null, spToken);
      console.log('清理:', del2.status);
    }
  }
  const after = await api('GET', '/guest-lists?ownerType=CLIENT', null, spToken);
  console.log('最终 CLIENT 名单数（应为 2）:', (after.data ?? []).length);
})();
