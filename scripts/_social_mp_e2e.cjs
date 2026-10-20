/**
 * P4 微信小程序模块（WechatMpModule）端到端验证（纯 HTTP，模拟小程序端）。
 *
 * 链路：USER 登录 → 建活动(PARTY) → 导入宾客(含预备用户 + 已绑定用户两类) → 发布(生成 inviteCode)
 *      → mp/login(dev code) → entry → rsvp → subscribe → GET /i/ 个性化 → POST /i/.../view 幂等
 *      → openid 回访幂等 → 无效 inviteCode 404 → 缺令牌 401 → 手机号命中升格(isSelf)。
 *
 * 前置：:3000 在跑；种子账号 13900001001 / Test123456。
 */
const API = 'http://localhost:3000/api';
const results = [];
function ok(name, pass, extra) {
  results.push({ name, pass, extra });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${extra !== undefined ? '  → ' + (typeof extra === 'object' ? JSON.stringify(extra) : extra) : ''}`);
}
const j = async (res) => {
  const t = await res.text();
  try { return JSON.parse(t); } catch { return { __raw: t }; }
};

(async () => {
  // 0) USER 登录 + 取本人信息
  const loginRes = await fetch(`${API}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account: '13900001001', password: 'Test123456' }),
  });
  const tok = await j(loginRes);
  const meRes = await fetch(`${API}/auth/me`, { headers: { Authorization: 'Bearer ' + tok.accessToken } });
  const me = await j(meRes);
  ok('USER 登录成功', !!tok.accessToken);
  ok('取得本人 id/phone', !!me.id && !!me.phone, me.phone);

  // 1) 建活动（非婚礼，便于宾客姓名校验通过）
  const createRes = await fetch(`${API}/social-activities`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok.accessToken },
    body: JSON.stringify({ title: 'E2E小程序活动-' + Date.now(), type: 'PARTY', activityDate: '2027-06-01T10:00' }),
  });
  const act = await j(createRes);
  ok('创建活动', !!act.id, act.id);
  const activityId = act.id;

  // 2) 导入宾客：A=预备用户(无 userId)；B=已绑定本人(userId)
  const impRes = await fetch(`${API}/social-activities/${activityId}/guests/import`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok.accessToken },
    body: JSON.stringify({ guests: [{ name: '小程序宾客A' }, { name: '小程序宾客B', userId: me.id }] }),
  });
  const imp = await j(impRes);
  ok('导入两位宾客', imp.added === 2, imp);

  // 3) 发布（生成 inviteCode）
  const pubRes = await fetch(`${API}/social-activities/${activityId}/publish`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + tok.accessToken },
  });
  const pub = await j(pubRes);
  ok('发布活动进入 COLLECTING', pub.status === 'COLLECTING', pub.status);

  // 4) 取宾客列表，按姓名取 inviteCode
  const gRes = await fetch(`${API}/social-activities/${activityId}/guests`, { headers: { Authorization: 'Bearer ' + tok.accessToken } });
  const guests = await j(gRes);
  const guestA = guests.find((g) => g.guestName === '小程序宾客A');
  const guestB = guests.find((g) => g.guestName === '小程序宾客B');
  ok('取到宾客A inviteCode', !!guestA && !!guestA.id, guestA && guestA.id);
  const icA = guestA.inviteCode;
  const icB = guestB.inviteCode;

  // 5) mp/login（A：dev code 仅 openid）
  const loginA = await fetch(`${API}/mp/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: 'dev_guest_A', inviteCode: icA }),
  });
  const mpA = await j(loginA);
  ok('mp/login 返回会话令牌', !!mpA.token, mpA.token && mpA.token.slice(0, 12) + '…');
  ok('预备用户 isSelf=false', mpA.isSelf === false, mpA.isSelf);
  const tokenA = mpA.token;

  // 6) entry
  const entryA = await fetch(`${API}/mp/activity/entry?activityId=${activityId}&inviteCode=${icA}`, { headers: { Authorization: 'Bearer ' + tokenA } });
  const entA = await j(entryA);
  ok('entry 返回活动信息', entA.activity && entA.activity.id === activityId && entA.isSelf === false, entA.activity && entA.activity.title);

  // 7) rsvp（A：attend=true，不传手机号 → 维持预备）
  const rsvpA = await fetch(`${API}/mp/rsvp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tokenA },
    body: JSON.stringify({ activityId, inviteCode: icA, attend: true, companions: 2, note: '携2人出席' }),
  });
  const rvA = await j(rsvpA);
  ok('rsvp 提交成功', rvA.rsvpSubmitted === true && rvA.rsvpData && rvA.rsvpData.attend === true, rvA.rsvpData);
  ok('rsvp 不传手机号仍预备(isSelf false)', rvA.isSelf === false, rvA.isSelf);

  // 8) subscribe
  const subA = await fetch(`${API}/mp/subscribe`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tokenA },
    body: JSON.stringify({ activityId, inviteCode: icA, templateId: 'WX_TPL_DEMO' }),
  });
  const sbA = await j(subA);
  ok('subscribe 授权落库', sbA.ok === true && sbA.subscribeAuth === true, sbA);

  // 9) GET /i/ 个性化数据
  const invA = await fetch(`${API}/i/${activityId}/${icA}`, { headers: { Authorization: 'Bearer ' + tokenA } });
  const ivA = await j(invA);
  ok('/i/ 返回活动与宾客变量', ivA.activity && ivA.guest && ivA.guest.guestId === guestA.id, ivA.guest && ivA.guest.guestName);
  ok('/i/ 含 guest_name 变量', ivA.variables && ivA.variables.guest_name === '小程序宾客A', ivA.variables && ivA.variables.guest_name);

  // 10) view 幂等
  const v1 = await fetch(`${API}/i/${activityId}/${icA}/view`, { method: 'POST', headers: { Authorization: 'Bearer ' + tokenA } });
  const v1d = await j(v1);
  ok('view 首次写 firstViewedAt', !!v1d.firstViewedAt, v1d.firstViewedAt);
  const v2 = await fetch(`${API}/i/${activityId}/${icA}/view`, { method: 'POST', headers: { Authorization: 'Bearer ' + tokenA } });
  const v2d = await j(v2);
  ok('view 幂等（二次不覆盖）', v2d.firstViewedAt === v1d.firstViewedAt, v2d.firstViewedAt);

  // 11) openid 回访：同一 dev code 再次登录 → 命中既有 wxOpenid → 同一令牌/宾客
  const loginA2 = await fetch(`${API}/mp/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: 'dev_guest_A', inviteCode: icA }),
  });
  const mpA2 = await j(loginA2);
  ok('openid 回访幂等(isSelf 一致)', mpA2.isSelf === false && mpA2.guestId === mpA.guestId, mpA2.guestId);

  // 12) 无效 inviteCode → 404
  const badLogin = await fetch(`${API}/mp/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: 'dev_x', inviteCode: 'no_such_code_zzz' }),
  });
  ok('无效邀请码 404 INVITE_CODE_INVALID', badLogin.status === 404, badLogin.status);

  // 13) 缺令牌访问受保护接口 → 401
  const noTok = await fetch(`${API}/mp/activity/entry?activityId=${activityId}&inviteCode=${icA}`);
  ok('缺令牌 401', noTok.status === 401, noTok.status);

  // 14) B：已绑定 userId 的宾客登录 → isSelf=true
  const loginB = await fetch(`${API}/mp/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: 'dev_guest_B', inviteCode: icB }),
  });
  const mpB = await j(loginB);
  ok('已绑定用户 isSelf=true', mpB.isSelf === true, mpB.isSelf);

  // 15) A：rsvp 传本人手机号 → 命中 User 升格(isSelf=true)
  const rsvpPhone = await fetch(`${API}/mp/rsvp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tokenA },
    body: JSON.stringify({ activityId, inviteCode: icA, attend: true, phone: me.phone }),
  });
  const rvP = await j(rsvpPhone);
  ok('rsvp 手机号命中 User 升格 isSelf=true', rvP.isSelf === true, rvP.isSelf);

  await new Promise((r) => setTimeout(r, 300));
  const failed = results.filter((r) => !r.pass);
  console.log('\n==== 汇总 ====');
  console.log(`total=${results.length} pass=${results.length - failed.length} fail=${failed.length}`);
  if (failed.length) console.log('FAILED:', failed.map((f) => f.name).join(' | '));
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
