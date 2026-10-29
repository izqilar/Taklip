/**
 * 社交圈共享 E2E（Feature A 代客 / Feature B 共享给他人）
 * 覆盖：服务商检索、PROVIDER 共享 + 字段级隐私脱敏、取消共享、代客归属；
 *      guestVisible 字段下发、SHARED 圈非圈主视角按 guestVisible 过滤成员。
 * 运行：DATABASE_URL 不需；依赖运行中的 :3000。node scripts/_circle_share_e2e.cjs
 */
const BASE = process.env.BASE || 'http://127.0.0.1:3000';
const A = (t) => ({ Authorization: 'Bearer ' + t });

let pass = 0;
let fail = 0;
const ok = (cond, msg) => {
  if (cond) {
    pass++;
    console.log('  ✓', msg);
  } else {
    fail++;
    console.log('  ✗', msg);
  }
};

async function login(account, password) {
  const r = await fetch(BASE + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account, password }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error('login failed ' + account + ' ' + JSON.stringify(j));
  return j.accessToken;
}

async function jget(url, t) {
  const r = await fetch(BASE + url, { headers: A(t) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function jpost(url, t, body) {
  const r = await fetch(BASE + url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...A(t) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function jpatch(url, t, body) {
  const r = await fetch(BASE + url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...A(t) },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function jdel(url, t) {
  const r = await fetch(BASE + url, { method: 'DELETE', headers: A(t) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

(async () => {
  const ut = await login('13900001001', 'Test123456'); // 圈主（USER）
  const pt = await login('13800000001', 'dev123456'); // 服务商（SERVICE_PROVIDER APPROVED）
  const gt = await login('13900001002', 'Test123456'); // 宾客（USER）
  // 取宾客真实 userId（cuid，非手机号），用于将其加为圈内成员
  const meRes = await jget('/api/auth/me', gt);
  const gid = meRes.body?.user?.id || meRes.body?.id;
  ok(!!gid, 'guest real userId resolved');

  // 建 SHARED 圈 + 3 成员（圈主自身也会作为成员计入，故总数 = 3 + 1）
  const c = await jpost('/api/social-circles', ut, {
    name: 'E2E共享圈' + Date.now(),
    type: 'WEDDING',
    visibility: 'SHARED',
    members: [
      { name: '甲', phone: '13900002001', relation: 'FRIEND', unit: '甲公司' },
      { name: '乙', phone: '13900002002', relation: 'KIN', wechat: 'wx_yi' },
      { name: '丙', phone: '13900002003', relation: 'COLLEAGUE' },
    ],
  });
  ok(c.status === 201 || c.status === 200, 'create SHARED circle ' + c.status);
  const cid = c.body.id;
  /* 防泄漏（2026-10-24）：夹具创建后全程 try/finally，失败路径也彻底删除，
   * 否则泄漏的 SHARED 夹具圈会出现在所有用户的「可加入」区。 */
  let exitCode = 0;
  try {
  const detail = await jget('/api/social-circles/' + cid, ut);
  const addedMids = detail.body.members.filter((m) => !m.isCreator).map((m) => m.id);
  ok(addedMids.length === 3, 'circle has 3 added members (got ' + addedMids.length + ')');
  const mids = addedMids;

  // Feature A：检索服务商
  const sres = await jget('/api/social-circles/search-users?q=13800000001&role=SERVICE_PROVIDER', ut);
  ok(sres.status === 200 && sres.body.length >= 1, 'search provider by phone');
  const provId = sres.body[0].id;
  ok(sres.body[0].phoneMasked && sres.body[0].phoneMasked !== sres.body[0].phone, 'provider phone masked');

  // 模糊检索（缺陷 3 修复回归）：姓名大小写不敏感 / 昵称片段 / 手机号片段 / ID 片段
  const provName = sres.body[0].realName || sres.body[0].nickname || '';
  const frag = provName.slice(0, 3);
  const fuzzyCases = [
    [frag, '姓名片段（前 3 字）'],
    [frag.toUpperCase(), '姓名片段大写（大小写不敏感）'],
    ['138000', '手机号前缀'],
    ['0001', '手机号后缀'],
    ['dev_provider', 'ID 片段'],
  ];
  for (const [q, desc] of fuzzyCases) {
    const fr = await jget('/api/social-circles/search-users?q=' + encodeURIComponent(q) + '&role=SERVICE_PROVIDER', ut);
    ok(fr.status === 200 && fr.body.some((u) => u.id === provId), 'fuzzy search ' + desc + ' → ' + q);
  }

  // Feature A：共享 PROVIDER（仅 memberName + relation）
  const sh = await jpost('/api/social-circles/' + cid + '/shares', ut, {
    shareKind: 'PROVIDER',
    targetId: provId,
    fieldKeys: ['memberName', 'relation'],
  });
  ok(sh.status === 201 || sh.status === 200, 'share PROVIDER ' + sh.status);
  ok(sh.body.fieldKeys.length === 2, 'share records 2 fieldKeys');

  // 列表
  const ls = await jget('/api/social-circles/' + cid + '/shares', ut);
  ok(ls.status === 200 && ls.body.length === 1, 'listShares shows 1');
  ok(ls.body[0].targetName && ls.body[0].revokedAt === null, 'share active with targetName');

  // 代客：服务商 shared-with-me（按夹具圈定位，避免受其他历史共享记录影响）
  const swm = await jget('/api/social-circles/shared-with-me?kind=PROVIDER', pt);
  ok(swm.status === 200, 'provider sharedWithMe 200');
  const sc = (swm.body ?? []).find((s) => s.circle && s.circle.id === cid) ?? null;
  ok(!!sc, 'provider sharedWithMe contains the shared circle');
  ok(sc && sc.owner && sc.owner.realName, 'owner attribution present');
  ok(sc && sc.readOnly === true, 'provider view readOnly');
  ok(sc && sc.members.length >= 3, 'provider sees all circle members (got ' + (sc ? sc.members.length : -1) + ')');
  // 隐私：仅 memberName/relation 可见，phone/wechat/unit 脱敏为 null
  const allVisible = (sc ? sc.members : []).flatMap((m) =>
    Object.keys(m).filter((k) => m[k] != null && !['id', 'circleId', 'status', 'joinSource', 'isCreator'].includes(k)),
  );
  ok(allVisible.includes('memberName'), 'provider sees memberName (shared field)');
  ok((sc ? sc.members : []).some((m) => m.relation), 'provider sees relation (shared field)');
  ok(!allVisible.includes('phone') && !allVisible.includes('wechat') && !allVisible.includes('unit'), 'provider hidden fields nulled (privacy)');

  // 取消共享
  const rv = await jdel('/api/social-circles/' + cid + '/shares/' + sh.body.id, ut);
  ok(rv.status === 200, 'revoke share ' + rv.status);
  const swm2 = await jget('/api/social-circles/shared-with-me?kind=PROVIDER', pt);
  const sc2 = (swm2.body ?? []).find((s) => s.circle && s.circle.id === cid) ?? null;
  ok(!sc2, 'after revoke provider no longer sees this circle');

  // Feature B：guestVisible 下发 + 过滤
  // 把乙/丙 设为对宾客可见，甲 不可见
  const setG = async (mid, v) => {
    const r = await jpatch('/api/social-circles/' + cid + '/members/' + mid, ut, { guestVisible: v });
    ok(r.status === 200, 'set guestVisible=' + v + ' ' + r.status);
  };
  await setG(mids[1], true);
  await setG(mids[2], true);
  await setG(mids[0], false);

  // 圈主视角：guestVisible 字段下发，且看到全部（含圈主自身）
  const ownerDetail = await jget('/api/social-circles/' + cid, ut);
  const byId = Object.fromEntries(ownerDetail.body.members.map((m) => [m.id, m]));
  ok(byId[mids[0]].guestVisible === false && byId[mids[1]].guestVisible === true, 'owner sees guestVisible flags');
  ok(ownerDetail.body.members.length === mids.length + 1, 'owner sees all members (+self)');

  // 添加宾客（真实 userId）为圈内成员，再以其视角拉详情 → 仅 guestVisible 成员可见
  const addG = await jpost('/api/social-circles/' + cid + '/members', ut, {
    members: [{ userId: gid, name: '宾客二', relation: 'FRIEND' }],
  });
  ok(addG.status === 201 || addG.status === 200, 'add guest member ' + addG.status);

  const guestDetail = await jget('/api/social-circles/' + cid, gt);
  ok(guestDetail.status === 200, 'guest can view shared circle');
  const guestVisibleMembers = guestDetail.body.members || [];
  ok(guestVisibleMembers.length === 2, 'guest sees only 2 guestVisible members (got ' + guestVisibleMembers.length + ')');
  const gnames = guestVisibleMembers.map((m) => m.memberName).sort();
  ok(gnames.includes('乙') && gnames.includes('丙') && !gnames.includes('甲'), 'guest sees 乙/丙 not 甲');

  console.log(`\nRESULT pass=${pass} fail=${fail}`);
    exitCode = fail === 0 ? 0 : 1;
  } finally {
    /* 防泄漏收尾：软删 + 彻底删除夹具圈（含共享行 / 成员行，走修复后的 purge 链路） */
    try {
      await jdel('/api/social-circles/' + cid, ut);
      await jdel('/api/social-circles/' + cid + '/permanent', ut);
    } catch { /* 清理异常不遮蔽原始结果 */ }
  }
  process.exit(exitCode);
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
