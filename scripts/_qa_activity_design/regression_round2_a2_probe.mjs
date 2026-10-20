/**
 * QA 回归轮 · A 组补探（只读，不提交）：验证勾选「称谓」后实时预览文案
 * 定位策略：span[精确文本=实时预览] → closest('div').parentElement = 预览容器
 *           → 容器内 computed display:grid 的 div = 预览字段 grid → children 即字段块
 * 运行：node scripts/_qa_activity_design/regression_round2_a2_probe.mjs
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

/** 读取实时预览区的字段块（label + 全文） */
async function readPreviewBlocks(page) {
  return page.evaluate(() => {
    const span = Array.from(document.querySelectorAll('span')).find((s) => (s.textContent ?? '').trim() === '实时预览');
    if (!span) return { ok: false, reason: '未找到「实时预览」标题' };
    const container = span.closest('div')?.parentElement;
    if (!container) return { ok: false, reason: '预览容器定位失败' };
    const grids = Array.from(container.querySelectorAll('div')).filter((d) => getComputedStyle(d).display === 'grid');
    if (!grids.length) return { ok: false, reason: '预览容器内无 grid' };
    const grid = grids[grids.length - 1];
    const blocks = Array.from(grid.children).map((b) => ({
      label: b.querySelector('label')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      text: b.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    }));
    return { ok: true, blocks };
  });
}

async function pick(page, names) {
  for (const n of names) {
    await page.locator('label:has(input[type="checkbox"])', { hasText: n }).first().click();
    await sleep(300);
  }
  await sleep(600);
}

const WANT = '先生 / 女士（按性别自动填充）';
const BAD = '自动填充，无需填写';

(async () => {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });

  // ── web :5173 ──
  {
    const page = await ctx.newPage();
    await page.goto('http://localhost:5173/login', { waitUntil: 'networkidle' });
    await page.locator('input[type="tel"]').first().fill('13900001001');
    await page.locator('input[type="password"]').first().fill('Test123456');
    await page.locator('button[type="submit"]').first().click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 }).catch(() => {});
    await sleep(800);

    await page.goto('http://localhost:5173/user/social-circles/new', { waitUntil: 'networkidle' });
    await sleep(2000);
    await pick(page, ['称谓', '性别']);
    const pv = await readPreviewBlocks(page);
    await page.screenshot({ path: `${SHOT}/R2-A2_web_title_preview.png`, fullPage: true });
    const t = pv.blocks?.find((b) => b.label.includes('称谓'));
    const g = pv.blocks?.find((b) => b.label.includes('性别'));
    rec(
      'A2 web 称谓预览 = 先生/女士（按性别自动填充）',
      !!t && t.text.includes(WANT) && !t.text.includes(BAD),
      `blocks=${JSON.stringify(pv.blocks)}`,
    );
    rec('A2b web 性别预览仍为单选组（回归不破坏其它控件）', !!g && g.text.includes('男') && g.text.includes('女') && g.text.includes('保密'), `性别块="${g?.text}"`);
    await page.close();
  }

  // ── admin :5174（正常用户视角） ──
  {
    const page = await ctx.newPage();
    await page.goto('http://localhost:5174/login', { waitUntil: 'networkidle' });
    await sleep(1000);
    await page.locator('#account').fill('13800000002');
    await page.locator('#password').fill('dev123456');
    await page.getByRole('button', { name: /登\s*录/ }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 }).catch(() => {});
    await sleep(1500);

    await page.goto('http://localhost:5174/user/social-circles/new', { waitUntil: 'networkidle' });
    await sleep(2500);
    await pick(page, ['称谓', '性别']);
    const pv = await readPreviewBlocks(page);
    await page.screenshot({ path: `${SHOT}/R2-B2_admin_title_preview.png`, fullPage: true });
    const t = pv.blocks?.find((b) => b.label.includes('称谓'));
    const g = pv.blocks?.find((b) => b.label.includes('性别'));
    rec(
      'B2 admin 称谓预览 = 先生/女士（按性别自动填充）',
      !!t && t.text.includes(WANT) && !t.text.includes(BAD),
      `blocks=${JSON.stringify(pv.blocks)}`,
    );
    rec('B2b admin 性别预览仍为单选组（回归不破坏其它控件）', !!g && g.text.includes('男') && g.text.includes('女') && g.text.includes('保密'), `性别块="${g?.text}"`);
    await page.close();
  }

  await browser.close();
  const fail = results.filter((r) => !r.pass).length;
  console.log(`\n== A 组预览补探结果：${results.length - fail}/${results.length} 通过 ==`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('脚本异常：', e); process.exit(1); });
