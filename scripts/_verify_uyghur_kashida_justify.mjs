/**
 * 回归验证：维吾尔语「两端对齐」的延长线（kashida）三端一致。
 *
 * 缺陷：编辑器 Konva 的 justifySceneFunc 用 kashidaForJustify 插延长符铺满；
 *       预览/导出 DOM 曾只靠 CSS text-align:justify —— Chromium 对 RTL 阿拉伯文
 *       不会插 kashida → 延长线在两链路丢失。
 * 修复：SchemaRenderer 对拉伸行同样调用 kashidaForJustify（同一函数/同一测量基准）。
 *
 * 本脚本在真实浏览器里加载 dev server 的源码模块（/@fs），用真实 canvas 度量 + 真实 DOM
 * 渲染，验证：① 阿拉伯文行插入 U+0640 且铺满内容框；② 非阿拉伯文原样返回（回落 CSS justify）。
 *
 * 前置：web dev server 运行中（http://localhost:5173）。
 * 运行：node scripts/_verify_uyghur_kashida_justify.mjs
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverRequire = createRequire(path.join(root, 'apps/server/package.json'));
const puppeteer = serverRequire('puppeteer-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = process.env.WEB_BASE_URL || 'http://localhost:5173';
const ROOT_POSIX = root.replace(/\\/g, '/');

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
try {
  const page = await browser.newPage();
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });

  const r = await page.evaluate(async (ROOT) => {
    const core = await import('/@fs/' + ROOT + '/packages/core/src/text.ts');
    const tl = await import('/@fs/' + ROOT + '/packages/render/src/lib/textLayout.ts');
    const { kashidaForJustify } = core;
    const { measureTextWidth, buildCanvasFont, layoutText } = tl;

    const fontSize = 16;
    const measure = (t) => measureTextWidth(t, buildCanvasFont({ fontSize, fontFamily: 'sans-serif' }), fontSize);
    const boxW = 400;
    const UY = 'بىز سىزنى توي مۇراسىمىغا تەكلىپ قىلىمىز ۋە سىزنىڭ كېلىشىڭىزنى ئۈمىد قىلىمىز';
    const ZH = '请柬邀请函邀请您参加我们的婚礼庆典活动敬请光临';

    const domWidth = (text) => {
      const span = document.createElement('span');
      span.setAttribute('style', `position:absolute;left:-9999px;top:0;display:block;width:${boxW}px;white-space:pre;text-align:right;direction:rtl;font-size:${fontSize}px;font-family:sans-serif;`);
      span.textContent = text;
      document.body.appendChild(span);
      const range = document.createRange();
      range.selectNodeContents(span);
      const w = range.getBoundingClientRect().width;
      span.remove();
      return w;
    };

    const line = layoutText({ text: UY, fontSize, fontFamily: 'sans-serif', letterSpacing: 0, lineHeight: 1.5, width: boxW, height: 400, wrap: 'word' }).lines[0];
    const expanded = kashidaForJustify(line.text, boxW - line.width, fontSize, measure);

    const zhLine = layoutText({ text: ZH, fontSize, fontFamily: 'sans-serif', letterSpacing: 0, lineHeight: 1.5, width: 200, height: 400, wrap: 'word' }).lines[0];
    const zhExpanded = kashidaForJustify(zhLine.text, 200 - zhLine.width, fontSize, measure);

    return {
      tatweelCount: (expanded.match(/\u0640/g) || []).length,
      wOrig: domWidth(line.text),
      wExpanded: domWidth(expanded),
      boxW,
      zhUnchanged: zhExpanded === zhLine.text,
    };
  }, ROOT_POSIX);

  const fill = r.wExpanded / r.boxW;
  const checks = [
    ['阿拉伯文行插入延长符 U+0640 (count=' + r.tatweelCount + ')', r.tatweelCount > 0],
    ['原始行未铺满 (wOrig=' + r.wOrig.toFixed(1) + ')', r.wOrig < r.boxW * 0.97],
    ['kashida 后铺满内容框 (' + (fill * 100).toFixed(1) + '%)', fill > 0.97 && fill <= 1.03],
    ['非阿拉伯文原样返回（回落 CSS justify）', r.zhUnchanged],
  ];
  let fail = 0;
  console.log('=== 维吾尔语两端对齐 kashida（真实浏览器 + 真实 canvas 度量）===');
  for (const [msg, ok] of checks) { if (!ok) fail++; console.log('  ' + (ok ? 'OK  ' : 'FAIL') + ' ' + msg); }
  console.log('\n' + (fail === 0 ? 'ALL PASS' : 'FAILURES: ' + fail));
  process.exitCode = fail === 0 ? 0 : 1;
} finally {
  await browser.close();
}
