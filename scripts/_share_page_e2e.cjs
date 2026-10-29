/**
 * 「社交圈名单共享」详情页 + 归属单选改造 · 服务端 E2E（2026-10-23）
 *
 * 覆盖本轮五项改造的服务端真值：
 *  A. GET /api/social-circles/shares/mine —— 我发起的全局有效共享清单
 *     （含 circleName / targetName / fieldKeys；revokedAt=null；软删圈滤除；非 owner 不可见）
 *  B. 共享接收方（服务商）视角：shared-with-me 只读 + 字段级隐私脱敏；
 *     服务商对共享圈无任何写权限（改成员 / 删圈 / 看共享清单一律拒）
 *  C. ADMIN + subject 监督窗口与真实 SP 数据管线同步（guest-lists / shared-with-me 同源）；
 *     ADMIN 无 subject 携 ownerType → 400 FORBIDDEN_OWNER_TYPE（隔离不弱化）
 *  D. 归属单选服务端放宽：CLIENT 未指定 clientId → 组织级代客总览
 *     （POST 允许无 clientId 建单；GET 可见；GET :id?ownerType=CLIENT 可加载——修复编辑 404 的根因；
 *      不带 ownerType 时回落 SELF 作用域 → 404，复现缺陷 5 根因）
 *  E. 普通 USER 无权使用 ownerType=CLIENT/ORG（400）
 *
 * 运行：依赖运行中的 :3000（node dist/main）。DATABASE_URL 不需要（走 HTTP）。
 *   node scripts/_share_page_e2e.cjs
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
async function jput(url, t, body) {
  const r = await fetch(BASE + url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...A(t) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function jpatch(url, t, body) {
  const r = await fetch(BASE + url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...A(t) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function jdel(url, t) {
  const r = await fetch(BASE + url, { method: 'DELETE', headers: A(t) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

/** 彻底删除回收站条目（按内容名匹配，幂等） */
async function purgeRecycleByName(token, contentType, name) {
  const rb = await jget(`/api/recycle?contentType=${contentType}`, token);
  const items = rb.body?.items ?? rb.body ?? [];
  for (const it of items) {
    if (it.contentName === name) await jdel(`/api/recycle/${it.id}/permanent`, token);
  }
}

/** 业务错误码兼容两种序列化形态：{code,message} 或 {message:{code,message}} */
const errCode = (body) => body?.code ?? body?.message?.code ?? '';

