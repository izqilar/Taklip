/**
 * QA 回归轮 · A 组：BUG-1 闭环（web + admin 两端各一遍）
 * 验点：勾选「称谓」→ 预览显示「先生 / 女士（按性别自动填充）」（非「自动填充，无需填写」）
 *       → 提交 POST body 中 guest_title 带 autoFrom:'gender' → 跳详情页 → 活动设计回显含称谓
 * 运行：node scripts/_qa_activity_design/regression_round2_a.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const SHOT = 'scripts/_qa_activity_design';
fs.mkdirSync(SHOT, { recursive: true });

const results = [];
function rec(id, pass, observed) {
  results.push({ id, pass, observed });
  console.log(`${pass ? 'PASS' : 'FAIL'} [${id}] ${observed}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 在创建页勾选字段并读取实时预览区文本 */
async function pickAndReadPreview(page, picks) {
  for (const name of picks) {
    await page.locator('label:has(input[type="checkbox"])', { hasText: name }).first().click();
    await sleep(300);
  }
  await sleep(500);
  return page.evaluate(() => {
    const all = Array.from(document.querySelectorAll('div'));
    const container = all.find((d) => {
      const spans = Array.from(d.querySelectorAll('span'));
      return spans.some((s) => s.textContent?.trim() === '实时预览');
    });
    if (!container) return { ok: false };
    // 预览块：grid 直接子 div，内含 label + 控件
    const blocks = Array.from(container.querySelectorAll('div')).filter((d) => {
      const lab = d.querySelector('label');
      return lab && (d.querySelector('input') || d.querySelector('textarea'));
    });
    return {
      ok: true,
      blocks: blocks.map((b) => ({
        label: b.querySelector('label')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
        text: b.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      })),
    };
  });
}

