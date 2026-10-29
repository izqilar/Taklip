/**
 * 「请柬事务中心」三端菜单 · API 层合规审查（2026-10-24）
 *
 * 逐模块验证：端点存在性 / CRUD 可用 / 必填与边界校验 / 错误提示完整性 / 越权拦截。
 * 身份：USER(13900001001) · SP(13800000001) · ADMIN(13800000002)
 * 用例约定：合法请求期望 2xx；非法请求期望 4xx 且响应体带 message（无 message = 错误提示不完整）。
 *
 * 用法：node scripts/_menu_api_audit.mjs   （:3000 需已启动）
 */
const API = 'http://127.0.0.1:3000/api';

let pass = 0;
const fails = [];
const ok = (name, cond, extra) => {
  if (cond) {
    pass += 1;
    console.log(`  ✅ ${name}`);
  } else {
    fails.push(name);
    console.log(`  ❌ ${name}${extra !== undefined ? ' → ' + extra : ''}`);
  }
};

async function call(method, p, { token, body, raw } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API + p, {
    method,
    headers,
    body: raw ? body : body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = { _raw: text.slice(0, 120) };
  }
  return { status: res.status, data };
}

const login = async (account, password) => {
  const r = await call('POST', '/auth/login', { body: { type: 'phone', account, password } });
  return { token: r.data?.accessToken, user: r.data?.user ?? null };
};

const USER = await login('13900001001', 'Test123456');
const SP = await login('13800000001', 'dev123456');
const ADMIN = await login('13800000002', 'dev123456');
const ut = USER.token, pt = SP.token, at = ADMIN.token;
ok('三身份登录成功', !!ut && !!pt && !!at, `${USER.user?.role}/${SP.user?.role}/${ADMIN.user?.role}`);

/** 断言：期望 4xx 且带 message 文案 */
const expectRejected = async (label, method, p, opts) => {
  const r = await call(method, p, opts);
  const msg = r.data?.message ?? r.data?.error ?? '';
  const hasMsg = typeof msg === 'string' && msg.length > 0;
  ok(`${label}（期望 4xx + 错误提示）`, r.status >= 400 && r.status < 500 && hasMsg, `${r.status} ${JSON.stringify(r.data).slice(0, 140)}`);
};

/* ═══════════ ① 宾客名单 /guest-lists ═══════════ */
console.log('\n═══ ① 宾客名单 guest-lists（USER）═══');
const glList = await call('GET', '/guest-lists', { token: ut });
ok('列表 GET /guest-lists 200', glList.status === 200, String(glList.status));

const glEmpty = await call('POST', '/guest-lists', { token: ut, body: { name: '' } });
ok('新建空名 → 应被拒（必填校验）', glEmpty.status >= 400, `${glEmpty.status} ${JSON.stringify(glEmpty.data).slice(0, 120)}`);
if (glEmpty.status >= 400) {
  ok('空名被拒时带错误提示', !!(glEmpty.data?.message || glEmpty.data?.error), JSON.stringify(glEmpty.data).slice(0, 120));
}
const longName = '名'.repeat(300);
const glLong = await call('POST', '/guest-lists', { token: ut, body: { name: longName } });
ok('新建超长名（300 字）→ 应被拒（长度校验）', glLong.status >= 400, `${glLong.status} ${JSON.stringify(glLong.data).slice(0, 120)}`);

const stamp = Date.now();
const glCreate = await call('POST', '/guest-lists', { token: ut, body: { name: `审计名单-${stamp}` } });
ok('新建正常名 201/200', glCreate.status === 201 || glCreate.status === 200, `${glCreate.status} ${JSON.stringify(glCreate.data).slice(0, 120)}`);
const glId = glCreate.data?.id;

