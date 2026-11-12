/**
 * 回归验证：编辑器两个缺陷
 *   ① 维吾尔语「两端对齐」：预览/导出 DOM 必须真正铺满（white-space:pre 会禁 justify）
 *   ② 形状「清除填充色」：fill='transparent' 三端一律无填充（图片/视频由 href 决定除外）
 *
 * 运行：node scripts/_verify_fill_clear_and_justify.mjs
 * 依赖：packages/core/dist（服务端/Node 用 dist），puppeteer-core（经 apps/server 解析）。
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const relRequire = createRequire(import.meta.url);
const serverRequire = createRequire(path.join(root, 'apps/server/package.json'));

let fail = 0;
const ok = (cond, msg) => { if (!cond) { fail++; console.log('  FAIL ' + msg); } else console.log('  OK   ' + msg); };

/* ───────── Part A：填充三端一致性 ───────── */
console.log('=== Part A: 填充 transparent 三端一致 ===');
const core = relRequire(path.join(root, 'packages/core/dist/index.js'));
const { svgFill, domFillStyle, konvaFill } = core;
const IMG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function filled(el) {
  const sv = svgFill(el, 'f');
  const dm = domFillStyle(el);
  const k = konvaFill(el, { x: 0, y: 0, width: 100, height: 100 });
  return (sv.fillAttr !== 'transparent') || (!!dm.backgroundColor && dm.backgroundColor !== 'transparent') || !!dm.backgroundImage || (!!k.fill && k.fill !== 'transparent') || !!k.fillPatternImage;
}
const G = { type: 'linear', angle: 90, stops: [{ color: '#f00' }, { color: '#00f' }] };
const P = { kind: 'checker', foreground: '#111827', background: '#fff', scale: 1 };

ok(!filled({ type: 'rect', fill: 'transparent', fillType: 'solid' }), 'solid + transparent => 无填充');
ok(!filled({ type: 'rect', fill: 'transparent', fillType: 'gradient', gradientFill: G }), 'gradient + transparent => 无填充');
ok(!filled({ type: 'rect', fill: 'transparent', fillType: 'pattern', patternFill: P }), 'pattern + transparent => 无填充');
ok(!filled({ type: 'rect', fill: 'transparent', fillType: 'blend', blendMode: 'multiply' }), 'blend + transparent => 无填充');
ok(!filled({ type: 'rect', fill: 'transparent', fillType: 'image', imageFill: { href: '', fit: 'cover' } }), 'image + transparent + 空 href => 无填充');
ok(filled({ type: 'rect', fill: 'transparent', fillType: 'image', imageFill: { href: IMG, fit: 'cover' } }), 'image + transparent + 有 href => 仍渲染（不被 transparent 抑制）');
ok(filled({ type: 'rect', fill: '#4f8cff', fillType: 'solid' }), 'solid + color => 正常填充');
ok(filled({ type: 'rect', fill: '#4f8cff', fillType: 'gradient', gradientFill: G }), 'gradient + color => 正常渐变');
ok(filled({ type: 'rect', fill: '#4f8cff', fillType: 'pattern', patternFill: P }), 'pattern + color => 正常图案');
ok(!filled({ type: 'rect' }), '无 fill 属性（历史数据）=> 无填充');

/* ───────── Part B：真实维吾尔语两端对齐 ───────── */
console.log('\n=== Part B: 两端对齐 CSS 机制（pre vs pre-wrap）— 渲染器对阿拉伯文已改走 kashida，见 _verify_uyghur_kashida_justify.mjs ===');
const puppeteer = serverRequire('puppeteer-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const UY = 'بىز سىزنى توي مۇراسىمىغا تەكلىپ قىلىمىز ۋە سىزنىڭ كېلىشىڭىزنى چوڭقۇر ئۈمىد قىلىمىز بۇ بىزنىڭ شەرىپىمىز';

async function justify(ws) {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.setContent('<div id="c" style="position:relative;width:400px;height:300px;font-size:18px;background:#eee;"></div>');
    return await page.evaluate((ws, UY) => {
      const c = document.getElementById('c');
      const host = document.createElement('div');
      host.setAttribute('style', 'position:absolute;left:0;top:0;width:400px;height:300px;direction:rtl;');
      c.appendChild(host);
      const s = document.createElement('span');
      s.setAttribute('style', 'position:absolute;left:0;top:0;display:block;width:100%;white-space:' + ws + ';font-size:18px;line-height:1.5;text-align:justify;text-align-last:justify;direction:rtl;');
      s.textContent = UY;
      host.appendChild(s);
      const cr = c.getBoundingClientRect();
      const backup = s.innerHTML;
      s.innerHTML = s.textContent.split(/\s+/).filter(Boolean).map(w => '<span class="w">' + w + '</span>').join(' ');
      const rects = [...s.querySelectorAll('.w')].map(n => { const r = n.getBoundingClientRect(); return { left: r.left - cr.left, right: r.right - cr.left, top: r.top - cr.top }; });
      s.innerHTML = backup;
      // 第一行（按 top 分组）
      let top0 = rects[0].top, L = Infinity, R = -Infinity;
      for (const r of rects) { if (Math.abs(r.top - top0) > 5) break; L = Math.min(L, r.left); R = Math.max(R, r.right); }
      return { containerW: cr.width, firstLineSpan: +(R - L).toFixed(1) };
    }, ws, UY);
  } finally { await browser.close(); }
}

const pre = await justify('pre');
const preWrap = await justify('pre-wrap');
console.log('  pre      firstLineSpan=' + pre.firstLineSpan + ' / ' + pre.containerW);
console.log('  pre-wrap firstLineSpan=' + preWrap.firstLineSpan + ' / ' + pre.containerW);
ok(Math.abs(preWrap.firstLineSpan - preWrap.containerW) < 2, 'pre-wrap 首行铺满容器（justify 生效）');
ok(pre.firstLineSpan > preWrap.containerW * 1.02, 'pre 不 justify/溢出（复现原缺陷）');

console.log('\n' + (fail === 0 ? 'ALL PASS' : 'FAILURES: ' + fail));
process.exit(fail === 0 ? 0 : 1);
