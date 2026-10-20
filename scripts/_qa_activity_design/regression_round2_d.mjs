/**
 * QA 回归轮 · D 组：社交圈功能回归（BUG-1/BUG-2 修复后）
 * 14. 三条人员来源路径（空白/既有圈重组/宾客名单导入）各创建一次
 * 15. 列表页/详情页/成员管理/发起活动页照常工作
 * 数据边界：源圈用本轮新建的 QA 圈；源名单用历史 QA 名单（只读复制，不改源）。
 * 运行：node scripts/_qa_activity_design/regression_round2_d.mjs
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

const VALID_DEFS = [
  { key: 'guest_name', label: '姓名', type: 'text', kind: 'text', required: true },
  { key: 'guest_title', label: '称谓', type: 'text', kind: 'auto', required: false, autoFrom: 'gender' },
  { key: 'gender', label: '性别', type: 'text', kind: 'radio', required: false, values: ['M', 'F', 'U'] },
];

(async () => {
  const token = await login('13900001001', 'Test123456');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  const ts = Date.now();

  // 源数据：本轮 A 组新建的 QA 圈 + 历史 QA 名单（均非用户既有数据）
  const circles = await (await fetch(`${BASE_API}/api/social-circles`, { headers: H })).json();
  const allCircles = [...(circles.joined ?? []), ...(circles.created ?? [])];
  const srcCircle = allCircles.find((c) => c.name.startsWith('QA回归-BUG1-web'));
  const lists = await (await fetch(`${BASE_API}/api/guest-lists`, { headers: H })).json();
  const srcList = (Array.isArray(lists) ? lists : []).find((x) => /E2E婚礼名单|QA/.test(x.name) && (x.recordCount ?? 0) > 0);
  if (!srcCircle) throw new Error('未找到本轮源圈（QA回归-BUG1-web-*），A 组是否未跑？');
  if (!srcList) throw new Error('未找到可用 QA 源名单');
  console.log(`源圈: ${srcCircle.name} (${srcCircle.id})`);
  console.log(`源名单: ${srcList.name} (${srcList.id}, ${srcList.recordCount} 条)`);

  // ── 14a 空白创建 ──
  const r1 = await fetch(`${BASE_API}/api/social-circles`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ name: `QA回归R2-空白创建-${ts}`, type: 'OTHER', visibility: 'PRIVATE', collectFieldDefs: VALID_DEFS }),
  });
  const j1 = await r1.json();
  const blankId = j1.id;
  rec('14a 空白创建成功', r1.status === 200 && !!blankId, `HTTP ${r1.status} id=${blankId} 成员=${j1.circle?.memberCount ?? j1.memberCount}`);

  // ── 14b 从既有圈重组 ──
  const r2 = await fetch(`${BASE_API}/api/social-circles`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ name: `QA回归R2-既有圈重组-${ts}`, type: 'OTHER', visibility: 'PRIVATE', sourceCircleId: srcCircle.id, collectFieldDefs: VALID_DEFS }),
  });
  const j2 = await r2.json();
  rec('14b 从既有圈重组成功', r2.status === 200 && !!j2.id, `HTTP ${r2.status} id=${j2.id} 成员=${j2.circle?.memberCount ?? j2.memberCount}（源圈 ${srcCircle.memberCount ?? '?'} 人）`);

  // ── 14c 从宾客名单导入 ──
  const r3 = await fetch(`${BASE_API}/api/social-circles`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ name: `QA回归R2-名单导入-${ts}`, type: 'OTHER', visibility: 'PRIVATE', sourceListId: srcList.id, collectFieldDefs: VALID_DEFS }),
  });
  const j3 = await r3.json();
  const m3 = j3.circle?.memberCount ?? j3.memberCount;
  const importCountOk = m3 === (srcList.recordCount ?? 0) + 1;
  rec('14c 从宾客名单导入成功', r3.status === 200 && !!j3.id && importCountOk, `HTTP ${r3.status} id=${j3.id} 成员=${m3}（名单 ${srcList.recordCount} 条 + 发起人 = ${(srcList.recordCount ?? 0) + 1}）`);

  // ── 15 浏览器页面回归 ──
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
  await sleep(2500);
  const listInfo = await page.evaluate(() => ({
    hasCreateBtn: Array.from(document.querySelectorAll('button, a')).some((b) => (b.textContent ?? '').includes('创建社交圈')),
    hasNewCircle: (document.body.textContent ?? '').includes('QA回归R2-空白创建'),
  }));
  await page.screenshot({ path: `${SHOT}/R2-D1_list_page.png`, fullPage: true });
  rec('15a 列表页正常（含创建入口 + 本轮新圈可见）', listInfo.hasCreateBtn && listInfo.hasNewCircle, JSON.stringify(listInfo));

  // 15b 详情页（用 14a 空白圈）
  await page.goto(`${BASE_WEB}/user/social-circles/${blankId}`, { waitUntil: 'networkidle' });
  await sleep(2500);
  await page.screenshot({ path: `${SHOT}/R2-D2_detail_page.png`, fullPage: true });
  const detailInfo = await page.evaluate(() => ({
    hasTitle: (document.body.textContent ?? '').includes('QA回归R2-空白创建'),
    hasDesignEcho: Array.from(document.querySelectorAll('h3')).some((x) => (x.textContent ?? '').trim() === '活动设计'),
    echoText: (() => {
      const h = Array.from(document.querySelectorAll('h3')).find((x) => x.textContent?.trim() === '活动设计');
      return h?.closest('div')?.parentElement?.textContent?.replace(/\s+/g, ' ').trim()?.slice(0, 120) ?? '';
    })(),
  }));
  rec('15b 详情页正常（含活动设计回显）', detailInfo.hasTitle && detailInfo.hasDesignEcho, JSON.stringify(detailInfo));

  // 15c 成员管理：添加成员并验证落地
  const addMember = page.getByRole('button', { name: /添加成员|新增成员|加人/ }).first();
  let memberObs = '未找到添加成员按钮';
  let memberOk = false;
  if (await addMember.count()) {
    await addMember.click();
    await sleep(1500);
    const dlgName = page.getByPlaceholder(/姓名/).first();
    if (await dlgName.count()) {
      await dlgName.fill('QA回归R2测试员');
      const okBtn = page.getByRole('button', { name: /确认|确定|保存/ }).last();
      if (await okBtn.count()) { await okBtn.click(); await sleep(2500); }
      const appeared = await page.evaluate(() => (document.body.textContent ?? '').includes('QA回归R2测试员'));
      memberOk = appeared;
      memberObs = `弹窗添加「QA回归R2测试员」后页面出现该成员=${appeared}`;
    } else {
      memberObs = '弹窗内未找到姓名输入框';
    }
    await page.screenshot({ path: `${SHOT}/R2-D3_member_mgmt.png`, fullPage: true });
  }
  rec('15c 成员管理可用（添加后成员落地可见）', memberOk, memberObs);

  // 15d 发起活动页
  await page.goto(`${BASE_WEB}/user/social-circles/${blankId}/activities/new`, { waitUntil: 'networkidle' });
  await sleep(2500);
  const actInfo = await page.evaluate(() => ({
    bodyLen: (document.body.textContent ?? '').length,
    controls: document.querySelectorAll('input, textarea, select').length,
  }));
  await page.screenshot({ path: `${SHOT}/R2-D4_new_activity.png`, fullPage: true });
  rec('15d 发起活动页正常', actInfo.bodyLen > 200 && actInfo.controls > 0, JSON.stringify(actInfo));

  // 15e 无 JS 错误
  rec('15e 全流程无未捕获 JS 错误', jsErrors.length === 0, jsErrors.length ? JSON.stringify(jsErrors.slice(0, 3)) : '无 pageerror');

  await browser.close();
  console.log(`\n[D 组清理提示] 空白圈=${blankId} 重组圈=${j2.id} 导入圈=${j3.id}`);
  console.log(`QA_CLEANUP_IDS=${blankId},${j2.id},${j3.id}`);
  const fail = results.filter((r) => !r.pass).length;
  console.log(`\n== D 组回归结果：${results.length - fail}/${results.length} 通过 ==`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常：', e); process.exit(1); });
