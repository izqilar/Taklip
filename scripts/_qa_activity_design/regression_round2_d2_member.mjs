/**
 * QA 回归轮 · D 组补探：15c 成员管理（添加成员弹窗无 placeholder，按 modal 容器定位）
 * 运行：node scripts/_qa_activity_design/regression_round2_d2_member.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const SHOT = 'scripts/_qa_activity_design';
fs.mkdirSync(SHOT, { recursive: true });
const BASE_WEB = 'http://localhost:5173';
const CIRCLE_ID = process.argv[2] || 'cmvfhcd3e000g7lyr11xg09jm'; // D 组 14a 空白圈

const results = [];
function rec(id, pass, observed) {
  results.push({ id, pass, observed });
  console.log(`${pass ? 'PASS' : 'FAIL'} [${id}] ${observed}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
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

  await page.goto(`${BASE_WEB}/user/social-circles/${CIRCLE_ID}`, { waitUntil: 'networkidle' });
  await sleep(2500);

  const addMember = page.getByRole('button', { name: /添加成员|新增成员|加人/ }).first();
  if (!(await addMember.count())) {
    rec('15c 成员管理可用', false, '详情页无添加成员按钮');
    await browser.close();
    process.exit(1);
  }
  await addMember.click();
  await sleep(1500);

  // modal 容器 = div.fixed.inset-0；姓名输入 = 容器内第一个 input
  const modal = page.locator('div.fixed').last();
  const modalInfo = await modal.evaluate((m) => ({
    title: m.querySelector('h3, h2, div')?.textContent?.slice(0, 40),
    inputs: Array.from(m.querySelectorAll('input, select')).map((i) => ({ tag: i.tagName, type: i.type, placeholder: i.placeholder })),
  }));
  console.log('弹窗结构:', JSON.stringify(modalInfo));

  const nameInput = modal.locator('input').first();
  await nameInput.fill('QA回归R2测试员');
  const phoneInput = modal.locator('input').nth(1);
  if (await phoneInput.count()) await phoneInput.fill('13900009999');
  await page.screenshot({ path: `${SHOT}/R2-D3_member_mgmt_modal.png`, fullPage: true });

  const okBtn = modal.getByRole('button', { name: /确认|确定|保存/ }).last();
  await okBtn.click();
  await sleep(2500);

  const appeared = await page.evaluate(() => (document.body.textContent ?? '').includes('QA回归R2测试员'));
  await page.screenshot({ path: `${SHOT}/R2-D3_member_mgmt.png`, fullPage: true });
  rec('15c 成员管理可用（添加后成员落地可见）', appeared, `弹窗添加「QA回归R2测试员」后页面出现该成员=${appeared}`);
  rec('15c-b 无 JS 错误', jsErrors.length === 0, jsErrors.length ? JSON.stringify(jsErrors.slice(0, 3)) : '无 pageerror');

  await browser.close();
  const fail = results.filter((r) => !r.pass).length;
  console.log(`\n== 15c 补探结果：${results.length - fail}/${results.length} 通过 ==`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常：', e); process.exit(1); });
