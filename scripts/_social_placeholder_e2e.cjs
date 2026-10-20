/**
 * P5 占位符贯通 E2E：
 * 验证 /i/ 专属请柬页正确消费活动级 renderProjectId 的 variableMapping + elementBindings，
 * 与批量渲染管线（invitation.service.ts runJob）同源。
 *
 * 链路：USER 登录 → 播种 BatchRenderProject(含 variableMapping+elementBindings，指向现存模板元素)
 *       → 创建活动(renderProjectId) → 导入含 unit/memberTitle 的自定义宾客 → 发布
 *       → mp login(dev code) → GET /i/ → 断言个性化 schema 三类值正确注入。
 */
const API = 'http://localhost:3000/api';

async function main() {
  let pass = 0, fail = 0;
  const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m); } else { fail++; console.log('  ✗', m); } };
  const jget = async (u, h) => { const r = await fetch(u, { headers: h }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const jpost = async (u, b, h = { 'Content-Type': 'application/json' }) => { const r = await fetch(u, { method: 'POST', headers: h, body: JSON.stringify(b) }); return { status: r.status, body: await r.json().catch(() => null) }; };

  // —— 1. 登录 USER ——
  const login = await jpost(`${API}/auth/login`, { type: 'phone', account: '13900001001', password: 'Test123456' });
  ok(login.status === 200 && login.body.accessToken, `USER 登录 200 (got token=${!!login.body.accessToken})`);
  const AUTH = { Authorization: 'Bearer ' + login.body.accessToken };
  const USER_ID = login.body.user?.id;
  ok(!!USER_ID, `USER id=${USER_ID}`);

  // —— 2. prisma 播种：取现存模板 + 名单 + 插入 BatchRenderProject ——
  const path = require('path');
  const prismaPath = path.resolve(__dirname, '../apps/server/prisma/prisma-client');
  const { PrismaClient } = require(prismaPath);
  const prisma = new PrismaClient();
  let templateId, elIds = [], unboundExampleText = null;
  try {
    const tpl = await prisma.template.findFirst({
      where: { schema: { not: undefined } },
      select: { id: true, schema: true },
    });
    ok(!!tpl, `取到模板 id=${tpl && tpl.id}`);
    const schema = (tpl.schema && typeof tpl.schema === 'object') ? tpl.schema : null;
    const flat = [];
    for (const p of (schema?.pages ?? [])) for (const el of (p.elements ?? [])) flat.push(el);
    ok(flat.length >= 3, `模板元素总数=${flat.length} (>=3)`);
    // 取前 3 个文本类元素作为绑定目标
    const textEls = flat.filter((e) => e.type === 'text').slice(0, 3);
    elIds = textEls.map((e) => e.id);
    ok(elIds.length === 3, `选定 3 个文本元素 id=[${elIds.join(',')}]`);
    // 一个未绑定元素作为“不被破坏”对照
    const unbound = flat.find((e) => e.id !== elIds[0] && e.id !== elIds[1] && e.id !== elIds[2] && typeof e.text === 'string' && e.text);
    if (unbound) unboundExampleText = unbound.text;

    let list = await prisma.guestList.findFirst({ where: { ownerId: USER_ID }, select: { id: true } });
    if (!list) {
      list = await prisma.guestList.create({ data: { ownerId: USER_ID, ownerType: 'SELF', name: 'p5-e2e-list' } });
    }
    ok(!!list, `名单 id=${list && list.id}`);

    // 渲染项目：把 3 个元素分别绑定到 guest_name / unit / memberTitle
    const variableMapping = { guest_name: 'guest_name', v_company: 'unit', v_title: 'memberTitle' };
    const elementBindings = {
      [elIds[0]]: { key: 'guest_name', name: '姓名', listField: 'guest_name' },
      [elIds[1]]: { key: 'v_company', name: '单位', listField: 'unit' },
      [elIds[2]]: { key: 'v_title', name: '头衔', listField: 'memberTitle' },
    };
    const rp = await prisma.batchRenderProject.create({
      data: {
        ownerId: USER_ID, ownerType: 'SELF', listId: list.id, templateId: tpl.id,
        state: 'DRAFT', variableMapping: variableMapping, elementBindings: elementBindings,
      },
    });
    ok(!!rp.id, `BatchRenderProject 已建 id=${rp.id}`);
    const RENDER_PROJECT_ID = rp.id;

    // —— 3. 创建活动（绑定 renderProjectId）——
    const act = await jpost(`${API}/social-activities`, {
      title: 'P5 占位符贯通测试', type: 'PARTY', activityDate: '2027-07-01T10:00',
      hostName: '庆柬云组委会', renderProjectId: RENDER_PROJECT_ID,
    }, { 'Content-Type': 'application/json', ...AUTH });
    ok(act.status === 200 && act.body.id, `创建活动 200 id=${act.body.id}`);
    ok(act.body.renderProjectId === RENDER_PROJECT_ID, `活动已绑定 renderProjectId`);
    const ACT_ID = act.body.id;

    // —— 4. 导入自定义宾客（含 unit / memberTitle）——
    const imp = await jpost(`${API}/social-activities/${ACT_ID}/guests/import`, {
      guests: [{ name: 'Alice', raw: { guest_name: 'Alice 教授', unit: '新疆大学', memberTitle: '客座教授' } }],
    }, { 'Content-Type': 'application/json', ...AUTH });
    ok(imp.status === 200 && imp.body.added === 1, `导入宾客 added=${imp.body.added} skipped=${imp.body.skipped}`);

    // —— 5. 发布（生成邀请码）——
    const pub = await jpost(`${API}/social-activities/${ACT_ID}/publish`, {}, { 'Content-Type': 'application/json', ...AUTH });
    ok(pub.status === 200, `发布 200 status=${pub.body.status}`);

    // —— 6. 取邀请码 ——
    const guests = await jget(`${API}/social-activities/${ACT_ID}/guests`, AUTH);
    const ic = guests.body?.[0]?.inviteCode;
    ok(!!ic, `邀请码=${ic}`);

    // —— 7. mp login（开发态 mock code）——
    const mp = await jpost(`${API}/mp/login`, { code: 'dev_p5_guest', inviteCode: ic });
    ok(mp.status === 200 && mp.body.token, `mp login 200 token=${!!mp.body.token}`);
    const MP = { Authorization: 'Bearer ' + mp.body.token };

    // —— 8. GET /i/ ——
    const inv = await jget(`${API}/i/${ACT_ID}/${ic}`, MP);
    ok(inv.status === 200, `GET /i/ 200`);
    const schemaOut = inv.body?.template?.schema;
    ok(!!schemaOut && Array.isArray(schemaOut.pages), `返回个性化 schema`);
    const outEls = [];
    for (const p of (schemaOut?.pages ?? [])) for (const e of (p.elements ?? [])) outEls.push(e);
    const byId = (id) => outEls.find((e) => e.id === id);

    // 9. 断言三类绑定值注入正确
    const e0 = byId(elIds[0]); // guest_name
    ok(e0 && e0.text === 'Alice 教授', `元素0(guest_name) 文本=「${e0 && e0.text}」(期望 Alice 教授)`);
    const e1 = byId(elIds[1]); // v_company → unit
    ok(e1 && e1.text === '新疆大学', `元素1(v_company→unit) 文本=「${e1 && e1.text}」(期望 新疆大学)`);
    const e2 = byId(elIds[2]); // v_title → memberTitle
    ok(e2 && e2.text === '客座教授', `元素2(v_title→memberTitle) 文本=「${e2 && e2.text}」(期望 客座教授)`);

    // 10. 未绑定元素不被破坏
    if (unboundExampleText) {
      const ub = byId(unbound.id);
      ok(ub && ub.text === unboundExampleText, `未绑定元素文本保持原值「${unboundExampleText}」`);
    } else {
      console.log('  (无对照未绑定元素，跳过对照断言)');
    }

    // 11. variables 含批次常量 + 已注入字段
    const vars = inv.body?.variables || {};
    ok(vars.guest_name === 'Alice 教授', `variables.guest_name=${vars.guest_name}`);
    ok(vars.unit === '新疆大学', `variables.unit=${vars.unit}`);
    ok(vars.memberTitle === '客座教授', `variables.memberTitle=${vars.memberTitle}`);
    ok(vars.host_name === '庆柬云组委会', `variables.host_name(批次常量)=${vars.host_name}`);
    ok(vars.groom_name === undefined && vars.bride_name === undefined, `非婚礼活动无 groom/bride 常量`);

    // —— 清理 ——
    await prisma.invitationActivity.delete({ where: { id: ACT_ID } }).catch(() => {});
    await prisma.batchRenderProject.delete({ where: { id: RENDER_PROJECT_ID } }).catch(() => {});
  } finally {
    await prisma.$disconnect();
  }

  console.log(`\nP5 占位符贯通 E2E: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error('E2E ERROR', e); process.exit(1); });
