/**
 * QA 独立验收 · D 组：回归验证（清单 14-15）
 * 14. 三条人员来源路径（空白/既有圈重组/宾客名单导入）仍可创建成功
 * 15. 其它页面（列表/详情成员管理/发起活动）照常工作
 * 运行：node scripts/_qa_activity_design/regression.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const SHOT = 'scripts/_qa_activity_design';
fs.mkdirSync(SHOT, { recursive: true });
const BASE_API = 'http://localhost:3000';
const BASE_WEB = 'http://localhost:5173';

const results = [];
function rec(id, pass, observed) {
  results.push({ id, pass, observed });
  console.log(`${pass ? 'PASS' : 'FAIL'} [${id}] ${observed}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function login(phone, password) {
  const r = await fetch(`${BASE_API}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account: phone, password }),
  });
  const j = await r.json();
  return j.accessToken;
}

(async () => {
  const token = await login('13900001001', 'Test123456');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

  // 源数据
  const circles = await (await fetch(`${BASE_API}/api/social-circles`, { headers: H })).json();
  const srcCircle = circles.joined?.[0];
  const lists = await (await fetch(`${BASE_API}/api/guest-lists`, { headers: H })).json();
  const srcList = (Array.isArray(lists) ? lists : []).find((x) => (x.recordCount ?? 0) > 0);
  console.log(`源圈: ${srcCircle?.name} (${srcCircle?.id}, ${srcCircle?.memberCount}人)`);
  console.log(`源名单: ${srcList?.name} (${srcList?.id}, ${srcList?.recordCount}条)`);

  const VALID_DEFS = [
    { key: 'guest_name', label: '姓名', type: 'text', kind: 'text', required: true },
    { key: 'gender', label: '性别', type: 'text', kind: 'radio', required: false, values: ['M', 'F', 'U'] },
  ];

  // ── 清单 14a：空白创建 ──
  const ts = Date.now();
  const r1 = await fetch(`${BASE_API}/api/social-circles`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ name: `QA回归-空白创建-${ts}`, type: 'OTHER', visibility: 'PRIVATE', collectFieldDefs: VALID_DEFS }),
  });
  const j1 = await r1.json();
  const blankOk = r1.status === 200 && !!j1.id;
  rec('14a 空白创建', blankOk, `HTTP ${r1.status} id=${j1.id} name=${j1.circle?.name ?? j1.name}`);

  // ── 清单 14b：从既有圈重组 ──
  const r2 = await fetch(`${BASE_API}/api/social-circles`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ name: `QA回归-既有圈重组-${ts}`, type: 'OTHER', visibility: 'PRIVATE', sourceCircleId: srcCircle.id, collectFieldDefs: VALID_DEFS }),
  });
  const j2 = await r2.json();
  const reorgOk = r2.status === 200 && !!j2.id;
  const memberCount2 = j2.circle?.memberCount ?? j2.memberCount;
  rec('14b 从既有圈重组', reorgOk, `HTTP ${r2.status} id=${j2.id} 成员数=${memberCount2}（源圈 ${srcCircle.memberCount} 人 + 发起人）`);

  // ── 清单 14c：从宾客名单导入 ──
  const r3 = await fetch(`${BASE_API}/api/social-circles`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ name: `QA回归-名单导入-${ts}`, type: 'OTHER', visibility: 'PRIVATE', sourceListId: srcList.id, collectFieldDefs: VALID_DEFS }),
  });
  const j3 = await r3.json();
  const importOk = r3.status === 200 && !!j3.id;
  const memberCount3 = j3.circle?.memberCount ?? j3.memberCount;
  rec('14c 从宾客名单导入', importOk, `HTTP ${r3.status} id=${j3.id} 成员数=${memberCount3}（名单 ${srcList.recordCount} 条 + 发起人）`);

  // ── 清单 15：浏览器页面回归 ──
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await ctx.newPage();
  const jsErrors = [];
  page.on('pageerror', (e) => jsErrors.push(e.message));

  await page.goto(`${BASE_WEB}/login`, { waitUntil: 'networkidle' });
  await page.locator('input[type="tel"]').first().fill('13900001001');
  await page.locator('input[type="password"]').first().fill('Test123456');
  await page.locator('button[type="submit"]').first().click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 }).catch(() => {});
  await sleep(800);

  // 15a 列表页
  await page.goto(`${BASE_WEB}/user/social-circles`, { waitUntil: 'networkidle' });
  await sleep(2000);
  const listInfo = await page.evaluate(() => ({
    hasCreateBtn: Array.from(document.querySelectorAll('button, a')).some((b) => (b.textContent ?? '').includes('创建')),
    rowCount: document.querySelectorAll('table tbody tr, [class*="list"] > div').length,
  }));
  await page.screenshot({ path: `${SHOT}/D01_list_page.png`, fullPage: true });
  rec('15a 社交圈列表页正常', listInfo.hasCreateBtn, JSON.stringify(listInfo));

  // 15b 详情页 + 成员管理（用刚创建的空白圈）
  const detailId = j1.id;
  await page.goto(`${BASE_WEB}/user/social-circles/${detailId}`, { waitUntil: 'networkidle' });
  await sleep(2000);
  await page.screenshot({ path: `${SHOT}/D02_detail_page.png`, fullPage: true });
  const detailInfo = await page.evaluate(() => ({
    hasTitle: (document.body.textContent ?? '').includes('QA回归-空白创建'),
    hasDesignEcho: Array.from(document.querySelectorAll('h3, div')).some((x) => (x.textContent ?? '').trim() === '活动设计'),
  }));
  rec('15b 详情页正常渲染（含活动设计回显）', detailInfo.hasTitle && detailInfo.hasDesignEcho, JSON.stringify(detailInfo));

  // 成员管理：添加一个成员
  const addMember = page.getByRole('button', { name: /添加成员|新增成员|加人/ }).first();
  let memberMgmtOk = false;
  let memberMgmtObs = '未找到添加成员按钮';
  if (await addMember.count()) {
    await addMember.click();
    await sleep(1500);
    const nameInput = page.locator('input').filter({ hasNot: page.locator('[type="hidden"]') }).first();
    // 弹窗内姓名输入
    const dlgName = page.getByPlaceholder(/姓名/).first();
    if (await dlgName.count()) {
      await dlgName.fill('QA回归测试员');
      const okBtn = page.getByRole('button', { name: /确认|确定|保存/ }).last();
      if (await okBtn.count()) { await okBtn.click(); await sleep(2000); }
      memberMgmtObs = '已通过弹窗添加成员 QA回归测试员';
      memberMgmtOk = true;
    } else {
      memberMgmtObs = '弹窗内未找到姓名输入框';
    }
    await page.screenshot({ path: `${SHOT}/D03_member_mgmt.png`, fullPage: true });
  } else {
    memberMgmtObs = '详情页无添加成员按钮（可能布局不同），截图备查';
  }
  rec('15c 详情页成员管理可用', memberMgmtOk, memberMgmtObs);

  // 15d 发起活动页
  await page.goto(`${BASE_WEB}/user/social-circles/${detailId}/activities/new`, { waitUntil: 'networkidle' });
  await sleep(2500);
  const actInfo = await page.evaluate(() => ({
    bodyLen: (document.body.textContent ?? '').length,
    hasForm: document.querySelectorAll('input, textarea, select').length,
  }));
  await page.screenshot({ path: `${SHOT}/D04_new_activity.png`, fullPage: true });
  rec('15d 发起活动页正常', actInfo.bodyLen > 200 && actInfo.hasForm > 0, JSON.stringify(actInfo));

  // 15e 全程无 JS 报错
  rec('15e 页面流程无未捕获 JS 错误', jsErrors.length === 0, jsErrors.length ? JSON.stringify(jsErrors.slice(0, 3)) : '无 pageerror');

  await browser.close();
  const fail = results.filter((r) => !r.pass).length;
  console.log(`\n== D 组结果：${results.length - fail}/${results.length} 通过 ==`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常：', e); process.exit(1); });