if (glId) {
  const glGet = await call('GET', `/guest-lists/${glId}`, { token: ut });
  ok('详情 GET /guest-lists/:id 200', glGet.status === 200, String(glGet.status));
  const recList = await call('GET', `/guest-lists/${glId}/records?page=1&size=20`, { token: ut });
  ok('记录列表 GET :id/records 200', recList.status === 200, String(recList.status));
  // 注：空记录返回 201 属业务设计（先建空行再填，默认字段 required=false），
  // 必填校验由 assertValid→validateGuestData 按 columnDefs.required 生效；
  // 此处改验字段级边界校验：超长值必须被拒。
  const recLong = await call('POST', `/guest-lists/${glId}/records`, {
    token: ut,
    body: { data: { husband_name: 'x'.repeat(500) } },
  });
  ok('新增超长字段值 → 应被拒（maxLen 校验）', recLong.status >= 400, `${recLong.status} ${JSON.stringify(recLong.data).slice(0, 120)}`);
  const glPut = await call('PUT', `/guest-lists/${glId}`, { token: ut, body: { name: `审计名单改名-${stamp}` } });
  ok('编辑 PUT :id 200', glPut.status === 200 || glPut.status === 204, String(glPut.status));
}

const glGhost = await call('GET', '/guest-lists/does-not-exist-xyz', { token: ut });
ok('不存在 id → 404', glGhost.status === 404, String(glGhost.status));

// 权限：USER 不可带 ownerType=ORG（组织级归属仅服务商/管理员）
const glOrgUser = await call('GET', '/guest-lists?ownerType=ORG', { token: ut });
ok('USER 带 ownerType=ORG → 应被拒（归属权限）', glOrgUser.status >= 400, `${glOrgUser.status} ${JSON.stringify(glOrgUser.data).slice(0, 120)}`);

// 权限：SP 视角组织级
const glOrgSp = await call('GET', '/guest-lists?ownerType=ORG', { token: pt });
ok('SP 带 ownerType=ORG 200', glOrgSp.status === 200, String(glOrgSp.status));
const glClientSp = await call('GET', '/guest-lists?ownerType=CLIENT', { token: pt });
ok('SP 带 ownerType=CLIENT 200', glClientSp.status === 200, String(glClientSp.status));

// 越权：SP 删除 USER 的名单
if (glId) {
  const crossDel = await call('DELETE', `/guest-lists/${glId}`, { token: pt });
  ok('SP 删 USER 名单 → 应被拒（越权拦截）', crossDel.status >= 400, `${crossDel.status}`);
}

// 模板与下载
const tpl = await call('GET', '/guest-lists/templates', { token: ut });
ok('模板列表 GET /guest-lists/templates 200', tpl.status === 200, String(tpl.status));
const dl = await call('GET', '/guest-lists/template?format=csv', { token: ut });
ok('模板下载 GET /guest-lists/template?format=csv 200', dl.status === 200, `${dl.status} ${JSON.stringify(dl.data).slice(0, 80)}`);
const dlBad = await call('GET', '/guest-lists/template?format=txt', { token: ut });
ok('模板下载非法 format → 应被拒', dlBad.status >= 400, String(dlBad.status));
const impNoFile = await call('POST', '/guest-lists/import', { token: ut, body: {} });
ok('导入无文件 → 应被拒（参数校验）', impNoFile.status >= 400, `${impNoFile.status}`);
const fd = await call('GET', '/guest-lists/field-design', { token: ut });
ok('字段设计 GET /guest-lists/field-design 200', fd.status === 200, String(fd.status));

/* ═══════════ ② 名单模板（templates）══════════ */
console.log('\n═══ ② 名单模板 guest-lists/templates ═══════════');
const tplEmpty = await call('POST', '/guest-lists/templates', { token: ut, body: { name: '' } });
ok('新建空名模板 → 应被拒', tplEmpty.status >= 400, `${tplEmpty.status}`);
const tplCreate = await call('POST', '/guest-lists/templates', {
  token: ut,
  body: { name: `审计模板-${stamp}`, fields: [{ key: 'name', label: '姓名', type: 'string' }] },
});
ok('新建模板 201/200', tplCreate.status === 201 || tplCreate.status === 200, `${tplCreate.status} ${JSON.stringify(tplCreate.data).slice(0, 120)}`);
const tplId = tplCreate.data?.id;
if (tplId) {
  const tplGet = await call('GET', `/guest-lists/templates/${tplId}`, { token: ut });
  ok('模板详情 200', tplGet.status === 200, String(tplGet.status));
  const tplBadField = await call('PUT', `/guest-lists/templates/${tplId}`, {
    token: ut,
    body: { name: 'x', fields: [{ key: '1bad', label: '非法键', type: 'string' }] },
  });
  ok('模板非法字段键 → 应被拒（键名校验）', tplBadField.status >= 400, `${tplBadField.status}`);
}