/** 提交并等待跳转详情页，返回 POST body 与详情页 URL */
async function submitAndCapture(page, postBodies, circleName) {
  await page.locator('input[placeholder="如：王家婚礼亲友团"]').fill(circleName);
  await page.getByRole('button', { name: '确认' }).click();
  await page.waitForURL(/\/user\/social-circles\/[^/]+$/, { timeout: 15000 }).catch(() => {});
  await sleep(2000);
  return page.url();
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });

  // ═══════════ 视图 1：web :5173 ═══════════
  {
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error('[web pageerror]', e.message));
    const postBodies = [];
    page.on('request', (req) => {
      if (/\/api\/social-circles/.test(req.url()) && req.method() === 'POST') postBodies.push(req.postData());
    });

    await page.goto('http://localhost:5173/login', { waitUntil: 'networkidle' });
    await page.locator('input[type="tel"]').first().fill('13900001001');
    await page.locator('input[type="password"]').first().fill('Test123456');
    await page.locator('button[type="submit"]').first().click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 }).catch(() => {});
    await sleep(800);

    await page.goto('http://localhost:5173/user/social-circles/new', { waitUntil: 'networkidle' });
    await sleep(2000);

    // A1: 12 项复选框 + 称谓存在
    const boxes = await page.$$eval('label', (labels) =>
      labels
        .filter((l) => l.querySelector(':scope > input[type="checkbox"]'))
        .map((l) => ({ text: l.textContent?.replace(/\s+/g, ' ').trim() ?? '', checked: l.querySelector('input').checked, disabled: l.querySelector('input').disabled })),
    );
    const hasTitle = boxes.some((b) => b.text.includes('称谓'));
    const nameBox = boxes.find((b) => b.text.includes('姓名'));
    rec('A1 web 12 项复选框 + 姓名默认锁定', boxes.length === 12 && hasTitle && !!nameBox?.checked && !!nameBox?.disabled, `共 ${boxes.length} 项；称谓存在=${hasTitle}；姓名 checked=${nameBox?.checked} disabled=${nameBox?.disabled}`);

    // A2: 勾选称谓 → 预览文案
    const pv = await pickAndReadPreview(page, ['称谓', '性别']);
    await page.screenshot({ path: `${SHOT}/R2-A2_web_title_preview.png`, fullPage: true });
    const titleBlock = pv.blocks?.find((b) => b.label.includes('称谓'));
    const wantText = '先生 / 女士（按性别自动填充）';
    const badText = '自动填充，无需填写';
    rec(
      'A2 web 称谓预览 = 先生/女士（按性别自动填充）',
      !!titleBlock && titleBlock.text.includes(wantText) && !titleBlock.text.includes(badText),
      `预览块="${titleBlock?.text}"`,
    );

    // A3: 提交 → POST body 带 autoFrom
    const detailUrl = await submitAndCapture(page, postBodies, `QA回归-BUG1-web-${Date.now()}`);
    const body = postBodies.find((b) => b && b.includes('guest_title'));
    let autoFromOk = false;
    let bodyInfo = '未捕获 POST body';
    if (body) {
      try {
        const j = JSON.parse(body);
        const t = (j.collectFieldDefs ?? []).find((d) => d.key === 'guest_title');
        autoFromOk = t && t.kind === 'auto' && t.autoFrom === 'gender';
        bodyInfo = `guest_title=${JSON.stringify(t)}`;
      } catch (e) {
        bodyInfo = `body 解析失败: ${body.slice(0, 200)}`;
      }
    }
    rec('A3 web POST body guest_title 带 autoFrom=gender', autoFromOk, bodyInfo);
    await page.screenshot({ path: `${SHOT}/R2-A3_web_before_submit.png`, fullPage: true });

    // A4: 跳详情页 + 活动设计回显含称谓
    const onDetail = /\/user\/social-circles\/[^/]+$/.test(detailUrl);
    await page.screenshot({ path: `${SHOT}/R2-A4_web_detail_echo.png`, fullPage: true });
    const echo = await page.evaluate(() => {
      const h = Array.from(document.querySelectorAll('h3')).find((x) => x.textContent?.trim() === '活动设计');
      if (!h) return { ok: false };
      const box = h.closest('div')?.parentElement;
      return { ok: true, text: box?.textContent?.replace(/\s+/g, ' ').trim()?.slice(0, 200) };
    });
    rec(
      'A4 web 提交成功跳详情且回显含称谓',
      onDetail && echo.ok && echo.text.includes('称谓') && echo.text.includes('姓名'),
      `URL=${detailUrl}；回显="${echo.text}"`,
    );
    console.log(`[web 清理提示] 新建圈 URL=${detailUrl}`);
    await page.close();
  }

  // ═══════════ 视图 2：admin :5174（正常用户视角，无 subject） ═══════════
  {
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error('[admin pageerror]', e.message));
    const postBodies = [];
    page.on('request', (req) => {
      if (/\/api\/social-circles/.test(req.url()) && req.method() === 'POST') postBodies.push(req.postData());
    });

    await page.goto('http://localhost:5174/login', { waitUntil: 'networkidle' });
    await sleep(1000);
    await page.locator('#account').fill('13800000002');
    await page.locator('#password').fill('dev123456');
    await page.getByRole('button', { name: /登\s*录/ }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 }).catch(() => {});
    await sleep(1500);

    await page.goto('http://localhost:5174/user/social-circles/new', { waitUntil: 'networkidle' });
    await sleep(2500);

    // B1: 12 项 + 称谓复选框存在
    const boxes = await page.$$eval('label', (labels) =>
      labels
        .filter((l) => l.querySelector(':scope > input[type="checkbox"]'))
        .map((l) => ({ text: l.textContent?.replace(/\s+/g, ' ').trim() ?? '', checked: l.querySelector('input').checked, disabled: l.querySelector('input').disabled })),
    );
    const hasTitle = boxes.some((b) => b.text.includes('称谓'));
    const nameBox = boxes.find((b) => b.text.includes('姓名'));
    rec('B1 admin 用户视角 12 项复选框 + 姓名默认锁定', boxes.length === 12 && hasTitle && !!nameBox?.checked && !!nameBox?.disabled, `共 ${boxes.length} 项；称谓存在=${hasTitle}；姓名 checked=${nameBox?.checked} disabled=${nameBox?.disabled}`);

    // B2: 勾选称谓 → 预览文案
    const pv = await pickAndReadPreview(page, ['称谓', '性别']);
    await page.screenshot({ path: `${SHOT}/R2-B2_admin_title_preview.png`, fullPage: true });
    const titleBlock = pv.blocks?.find((b) => b.label.includes('称谓'));
    const wantText = '先生 / 女士（按性别自动填充）';
    const badText = '自动填充，无需填写';
    rec(
      'B2 admin 称谓预览 = 先生/女士（按性别自动填充）',
      !!titleBlock && titleBlock.text.includes(wantText) && !titleBlock.text.includes(badText),
      `预览块="${titleBlock?.text}"`,
    );

    // B3: 提交 → POST body 带 autoFrom + 详情回显
    const detailUrl = await submitAndCapture(page, postBodies, `QA回归-BUG1-admin-${Date.now()}`);
    const body = postBodies.find((b) => b && b.includes('guest_title'));
    let autoFromOk = false;
    let bodyInfo = '未捕获 POST body';
    if (body) {
      try {
        const j = JSON.parse(body);
        const t = (j.collectFieldDefs ?? []).find((d) => d.key === 'guest_title');
        autoFromOk = t && t.kind === 'auto' && t.autoFrom === 'gender';
        bodyInfo = `guest_title=${JSON.stringify(t)}`;
      } catch (e) {
        bodyInfo = `body 解析失败: ${body.slice(0, 200)}`;
      }
    }
    rec('B3 admin POST body guest_title 带 autoFrom=gender', autoFromOk, bodyInfo);
    await page.screenshot({ path: `${SHOT}/R2-B3_admin_before_submit.png`, fullPage: true });

    const onDetail = /\/user\/social-circles\/[^/]+$/.test(detailUrl);
    await page.screenshot({ path: `${SHOT}/R2-B4_admin_detail_echo.png`, fullPage: true });
    const echo = await page.evaluate(() => {
      const h = Array.from(document.querySelectorAll('h3')).find((x) => x.textContent?.trim() === '活动设计');
      if (!h) return { ok: false };
      const box = h.closest('div')?.parentElement;
      return { ok: true, text: box?.textContent?.replace(/\s+/g, ' ').trim()?.slice(0, 200) };
    });
    rec(
      'B4 admin 提交成功跳详情且回显含称谓',
      onDetail && echo.ok && echo.text.includes('称谓') && echo.text.includes('姓名'),
      `URL=${detailUrl}；回显="${echo.text}"`,
    );
    console.log(`[admin 清理提示] 新建圈 URL=${detailUrl}`);
    await page.close();
  }

  await browser.close();
  const fail = results.filter((r) => !r.pass).length;
  console.log(`\n== A 组回归结果：${results.length - fail}/${results.length} 通过 ==`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常：', e); process.exit(1); });
