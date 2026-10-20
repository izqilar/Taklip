/**
 * QA 独立验收 · B 组：运营端用户视角创建页「活动设计」（清单 9-11）
 * 运行：node scripts/_qa_activity_design/admin_e2e.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const SHOT = 'scripts/_qa_activity_design';
fs.mkdirSync(SHOT, { recursive: true });
const BASE = 'http://localhost:5174';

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
  page.on('pageerror', (e) => console.error('[pageerror]', e.message));

  // ── 登录 admin（AntD 表单，id=account/password，已预填演示账号） ──
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await sleep(1000);
  await page.locator('#account').fill('13800000002');
  await page.locator('#password').fill('dev123456');
  await page.getByRole('button', { name: /登\s*录/ }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 }).catch(() => {});
  await sleep(1500);
  console.log('登录后 URL:', page.url());

  // ── 清单 9：正常视角（自身工作台）创建页 ──
  await page.goto(`${BASE}/user/social-circles/new`, { waitUntil: 'networkidle' });
  await sleep(2000);
  await page.screenshot({ path: `${SHOT}/B01_admin_create_page.png`, fullPage: true });

  const order = await page.evaluate(() => {
    const texts = Array.from(document.querySelectorAll('h3, label, span'));
    const nameL = texts.find((s) => s.textContent?.trim() === '名称');
    const designH = texts.find((s) => s.tagName === 'H3' && s.textContent?.trim() === '活动设计');
    const sourceH = texts.find((s) => s.tagName === 'H3' && s.textContent?.trim() === '人员来源');
    if (!nameL || !designH || !sourceH) return { ok: false };
    const p1 = nameL.compareDocumentPosition(designH);
    const p2 = designH.compareDocumentPosition(sourceH);
    return { ok: (p1 & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 && (p2 & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 };
  });
  rec('9a 运营端三区域顺序 基础信息→活动设计→人员来源', order.ok, JSON.stringify(order));

  const boxes = await page.$$eval('label', (labels) =>
    labels
      .filter((l) => l.querySelector(':scope > input[type="checkbox"]'))
      .map((l) => ({
        text: l.textContent?.replace(/\s+/g, ' ').trim() ?? '',
        checked: l.querySelector('input').checked,
        disabled: l.querySelector('input').disabled,
      })),
  );
  const expectLabels = ['姓名', '称谓', '性别', '单位', '桌号', '手机号', '地址', '备注', '丈夫姓名', '夫人姓名', '微信号', 'QQ号'];
  const gotLabels = boxes.map((b) => b.text.replace(/\s*(必填|文本框|多行文本|单选|下拉|日期|日期时间|图片|自动填充)\s*/g, '').trim());
  const missing = expectLabels.filter((l) => !gotLabels.some((g) => g.includes(l)));
  rec('9b 运营端 12 项字段复选框', boxes.length === 12 && missing.length === 0, `共 ${boxes.length} 项；缺失=${JSON.stringify(missing)}`);

  const nameBox = boxes.find((b) => b.text.includes('姓名'));
  rec('9c 运营端姓名默认勾选且 disabled', !!nameBox?.checked && !!nameBox?.disabled, `姓名 checked=${nameBox?.checked} disabled=${nameBox?.disabled}`);

  // 预览控件（勾选 性别/地址/手机号；称谓另测）
  for (const name of ['性别', '地址', '手机号']) {
    await page.locator('label:has(input[type="checkbox"])', { hasText: name }).first().click();
    await sleep(250);
  }
  await page.screenshot({ path: `${SHOT}/B02_admin_preview.png`, fullPage: true });
  const preview = await page.evaluate(() => {
    const all = Array.from(document.querySelectorAll('div'));
    const container = all.find((d) => {
      const spans = Array.from(d.querySelectorAll('span'));
      return spans.some((s) => s.textContent?.trim() === '实时预览');
    });
    if (!container) return { ok: false };
    // 找包含字段块的 grid（子块含 label + 控件）
    const blocks = Array.from(container.querySelectorAll('div')).filter((d) => {
      const lab = d.querySelector('label');
      return lab && (d.querySelector('input') || d.querySelector('textarea'));
    });
    return {
      ok: true,
      blocks: blocks.map((b) => {
        const label = b.querySelector('label')?.textContent?.trim() ?? '';
        const radioCount = b.querySelectorAll('input[type="radio"]').length;
        const radioTexts = Array.from(b.querySelectorAll('label')).filter((l) => l.querySelector('input[type="radio"]')).map((l) => l.textContent?.trim());
        const hasTextarea = !!b.querySelector('textarea');
        const hasTextInput = !!b.querySelector('input[type="text"]');
        const autoText = b.querySelector('div[style*="dashed"]')?.textContent?.trim() ?? '';
        return { label, radioCount, radioTexts, hasTextarea, hasTextInput, autoText };
      }),
    };
  });
  const g = preview.blocks?.find((b) => b.label.includes('性别'));
  const addr = preview.blocks?.find((b) => b.label.includes('地址'));
  const phone = preview.blocks?.find((b) => b.label.includes('手机号'));
  rec('9d 运营端性别 → 单选组（男/女/保密）', g?.radioCount === 3 && JSON.stringify(g?.radioTexts) === JSON.stringify(['男', '女', '保密']), JSON.stringify(g));
  rec('9e 运营端地址 → 多行文本框', addr?.hasTextarea === true, JSON.stringify(addr));
  rec('9f 运营端手机号 → 单行文本框', phone?.hasTextInput === true && phone?.hasTextarea === false, JSON.stringify(phone));

  // 全选/清空
  await page.getByRole('button', { name: '全选' }).click();
  await sleep(400);
  const allChecked = await page.$$eval('label > input[type="checkbox"]', (xs) => xs.every((x) => x.checked));
  rec('9g 运营端全选 12 项', allChecked, `全选后全部 checked=${allChecked}`);
  await page.getByRole('button', { name: '清空' }).click();
  await sleep(400);
  const afterClear = await page.$$eval('label > input[type="checkbox"]', (xs) => xs.filter((x) => x.checked).map((x) => x.closest('label')?.textContent?.replace(/\s+/g, ' ').trim()));
  rec('9h 运营端清空仅留姓名', afterClear.length === 1 && afterClear[0].includes('姓名'), JSON.stringify(afterClear));

  // 计数徽标
  for (const name of ['性别', '单位']) {
    await page.locator('label:has(input[type="checkbox"])', { hasText: name }).first().click();
    await sleep(200);
  }
  const badge = await page.evaluate(() => {
    const s = Array.from(document.querySelectorAll('span')).find((x) => /已选 \d+ 项/.test(x.textContent ?? ''));
    return s?.textContent?.trim();
  });
  rec('9i 运营端计数徽标', badge === '已选 3 项', `徽标="${badge}"`);

  // ── 清单 11：提交（不勾称谓，避开已知 autoFrom bug）→ 详情回显 ──
  await page.locator('input[placeholder="如：王家婚礼亲友团"]').fill('QA运营端活动设计验收');
  await page.screenshot({ path: `${SHOT}/B03_before_submit.png`, fullPage: true });
  await page.getByRole('button', { name: '确认' }).click();
  await page.waitForURL(/\/user\/social-circles\/[^/]+$/, { timeout: 15000 }).catch(() => {});
  await sleep(2000);
  const detailUrl = page.url();
  await page.screenshot({ path: `${SHOT}/B04_admin_detail_echo.png`, fullPage: true });
  const echo = await page.evaluate(() => {
    const h = Array.from(document.querySelectorAll('h3')).find((x) => x.textContent?.trim() === '活动设计');
    if (!h) return { ok: false };
    const box = h.closest('div')?.parentElement;
    return { ok: true, text: box?.textContent?.replace(/\s+/g, ' ').trim()?.slice(0, 150) };
  });
  const echoOk = echo.ok && ['姓名', '性别', '单位'].every((n) => echo.text.includes(n));
  rec('11 运营端提交跳详情且活动设计回显一致', echoOk, `URL=${detailUrl}；回显="${echo.text}"`);

  // ── 清单 10：subject 监督窗口只读闸门 ──
  await page.evaluate(() => localStorage.setItem('layer.view', 'user'));
  await page.goto(`${BASE}/user/social-circles/new`, { waitUntil: 'networkidle' });
  await sleep(2500);
  await page.screenshot({ path: `${SHOT}/B05_supervise_readonly.png`, fullPage: true });
  const gate = await page.evaluate(() => {
    const cbs = Array.from(document.querySelectorAll('label > input[type="checkbox"]'));
    const allDisabled = cbs.length > 0 && cbs.every((x) => x.disabled);
    const btns = Array.from(document.querySelectorAll('button'));
    const selectAll = btns.find((b) => b.textContent?.trim() === '全选');
    const clearAll = btns.find((b) => b.textContent?.trim() === '清空');
    const confirmBtn = btns.find((b) => b.textContent?.trim() === '确认');
    const chipsHaveX = Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.trim() === '✕');
    return {
      checkboxCount: cbs.length,
      allDisabled,
      selectAllDisabled: selectAll?.disabled,
      clearAllDisabled: clearAll?.disabled,
      confirmDisabled: confirmBtn?.disabled,
      chipsHaveX,
    };
  });
  rec('10a 监督窗口（readonly）设计器整体禁用', gate.allDisabled && gate.selectAllDisabled && gate.clearAllDisabled && gate.confirmDisabled && !gate.chipsHaveX, JSON.stringify(gate));

  await browser.close();
  const fail = results.filter((r) => !r.pass).length;
  console.log(`\n== B 组结果：${results.length - fail}/${results.length} 通过 ==`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常：', e); process.exit(1); });