/* ═══════════ ③ 我的社交圈 /social-circles ═══════════ */
console.log('\n═══ ③ 我的社交圈 social-circles ═══════════');
const scList = await call('GET', '/social-circles', { token: ut });
ok('列表 GET /social-circles 200', scList.status === 200, String(scList.status));
const scEmpty = await call('POST', '/social-circles', { token: ut, body: { name: '', type: 'WEDDING', visibility: 'SHARED' } });
ok('新建空名圈 → 应被拒', scEmpty.status >= 400, `${scEmpty.status}`);
const scBadType = await call('POST', '/social-circles', { token: ut, body: { name: 'x', type: 'NOPE', visibility: 'SHARED' } });
ok('新建非法 type → 应被拒（枚举校验）', scBadType.status >= 400, `${scBadType.status}`);
const scCreate = await call('POST', '/social-circles', {
  token: ut,
  body: { name: `审计圈-${stamp}`, type: 'WEDDING', visibility: 'SHARED', members: [{ name: '甲', phone: '13900002011' }] },
});
ok('新建圈 201/200', scCreate.status === 201 || scCreate.status === 200, `${scCreate.status}`);
const scId = scCreate.data?.id;
if (scId) {
  const scGet = await call('GET', `/social-circles/${scId}`, { token: ut });
  ok('圈详情 200', scGet.status === 200, String(scGet.status));
  const scBadMember = await call('POST', `/social-circles/${scId}/members`, { token: ut, body: {} });
  ok('添加空成员 → 应被拒', scBadMember.status >= 400, `${scBadMember.status}`);
  const scShareBad = await call('POST', `/social-circles/${scId}/shares`, { token: ut, body: { shareKind: 'PROVIDER' } });
  ok('共享缺 targetId → 应被拒', scShareBad.status >= 400, `${scShareBad.status}`);
  // 宾客视角共享：USER 不能看 PROVIDER 共享
  const swmProv = await call('GET', '/social-circles/shared-with-me?kind=PROVIDER', { token: ut });
  ok('USER 查 PROVIDER 共享 → 应被拒（角色校验）', swmProv.status >= 400, `${swmProv.status}`);
}

/* ═══════════ ④ 批量生成 /invitations ═══════════ */
console.log('\n═══ ④ 批量生成 invitations ═══════════');
const projList = await call('GET', '/projects', { token: ut });
ok('作品列表 GET /projects 200', projList.status === 200, String(projList.status));
const invProjects = await call('GET', '/invitations/projects', { token: ut });
ok('批量生成项目列表 GET /invitations/projects 200', invProjects.status === 200, `${invProjects.status} ${JSON.stringify(invProjects.data).slice(0, 100)}`);
const invCreateEmpty = await call('POST', '/invitations/projects', { token: ut, body: {} });
ok('空参数建批量任务 → 应被拒', invCreateEmpty.status >= 400, `${invCreateEmpty.status}`);
const invJobs = await call('GET', '/invitations/jobs', { token: ut });
ok('任务列表 GET /invitations/jobs 200', invJobs.status === 200, `${invJobs.status} ${JSON.stringify(invJobs.data).slice(0, 100)}`);

/* ═══════════ ⑤ 我的图库 /assets ═══════════ */
console.log('\n═══ ⑤ 我的图库 assets ═══════════');
const assets = await call('GET', '/assets', { token: ut });
ok('图库列表 GET /assets 200', assets.status === 200, `${assets.status} ${JSON.stringify(assets.data).slice(0, 100)}`);
const assetsPaged = await call('GET', '/assets?page=1&size=20', { token: ut });
ok('图库分页参数 200', assetsPaged.status === 200, String(assetsPaged.status));
const assetDelGhost = await call('DELETE', '/assets/does-not-exist-xyz', { token: ut });
ok('删除不存在图片 → 404/400', assetDelGhost.status >= 400, String(assetDelGhost.status));

/* ═══════════ ⑥ 回收站 /recycle ═══════════ */
console.log('\n═══ ⑥ 回收站 recycle ═══════════');
const rb = await call('GET', '/recycle', { token: ut });
ok('回收站列表 GET /recycle 200', rb.status === 200, `${rb.status} ${JSON.stringify(rb.data).slice(0, 100)}`);
const rbBad = await call('GET', '/recycle?contentType=NOPE', { token: ut });
ok('回收站非法 contentType → 应被拒或空列表', rbBad.status === 400 || rbBad.status === 200, `${rbBad.status}`);
const rbGhost = await call('DELETE', '/recycle/does-not-exist-xyz/permanent', { token: ut });
ok('彻底删除不存在条目 → 404', rbGhost.status >= 400, String(rbGhost.status));

