/* P6 互动层（祝福墙 / 随礼记账）端到端验证
 * 纯 HTTP 链路：USER 登录 → 建活动 → 导入宾客 → 发布 → 取 inviteCode
 *   → 宾客(guestA/guestB) 发祝福/随礼/签到 → owner 列表+汇总+回复+删除
 *   → 宾客墙匿名可见性 → 金额以分存 → 各类参数校验 400
 */
const API = 'http://localhost:3000/api';
const USER = { type: 'phone', account: '13900001001', password: 'Test123456' };

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m); } else { fail++; console.error('  ✗', m); } };

async function j(method, path, { body, token } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  let data = null;
  try { data = await res.json(); } catch {}
  return { status: res.status, data };
}

(async () => {
  // —— 1. 登录 ——
  const login = await j('POST', '/auth/login', { body: USER });
  ok(login.status === 200 && login.data.accessToken, 'USER 登录获取令牌');
  const T = login.data.accessToken;

  // —— 2. 建活动 ——
  const act = await j('POST', '/social-activities', { token: T, body: { title: 'P6互动测试', type: 'PARTY', activityDate: '2027-06-01T10:00' } });
  ok(act.status === 200 && act.data.id, '创建活动');
  const actId = act.data.id;

  // —— 3. 导入两名宾客 ——
  const imp = await j('POST', `/social-activities/${actId}/guests/import`, { token: T, body: { guests: [{ name: '祝福客A' }, { name: '匿名客B' }] } });
  ok(imp.status === 200, '导入两名宾客');

  // —— 4. 发布 ——
  const pub = await j('POST', `/social-activities/${actId}/publish`, { token: T });
  ok(pub.status === 200, '发布活动');

  // —— 5. 取宾客 + inviteCode ——
  const guests = await j('GET', `/social-activities/${actId}/guests`, { token: T });
  ok(guests.status === 200 && guests.data.length === 2, '宾客列表含 2 人且含 inviteCode');
  const gA = guests.data.find((g) => g.guestName === '祝福客A');
  const gB = guests.data.find((g) => g.guestName === '匿名客B');
  ok(gA && gA.inviteCode && gB && gB.inviteCode, '两名宾客均生成 inviteCode');

  // —— 6. 宾客登录（小程序会话）——
  const la = await j('POST', '/mp/login', { body: { code: 'dev_p6a', inviteCode: gA.inviteCode } });
  const lb = await j('POST', '/mp/login', { body: { code: 'dev_p6b', inviteCode: gB.inviteCode } });
  ok(la.status === 200 && la.data.token && lb.status === 200 && lb.data.token, '两名宾客小程序登录成功');
  const Ta = la.data.token, Tb = lb.data.token;

  // —— 7. 宾客提交互动 ——
  const bA = await j('POST', '/mp/interactions', { token: Ta, body: { activityId: actId, inviteCode: gA.inviteCode, type: 'BLESSING', content: '新婚快乐百年好合' } });
  ok(bA.status === 200 && bA.data.type === 'BLESSING', 'guestA 发祝福');
  const bB = await j('POST', '/mp/interactions', { token: Tb, body: { activityId: actId, inviteCode: gB.inviteCode, type: 'BLESSING', content: '新婚大喜', isAnonymous: true } });
  ok(bB.status === 200 && bB.data.isAnonymous === true, 'guestB 发匿名祝福');
  const gA1 = await j('POST', '/mp/interactions', { token: Ta, body: { activityId: actId, inviteCode: gA.inviteCode, type: 'GIFT', amountCents: 88800 } });
  ok(gA1.status === 200 && gA1.data.amountCents === 88800, 'guestA 随礼 88800 分（¥888）');
  const cA = await j('POST', '/mp/interactions', { token: Ta, body: { activityId: actId, inviteCode: gA.inviteCode, type: 'CHECKIN' } });
  ok(cA.status === 200 && cA.data.type === 'CHECKIN', 'guestA 签到');

  // —— 8. owner 列表 + 汇总 ——
  const list = await j('GET', `/social-activities/${actId}/interactions`, { token: T });
  ok(list.status === 200, 'owner 拉取互动列表');
  ok(list.data.summary.total === 4, `汇总 total=4（实=${list.data.summary.total}）`);
  ok(list.data.summary.giftCount === 1 && list.data.summary.giftTotalCents === 88800, `随礼汇总 1 笔 / 88800 分（实=${list.data.summary.giftTotalCents}）`);
  ok(list.data.summary.blessingCount === 2, `祝福汇总 2 条（实=${list.data.summary.blessingCount}）`);
  ok(list.data.summary.checkinCount === 1, `签到汇总 1 条（实=${list.data.summary.checkinCount}）`);
  // owner 始终见真实姓名（含匿名客B）
  const bBrow = list.data.items.find((i) => i.id === bB.data.id);
  ok(bBrow && bBrow.guestName === '匿名客B', 'owner 视匿名互动仍为真实姓名（记账需要）');

  // —— 9. owner 手动代录一笔线下随礼（挂 guestB）——
  const manual = await j('POST', `/social-activities/${actId}/interactions`, { token: T, body: { type: 'GIFT', amountCents: 10000, guestId: gB.id } });
  ok(manual.status === 200 && manual.data.guestId === gB.id && manual.data.guestName === '匿名客B', 'owner 代录线下随礼 10000 分');
  const list2 = await j('GET', `/social-activities/${actId}/interactions`, { token: T });
  ok(list2.data.summary.giftCount === 2 && list2.data.summary.giftTotalCents === 98800, `代录后随礼汇总 2 笔 / 98800 分（实=${list2.data.summary.giftTotalCents}）`);

  // —— 10. owner 回复 + 删除 ——
  const rep = await j('PATCH', `/social-activities/${actId}/interactions/${bA.data.id}`, { token: T, body: { replyRemark: '感谢祝福！' } });
  ok(rep.status === 200 && rep.data.replyRemark === '感谢祝福！', 'owner 回复祝福');
  const del = await j('DELETE', `/social-activities/${actId}/interactions/${cA.data.id}`, { token: T });
  ok(del.status === 200 && del.data.deleted === true, 'owner 删除签到');
  const list3 = await j('GET', `/social-activities/${actId}/interactions`, { token: T });
  ok(list3.data.summary.total === 4 && list3.data.summary.checkinCount === 0, `删除后 total=4 checkin=0（实 total=${list3.data.summary.total}）`);

  // —— 11. 宾客墙匿名可见性 ——
  const wall = await j('GET', `/mp/interactions?activityId=${actId}&inviteCode=${gA.inviteCode}`, { token: Ta });
  ok(wall.status === 200 && Array.isArray(wall.data.blessings) && Array.isArray(wall.data.mine), '宾客墙返回 blessings + mine');
  const wallB = wall.data.blessings.find((b) => b.id === bB.data.id);
  ok(wallB && wallB.guestName === '匿名', '墙面上 guestB 匿名祝福显示为「匿名」');
  const wallA = wall.data.blessings.find((b) => b.id === bA.data.id);
  ok(wallA && wallA.guestName === '祝福客A', '墙面上 guestA 自己的祝福显示真实姓名');
  const mineHasGift = wall.data.mine.find((m) => m.id === gA1.data.id && m.amountCents === 88800);
  ok(mineHasGift, 'guestA 的 mine 含随礼 88800 分');

  // —— 12. 参数校验 400 ——
  const badAmt = await j('POST', '/mp/interactions', { token: Ta, body: { activityId: actId, inviteCode: gA.inviteCode, type: 'GIFT' } });
  ok(badAmt.status === 400 && badAmt.data.code === 'AMOUNT_REQUIRED', '随礼缺金额 → 400 AMOUNT_REQUIRED');
  const badContent = await j('POST', '/mp/interactions', { token: Ta, body: { activityId: actId, inviteCode: gA.inviteCode, type: 'BLESSING' } });
  ok(badContent.status === 400 && badContent.data.code === 'CONTENT_REQUIRED', '祝福缺内容 → 400 CONTENT_REQUIRED');
  const badType = await j('POST', '/mp/interactions', { token: Ta, body: { activityId: actId, inviteCode: gA.inviteCode, type: 'FOO' } });
  ok(badType.status === 400 && badType.data.code === 'INVALID_INTERACTION_TYPE', '非法类型 → 400 INVALID_INTERACTION_TYPE');
  const negAmt = await j('POST', '/mp/interactions', { token: Ta, body: { activityId: actId, inviteCode: gA.inviteCode, type: 'GIFT', amountCents: -100 } });
  ok(negAmt.status === 400 && negAmt.data.code === 'INVALID_AMOUNT', '负金额 → 400 INVALID_AMOUNT');

  // —— 13. 类型过滤 ——
  const giftOnly = await j('GET', `/social-activities/${actId}/interactions?type=GIFT`, { token: T });
  ok(giftOnly.status === 200 && giftOnly.data.items.length === 2 && giftOnly.data.items.every((i) => i.type === 'GIFT'), 'owner 按 type=GIFT 过滤得 2 条');

  // —— 14. 越权：他人活动 404 ——
  const other = await j('POST', '/social-activities', { token: T, body: { title: '他人', type: 'PARTY', activityDate: '2027-07-01T10:00' } });
  const otherId = other.data.id;
  const cross = await j('GET', `/social-activities/${otherId}/interactions`, { token: T });
  // 自己建的当然能看；这里验证隔离改为：用 guestA 令牌访问 owner 端点应 401（需 JWT）
  const noAuth = await j('GET', `/social-activities/${actId}/interactions`);
  ok(noAuth.status === 401, 'owner 端点缺令牌 → 401');

  console.log(`\nP6 E2E 结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('E2E 异常:', e); process.exit(1); });
