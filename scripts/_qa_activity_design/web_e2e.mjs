/**
 * QA 独立验收 · A 组：Web 端创建页「活动设计」（清单 1-8）
 * 运行：node scripts/_qa_activity_design/web_e2e.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const SHOT = 'scripts/_qa_activity_design';
fs.mkdirSync(SHOT, { recursive: true });
const BASE = 'http://localhost:5173';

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

  // ── 登录 ──
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.locator('input[type="tel"]').first().fill('13900001001');
  await page.locator('input[type="password"]').first().fill('Test123456');
  await page.locator('button[type="submit"]').first().click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 }).catch(() => {});
  await sleep(800);
  console.log('登录后 URL:', page.url());

  // ── 进入创建页 ──
  await page.goto(`${BASE}/user/social-circles/new`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${SHOT}/A01_create_page_initial.png`, fullPage: true });

  // ── 清单 1：三区域顺序 ──
  const order = await page.evaluate(() => {
    const nameLabel = Array.from(document.querySelectorAll('span')).find((s) => s.textContent?.trim() === '名称');
    const designH3 = Array.from(document.querySelectorAll('h3')).find((h) => h.textContent?.trim() === '活动设计');
    const sourceH3 = Array.from(document.querySelectorAll('h3')).find((h) => h.textContent?.trim() === '人员来源');
    if (!nameLabel || !designH3 || !sourceH3) return { ok: false, missing: [!nameLabel && '名称', !designH3 && '活动设计', !sourceH3 && '人员来源'].filter(Boolean) };
    const pos = nameLabel.compareDocumentPosition(designH3);
    const pos2 = designH3.compareDocumentPosition(sourceH3);
    return {
      ok: (pos & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 && (pos2 & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
      tops: [nameLabel.getBoundingClientRect().top, designH3.getBoundingClientRect().top, sourceH3.getBoundingClientRect().top],
    };
  });
  rec('1 区域顺序 基础信息→活动设计→人员来源', order.ok, `tops=[名称,活动设计,人员来源]=${JSON.stringify(order.tops ?? order.missing)}`);

  // ── 清单 2：12 个复选框 + 标签 ──
  await page.waitForSelector('input[type="checkbox"]', { timeout: 10000 });
  await sleep(500);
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
  rec('2 复选框列表 12 项记录性字段', boxes.length === 12 && missing.length === 0, `共 ${boxes.length} 项；缺失=${JSON.stringify(missing)}；实际=${JSON.stringify(gotLabels)}`);

  // ── 清单 3：姓名默认勾选且 disabled；其它可自由操作 ──
  const nameBox = boxes.find((b) => b.text.includes('姓名'));
  rec('3a 姓名默认已勾选且 disabled', !!nameBox?.checked && !!nameBox?.disabled, `姓名 checked=${nameBox?.checked} disabled=${nameBox?.disabled}`);
  // 尝试点击取消姓名
  await page.locator('label:has(input[type="checkbox"])', { hasText: '姓名' }).first().click({ force: true }).catch(() => {});
  await sleep(300);
  const nameAfter = await page.$$eval('label', (labels) => {
    const l = labels.find((x) => x.querySelector(':scope > input[type="checkbox"]') && x.textContent?.includes('姓名'));
    return l ? { checked: l.querySelector('input').checked, disabled: l.querySelector('input').disabled } : null;
  });
  rec('3b 姓名无法被取消（点击后仍勾选）', nameAfter?.checked === true, `点击后 checked=${nameAfter?.checked}`);
  // 其它字段可勾选/取消
  const genderLabel = page.locator('label:has(input[type="checkbox"])', { hasText: '性别' }).first();
  const wasChecked = await genderLabel.locator('input').isChecked();
  await genderLabel.click();
  await sleep(300);
  const nowChecked = await genderLabel.locator('input').isChecked();
  await genderLabel.click();
  await sleep(300);
  const backChecked = await genderLabel.locator('input').isChecked();
  rec('3c 其它字段可自由勾选/取消', nowChecked === !wasChecked && backChecked === wasChecked, `性别 ${wasChecked}→${nowChecked}→${backChecked}`);

  // ── 清单 4：实时预览控件 ──
  // 勾选：性别、称谓、地址、备注、手机号
  for (const name of ['性别', '称谓', '地址', '备注', '手机号']) {
    await page.locator('label:has(input[type="checkbox"])', { hasText: name }).first().click();
    await sleep(250);
  }
  await page.screenshot({ path: `${SHOT}/A02_preview_controls.png`, fullPage: true });
  const preview = await page.evaluate(() => {
    // 预览容器：含「实时预览」标题的区块
    const all = Array.from(document.querySelectorAll('div'));
    const container = all.find((d) => d.querySelector(':scope > div > span')?.textContent?.trim() === '实时预览');
    if (!container) return { ok: false, reason: 'preview container not found' };
    const grid = container.querySelector('div.grid');
    const blocks = Array.from(grid?.children ?? []).map((b) => {
      const label = b.querySelector('label')?.textContent?.trim() ?? '';
      const radioCount = b.querySelectorAll('input[type="radio"]').length;
      const radioTexts = Array.from(b.querySelectorAll('label')).filter((l) => l.querySelector('input[type="radio"]')).map((l) => l.textContent?.trim());
      const hasTextarea = !!b.querySelector('textarea');
      const hasTextInput = !!b.querySelector('input[type="text"]');
      const autoText = b.querySelector('div.border-dashed')?.textContent?.trim() ?? '';
      return { label, radioCount, radioTexts, hasTextarea, hasTextInput, autoText };
    });
    return { ok: true, blocks };
  });
  const g = preview.blocks?.find((b) => b.label.includes('性别'));
  const t = preview.blocks?.find((b) => b.label.includes('称谓'));
  const addr = preview.blocks?.find((b) => b.label.includes('地址'));
  const rem = preview.blocks?.find((b) => b.label.includes('备注'));
  const phone = preview.blocks?.find((b) => b.label.includes('手机号'));
  const namePrev = preview.blocks?.find((b) => b.label.includes('姓名'));
  rec('4a 性别 → 单选组（男/女/保密）', g?.radioCount === 3 && JSON.stringify(g?.radioTexts) === JSON.stringify(['男', '女', '保密']), `性别块=${JSON.stringify(g)}`);
  rec('4b 称谓 → 只读自动填充行（非输入框）', !!t && t.hasTextarea === false && t.hasTextInput === false && t.radioCount === 0 && t.autoText.includes('自动填充'), `称谓块=${JSON.stringify(t)}`);
  rec('4b2 称谓预览主文案应为「先生/女士（按性别自动填充）」', !!t && t.autoText.includes('先生 / 女士（按性别自动填充）'), `称谓主文案="${t?.autoText}"（预期含「先生 / 女士（按性别自动填充）」）`);
  rec('4c 地址/备注 → 多行文本框', addr?.hasTextarea === true && rem?.hasTextarea === true, `地址 textarea=${addr?.hasTextarea} 备注 textarea=${rem?.hasTextarea}`);
  rec('4d 手机号 → 单行文本框', phone?.hasTextInput === true && phone?.hasTextarea === false, `手机号 input=${phone?.hasTextInput} textarea=${phone?.hasTextarea}`);
  rec('4e 姓名 → 单行文本框', namePrev?.hasTextInput === true, `姓名 input=${namePrev?.hasTextInput}`);

  // ── 清单 6：计数徽标 + chips ──
  const badge = await page.locator('span', { hasText: /^已选 \d+ 项$/ }).first().textContent();
  rec('6a 已选计数徽标实时变化', badge?.trim() === '已选 6 项', `徽标="${badge?.trim()}"（姓名+性别+称谓+地址+备注+手机号=6）`);
  const chips = await page.$$eval('span.inline-flex', (spans) =>
    spans
      .filter((s) => s.className.includes('rounded-full'))
      .map((s) => ({ text: s.textContent?.replace('✕', '').trim() ?? '', hasX: !!s.querySelector('button') })),
  );
  const chipNames = chips.filter((c) => ['姓名', '性别', '称谓', '地址', '备注', '手机号'].includes(c.text)).map((c) => c.text);
  const nameChip = chips.find((c) => c.text === '姓名');
  rec('6b 已选 chips 展示且姓名 chip 无 ✕', chipNames.length === 6 && nameChip?.hasX === false, `chips=${JSON.stringify(chips.filter((c) => ['姓名', '性别', '称谓', '地址', '备注', '手机号'].includes(c.text)))}`);
  // 点 ✕ 移除「性别」chip
  const genderChipBtn = page.locator('span.rounded-full', { hasText: /^性别✕$/ }).locator('button').first();
  await genderChipBtn.click();
  await sleep(300);
  const badge2 = await page.locator('span', { hasText: /^已选 \d+ 项$/ }).first().textContent();
  rec('6c chip ✕ 可移除字段', badge2?.trim() === '已选 5 项', `移除性别后徽标="${badge2?.trim()}"`);

  // ── 清单 5：全选 / 清空 ──
  await page.getByRole('button', { name: '全选' }).click();
  await sleep(400);
  const allChecked = await page.$$eval('label > input[type="checkbox"]', (xs) => xs.every((x) => x.checked));
  const allCount = await page.$$eval('label > input[type="checkbox"]', (xs) => xs.length);
  const badgeAll = await page.locator('span', { hasText: /^已选 \d+ 项$/ }).first().textContent();
  rec('5a 全选后 12 项全选', allChecked && allCount === 12, `${allCount} 项全部 checked=${allChecked}，徽标="${badgeAll?.trim()}"`);
  await page.screenshot({ path: `${SHOT}/A03_select_all.png`, fullPage: true });
  await page.getByRole('button', { name: '清空' }).click();
  await sleep(400);
  const afterClear = await page.$$eval('label > input[type="checkbox"]', (xs) => xs.filter((x) => x.checked).map((x) => x.closest('label')?.textContent?.replace(/\s+/g, ' ').trim()));
  const badgeClear = await page.locator('span', { hasText: /^已选 \d+ 项$/ }).first().textContent();
  rec('5b 清空后仅保留姓名（必填）', afterClear.length === 1 && afterClear[0].includes('姓名'), `清空后 checked=${JSON.stringify(afterClear)}，徽标="${badgeClear?.trim()}"`);

  // ── 清单 7：提交 → 详情页回显 ──
  // 勾选：性别、单位、手机号（与姓名共 4 项）
  for (const name of ['性别', '单位', '手机号']) {
    await page.locator('label:has(input[type="checkbox"])', { hasText: name }).first().click();
    await sleep(200);
  }
  await page.locator('input').first().fill('QA活动设计验收圈');
  // 名称输入是第一个 input（名称框）
  const nameInput = page.locator('input[type="text"], input:not([type])').first();
  await nameInput.fill('QA活动设计验收圈');
  await page.screenshot({ path: `${SHOT}/A04_before_submit.png`, fullPage: true });
  await page.getByRole('button', { name: '确认' }).click();
  await page.waitForURL(/\/user\/social-circles\/[^/]+$/, { timeout: 15000 });
  await sleep(1500);
  const detailUrl = page.url();
  await page.screenshot({ path: `${SHOT}/A05_detail_echo.png`, fullPage: true });
  const detailEcho = await page.evaluate(() => {
    const h3s = Array.from(document.querySelectorAll('h3'));
    const h = h3s.find((x) => x.textContent?.trim() === '活动设计');
    if (!h) return { ok: false, reason: '详情页无活动设计区' };
    const box = h.closest('div').parentElement;
    return { ok: true, text: box?.textContent?.replace(/\s+/g, ' ').trim() };
  });
  const echoOk = detailEcho.ok && ['姓名', '性别', '单位', '手机号'].every((n) => detailEcho.text.includes(n));
  rec('7 提交跳转详情页且活动设计回显一致', echoOk, `URL=${detailUrl}；回显="${detailEcho.text?.slice(0, 120)}"`);

  // ── 清单 8：500 容错 ──
  await page.route('**/api/console/placeholders*', (route) => route.fulfill({ status: 500, body: '{"message":"boom"}' }));
  await page.goto(`${BASE}/user/social-circles/new`, { waitUntil: 'networkidle' });
  await sleep(1500);
  await page.screenshot({ path: `${SHOT}/A06_placeholder_500_error.png`, fullPage: true });
  const errState = await page.evaluate(() => {
    const errBar = Array.from(document.querySelectorAll('div')).find((d) => d.textContent?.includes('可采集字段加载失败'));
    const retryBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === '重试');
    const nameInput = document.querySelector('input[type="text"], input:not([type])');
    const sourceSelect = Array.from(document.querySelectorAll('select')).length;
    const confirmBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === '确认');
    const sourceH3 = Array.from(document.querySelectorAll('h3')).find((h) => h.textContent?.trim() === '人员来源');
    return {
      hasErrBar: !!errBar,
      errText: errBar?.textContent?.replace(/\s+/g, ' ').trim(),
      hasRetry: !!retryBtn,
      hasNameInput: !!nameInput,
      selectCount: sourceSelect,
      hasConfirm: !!confirmBtn,
      hasSourceSection: !!sourceH3,
    };
  });
  rec('8a 500 时显示错误条 + 重试按钮', errState.hasErrBar && errState.hasRetry, JSON.stringify(errState));
  rec('8b 500 时页面其余部分仍可用不白屏', errState.hasNameInput && errState.hasConfirm && errState.hasSourceSection, `名称输入=${errState.hasNameInput} 确认按钮=${errState.hasConfirm} 人员来源区=${errState.hasSourceSection}`);
  // 恢复路由后点重试
  await page.unroute('**/api/console/placeholders*');
  await page.getByRole('button', { name: '重试' }).click();
  await sleep(1500);
  const recovered = await page.$$eval('label > input[type="checkbox"]', (xs) => xs.length);
  rec('8c 重试后恢复 12 项复选框', recovered === 12, `重试后复选框数=${recovered}`);
  await page.screenshot({ path: `${SHOT}/A07_after_retry.png`, fullPage: true });

  await browser.close();
  const fail = results.filter((r) => !r.pass).length;
  console.log(`\n== A 组结果：${results.length - fail}/${results.length} 通过 ==`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常：', e); process.exit(1); });