(async () => {
  const ut = await login('13900001001', 'Test123456'); // 圈主（USER）
  const pt = await login('13800000001', 'dev123456'); // 服务商（SERVICE_PROVIDER APPROVED）
  const at = await login('13800000002', 'dev123456'); // 平台管理员（ADMIN）
  const gt = await login('13900001002', 'Test123456'); // 普通用户（USER）
  const meRes = await jget('/api/auth/me', pt);
  const spId = meRes.body?.user?.id || meRes.body?.id;
  ok(!!spId, 'provider userId resolved');

  /* ── 夹具：SHARED 圈 + 3 成员 ── */
  const stamp = Date.now();
  const circleName = `E2E共享页-${stamp}`;
  /* 防泄漏（2026-10-24）：全程 try/finally，失败/中断路径也清理夹具，
   * 否则泄漏的 SHARED 夹具圈会出现在所有用户的「可加入」区（历史事故根因）。 */
  let cid;
  let orgId;
  let clId;
  let orgName;
  let clientName;
  let exitCode = 0;
  try {
  const c = await jpost('/api/social-circles', ut, {
    name: circleName,
    type: 'WEDDING',
    visibility: 'SHARED',
    members: [
      { name: '甲', phone: '13900002011', relation: 'FRIEND', unit: '甲公司' },
      { name: '乙', phone: '13900002012', relation: 'KIN', wechat: 'wx_yi' },
      { name: '丙', phone: '13900002013', relation: 'COLLEAGUE' },
    ],
  });
  ok(c.status === 201 || c.status === 200, 'create SHARED circle ' + c.status);
  cid = c.body.id;

  /* ═══ A. shares/mine：我发起的全局有效共享清单 ═══ */
  console.log('\n=== A · GET /social-circles/shares/mine ===');
  const sh = await jpost('/api/social-circles/' + cid + '/shares', ut, {
    shareKind: 'PROVIDER',
    targetId: spId,
    fieldKeys: ['memberName', 'relation'],
  });
  ok(sh.status === 200 || sh.status === 201, 'share PROVIDER ' + sh.status);
  const shareId = sh.body.id;

  const mine = await jget('/api/social-circles/shares/mine', ut);
  const mineArr = Array.isArray(mine.body) ? mine.body : [];
  const row = mineArr.find((s) => s.id === shareId) ?? null;
  ok(!!row, 'shares/mine 含该共享（ownerId=发起用户）');
  ok(row?.circleId === cid && row?.circleName === circleName, 'shares/mine 带 circleName（跨圈全局列表）', JSON.stringify(row?.circleName));
  ok(row?.shareKind === 'PROVIDER' && !!row?.targetName, 'shares/mine 带 shareKind + targetName');
  ok(Array.isArray(row?.fieldKeys) && row.fieldKeys.length === 2, 'shares/mine 带 fieldKeys（2 项）');
  ok(row?.revokedAt == null, 'shares/mine 仅返回有效共享（revokedAt 为空）');

  const mineSp = await jget('/api/social-circles/shares/mine', pt);
  const mineSpArr = Array.isArray(mineSp.body) ? mineSp.body : [];
  ok(!mineSpArr.some((s) => s.id === shareId), '服务商（target 非 owner）shares/mine 不含该共享');

  /* ═══ B. 接收方视角：只读 + 隐私脱敏 + 禁写 ═══ */
  console.log('\n=== B · 服务商接收方视角（只读 / 脱敏 / 禁写）===');
  const swm = await jget('/api/social-circles/shared-with-me?kind=PROVIDER', pt);
  const sc = (swm.body ?? []).find((s) => s.circle && s.circle.id === cid) ?? null;
  ok(!!sc, 'provider shared-with-me 含该共享圈');
  ok(sc?.readOnly === true, '服务商视角 readOnly');
  ok(sc?.owner && !!sc.owner.realName, '归属 = 发起用户（owner 归因）');
  ok(sc && sc.members.length >= 3, '成员按共享范围下发（≥3）');
  const visibleKeys = (sc ? sc.members : []).flatMap((m) =>
    Object.keys(m).filter((k) => m[k] != null && !['id', 'circleId', 'status', 'joinSource', 'isCreator'].includes(k)),
  );
  ok(visibleKeys.includes('memberName') && (sc ? sc.members : []).some((m) => m.relation), '已共享字段可见（memberName / relation）');
  ok(!visibleKeys.includes('phoneMasked') && !visibleKeys.includes('wechat') && !visibleKeys.includes('unit'), '未共享字段脱敏为空（phone / wechat / unit）');

  // 补勾联系电话（phone → 视图键 phoneMasked 映射回归：勾了必须能看到脱敏号）
  const againPhone = await jpost('/api/social-circles/' + cid + '/shares', ut, {
    shareKind: 'PROVIDER',
    targetId: spId,
    fieldKeys: ['memberName', 'relation', 'phone'],
  });
  ok(againPhone.status === 200 && againPhone.body.fieldKeys.includes('phone'), '补勾 phone 字段成功 ' + againPhone.status);
  const swmPhone = await jget('/api/social-circles/shared-with-me?kind=PROVIDER', pt);
  const scPhone = (swmPhone.body ?? []).find((s) => s.circle && s.circle.id === cid) ?? null;
  const masked = (scPhone ? scPhone.members : []).map((m) => m.phoneMasked).filter(Boolean);
  ok(masked.length >= 1 && masked.every((p) => /^\d{3}\*{7}\d{4}$/.test(String(p))), 'phone 共享后服务商看到脱敏号码（139****xxxx）', JSON.stringify(masked.slice(0, 2)));
  const visKeys2 = (scPhone ? scPhone.members : []).flatMap((m) =>
    Object.keys(m).filter((k) => m[k] != null && !['id', 'circleId', 'status', 'joinSource', 'isCreator'].includes(k)),
  );
  ok(!visKeys2.includes('wechat') && !visKeys2.includes('unit') && !visKeys2.includes('extra'), '补勾 phone 后 wechat / unit / extra 仍抹除');

  // 非标准格式手机号（成员入口只 trim 不校验格式）不得明文泄露：保守脱敏回归
  const detail = await jget('/api/social-circles/' + cid, ut);
  const firstMid = (detail.body.members ?? []).find((m) => !m.isCreator)?.id ?? '';
  const oddPatch = await jpatch('/api/social-circles/' + cid + '/members/' + firstMid, ut, { phone: '1390000201100' });
  ok(oddPatch.status === 200, '圈主可改成员联系电话 ' + oddPatch.status);
  const swmOdd = await jget('/api/social-circles/shared-with-me?kind=PROVIDER', pt);
  const scOdd = (swmOdd.body ?? []).find((s) => s.circle && s.circle.id === cid) ?? null;
  const oddMasked = (scOdd ? scOdd.members : []).map((m) => m.phoneMasked).filter(Boolean);
  ok(
    oddMasked.length >= 1 && oddMasked.every((p) => !String(p).includes('0201100') && /\*/.test(String(p))),
    '非标准格式号码保守脱敏（12 位号不明文泄露）',
    JSON.stringify(oddMasked.slice(0, 2)),
  );
  const spPatch = await jpatch('/api/social-circles/' + cid + '/members/' + firstMid, pt, { guestVisible: true });
  ok(spPatch.status === 403 || spPatch.status === 404, '服务商改共享圈成员被拒 ' + spPatch.status);
  const spDel = await jdel('/api/social-circles/' + cid, pt);
  ok(spDel.status === 403 || spDel.status === 404, '服务商删共享圈被拒 ' + spDel.status);
  const spShares = await jget('/api/social-circles/' + cid + '/shares', pt);
  ok(spShares.status === 403 || spShares.status === 404, '服务商看共享圈共享清单被拒 ' + spShares.status);

  /* ═══ C. ADMIN + subject 监督窗口与真实 SP 同源 ═══ */
  console.log('\n=== C · ADMIN+subject 监督窗口（两端管线同步）===');
  const admSwm = await jget('/api/social-circles/shared-with-me?kind=PROVIDER&subject=' + encodeURIComponent(spId), at);
  const admSc = (admSwm.body ?? []).find((s) => s.circle && s.circle.id === cid) ?? null;
  ok(!!admSc, 'ADMIN+subject shared-with-me 可见该共享圈（监督窗口同步）');
  ok(admSc?.readOnly === true, 'ADMIN+subject 视角同样只读');

  // 服务商自建 ORG 名单：ADMIN+subject 应可见（真实 SP 与监督窗口同一 listWhere）
  orgName = `E2E自营名单-${stamp}`;
  const orgCreate = await jpost('/api/guest-lists?ownerType=ORG', pt, { name: orgName });
  ok(orgCreate.status === 201 || orgCreate.status === 200, 'SP 建 ORG 名单 ' + orgCreate.status);
  orgId = orgCreate.body.id;
  const admOrg = await jget('/api/guest-lists?ownerType=ORG&subject=' + encodeURIComponent(spId), at);
  ok(admOrg.status === 200 && (admOrg.body ?? []).some((r) => r.id === orgId), 'ADMIN+subject 可见 SP 的 ORG 名单');

  const admNoSubj = await jget('/api/guest-lists?ownerType=ORG', at);
  ok(admNoSubj.status === 400 && errCode(admNoSubj.body) === 'FORBIDDEN_OWNER_TYPE', 'ADMIN 无 subject 携 ownerType → 400 FORBIDDEN_OWNER_TYPE', admNoSubj.status + ' ' + JSON.stringify(admNoSubj.body));

  /* ═══ D. 归属单选：CLIENT 无 clientId → 组织级代客总览 ═══ */
  console.log('\n=== D · CLIENT 组织级放宽（归属单选服务端真值）===');
  clientName = `E2E代客名单-${stamp}`;
  const clCreate = await jpost('/api/guest-lists?ownerType=CLIENT', pt, { name: clientName });
  ok(clCreate.status === 201 || clCreate.status === 200, 'CLIENT 无 clientId 可建单 ' + clCreate.status + ' ' + JSON.stringify(clCreate.body));
  clId = clCreate.body.id;
  ok(!!clId, '返回新名单 id');

  const clList = await jget('/api/guest-lists?ownerType=CLIENT', pt);
  ok(clList.status === 200 && (clList.body ?? []).some((r) => r.id === clId), 'CLIENT 组织级总览可见新名单（不限客户）');

  const clNoScope = await jget('/api/guest-lists/' + clId, pt);
  ok(clNoScope.status === 404, '不带 ownerType 回落 SELF 作用域 → 404（缺陷 5 根因复现）', String(clNoScope.status));

  const clDetail = await jget('/api/guest-lists/' + clId + '?ownerType=CLIENT', pt);
  ok(clDetail.status === 200 && clDetail.body?.name === clientName, 'GET :id?ownerType=CLIENT 正确加载（修复编辑 404）', clDetail.status + ' ' + JSON.stringify(clDetail.body?.name));

  const clRecords = await jget('/api/guest-lists/' + clId + '/records?ownerType=CLIENT', pt);
  ok(clRecords.status === 200, 'GET :id/records?ownerType=CLIENT 200（编辑器记录加载）', String(clRecords.status));

  const clRename = await jput('/api/guest-lists/' + clId + '?ownerType=CLIENT', pt, { name: clientName + '-改' });
  ok(clRename.status === 200 && clRename.body?.name === clientName + '-改', 'PUT :id?ownerType=CLIENT 可保存（编辑器保存链路）', clRename.status + ' ' + JSON.stringify(clRename.body?.name));

  const admClient = await jget('/api/guest-lists?ownerType=CLIENT&subject=' + encodeURIComponent(spId), at);
  ok(admClient.status === 200 && (admClient.body ?? []).some((r) => r.id === clId), 'ADMIN+subject 可见 SP 的 CLIENT 代客总览');

  /* ═══ E. 普通 USER 无权组织/代客归属 ═══ */
  console.log('\n=== E · 权限边界 ===');
  const userClient = await jget('/api/guest-lists?ownerType=CLIENT', gt);
  ok(userClient.status === 400 && errCode(userClient.body) === 'FORBIDDEN_OWNER_TYPE', 'USER ownerType=CLIENT → 400 FORBIDDEN_OWNER_TYPE', userClient.status + ' ' + JSON.stringify(userClient.body));
  const userOrg = await jget('/api/guest-lists?ownerType=ORG', gt);
  ok(userOrg.status === 400 && errCode(userOrg.body) === 'FORBIDDEN_OWNER_TYPE', 'USER ownerType=ORG → 400 FORBIDDEN_OWNER_TYPE', userOrg.status);

  /* ═══ A2. 取消共享 / 恢复共享 / 软删圈滤除 ═══ */
  console.log('\n=== A2 · 取消共享 → 恢复 → 软删圈滤除 ===');
  const rv = await jdel('/api/social-circles/' + cid + '/shares/' + shareId, ut);
  ok(rv.status === 200, 'revoke share ' + rv.status);
  const mine2 = await jget('/api/social-circles/shares/mine', ut);
  ok(!(Array.isArray(mine2.body) ? mine2.body : []).some((s) => s.id === shareId), '取消后 shares/mine 不再含该共享');
  const swm2 = await jget('/api/social-circles/shared-with-me?kind=PROVIDER', pt);
  ok(!(swm2.body ?? []).some((s) => s.circle && s.circle.id === cid), '取消后服务商不再可见该圈');

  const again = await jpost('/api/social-circles/' + cid + '/shares', ut, {
    shareKind: 'PROVIDER',
    targetId: spId,
    fieldKeys: ['memberName', 'relation'],
  });
  ok(again.status === 200 && again.body.id === shareId, '重复共享 upsert 恢复（同一行，revokedAt 清除）', again.status + ' ' + again.body.id);
  const mine3 = await jget('/api/social-circles/shares/mine', ut);
  ok((Array.isArray(mine3.body) ? mine3.body : []).some((s) => s.id === shareId), '恢复后 shares/mine 重新含该共享');

  const delCircle = await jdel('/api/social-circles/' + cid, ut);
  ok(delCircle.status === 200, '软删圈子 ' + delCircle.status);
  const mine4 = await jget('/api/social-circles/shares/mine', ut);
  ok(!(Array.isArray(mine4.body) ? mine4.body : []).some((s) => s.id === shareId), '软删圈的共享被滤除（listMyShares 过滤 deletedAt）');

  console.log(`\nRESULT pass=${pass} fail=${fail}`);
    exitCode = fail === 0 ? 0 : 1;
  } finally {
    /* ── 清理：彻底删除圈（回收站）+ 代客/自营名单（回收站）——失败路径也执行 ── */
    try {
      if (cid) {
        await jdel('/api/social-circles/' + cid, ut);
        await purgeRecycleByName(ut, 'CIRCLE', circleName);
      }
      if (clId) {
        await jdel('/api/guest-lists/' + clId + '?ownerType=CLIENT', pt);
        // 编辑往返用例会把名单改名为「-改」，两种名都清（幂等）
        await purgeRecycleByName(pt, 'GUEST_LIST', clientName);
        await purgeRecycleByName(pt, 'GUEST_LIST', clientName + '-改');
      }
      if (orgId) {
        await jdel('/api/guest-lists/' + orgId + '?ownerType=ORG', pt);
        await purgeRecycleByName(pt, 'GUEST_LIST', orgName);
      }
    } catch {
      /* 清理异常不遮蔽原始结果 */
    }
  }
  process.exit(exitCode);
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