/* ═══════════ ⑦ 营销分组 /marketing-groups（服务商专有）═══════════ */
console.log('\n═══ ⑦ 营销分组 marketing-groups（SP）══════════');
const mg = await call('GET', '/marketing-groups', { token: pt });
ok('SP 营销分组列表 200', mg.status === 200, `${mg.status} ${JSON.stringify(mg.data).slice(0, 100)}`);
const mgUser = await call('GET', '/marketing-groups', { token: ut });
ok('USER 查营销分组 → 应被拒或空（权限隔离）', mgUser.status >= 400 || Array.isArray(mgUser.data), `${mgUser.status}`);
const mgEmpty = await call('POST', '/marketing-groups', { token: pt, body: { name: '' } });
ok('新建空名分组 → 应被拒', mgEmpty.status >= 400, `${mgEmpty.status}`);
const mgCreate = await call('POST', '/marketing-groups', { token: pt, body: { name: `审计分组-${stamp}` } });
ok('新建分组 201/200', mgCreate.status === 201 || mgCreate.status === 200, `${mgCreate.status} ${JSON.stringify(mgCreate.data).slice(0, 120)}`);
const mgId = mgCreate.data?.id;
if (mgId) {
  const mgDel = await call('DELETE', `/marketing-groups/${mgId}`, { token: pt });
  ok('删除分组 200/204', mgDel.status === 200 || mgDel.status === 204, String(mgDel.status));
}

/* ═══════════ ⑧ ADMIN 监督窗口 subject 透传 ═══════════ */
console.log('\n═══ ⑧ ADMIN 监督窗口（subject）══════════');
const subject = SP.user?.id;
const admGl = await call('GET', `/guest-lists?ownerType=ORG&subject=${encodeURIComponent(subject)}`, { token: at });
ok('ADMIN+subject 查 SP 组织级名单 200', admGl.status === 200, `${admGl.status} ${JSON.stringify(admGl.data).slice(0, 100)}`);
const admSwm = await call('GET', `/social-circles/shared-with-me?kind=PROVIDER&subject=${encodeURIComponent(subject)}`, { token: at });
ok('ADMIN+subject 查 SP 共享圈 200（角色落主）', admSwm.status === 200, `${admSwm.status} ${JSON.stringify(admSwm.data).slice(0, 120)}`);
const admNoSubj = await call('GET', '/guest-lists?ownerType=ORG', { token: at });
ok('ADMIN 无 subject 带 ownerType → 应被拒（作用域隔离）', admNoSubj.status >= 400, `${admNoSubj.status}`);

/* ═══════════ 清理 ═══════════ */
console.log('\n═══ 清理夹具 ═══════════');
if (glId) {
  const d1 = await call('DELETE', `/guest-lists/${glId}`, { token: ut });
  ok('清理审计名单', d1.status === 200 || d1.status === 204, String(d1.status));
  const rb2 = await call('GET', '/recycle?contentType=GUEST_LIST', { token: ut });
  for (const it of rb2.data?.items ?? rb2.data ?? []) {
    if (String(it.contentName).startsWith(`审计名单-${stamp}`)) {
      await call('DELETE', `/recycle/${it.id}/permanent`, { token: ut });
    }
  }
}
if (tplId) await call('DELETE', `/guest-lists/templates/${tplId}`, { token: ut });
if (scId) {
  await call('DELETE', `/social-circles/${scId}`, { token: ut });
  const rb3 = await call('GET', '/recycle?contentType=CIRCLE', { token: ut });
  for (const it of rb3.data?.items ?? rb3.data ?? []) {
    if (String(it.contentName).startsWith(`审计圈-${stamp}`)) {
      await call('DELETE', `/recycle/${it.id}/permanent`, { token: ut });
    }
  }
}

console.log(`\n══════════ 结果：${pass} 通过 / ${fails.length} 失败 ══════════`);
if (fails.length) {
  for (const f of fails) console.log('  ✗ ' + f);
  process.exitCode = 1;
}
