const fs = require('fs');
const puppeteer = require('puppeteer-core');
const p1 = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const p2 = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
console.log('p1 exists:', fs.existsSync(p1));
console.log('p2 exists:', fs.existsSync(p2));
const exe = fs.existsSync(p1) ? p1 : (fs.existsSync(p2) ? p2 : null);
console.log('selected exe:', exe);
(async () => {
  if (!exe) { console.error('NO BROWSER'); process.exit(2); }
  const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
  const page = await browser.newPage();
  await page.goto('file:///C:/tmp/justify_test.html');
  const r = await page.evaluate(() => window.__measure('s'));
  console.log('PRE      :', JSON.stringify(r), 'justified?', Math.abs(r.lastRight - r.containerW) < 1);
  const r2 = await page.evaluate(() => { const s = document.getElementById('s'); s.style.whiteSpace = 'pre-wrap'; return window.__measure('s'); });
  console.log('PRE-WRAP :', JSON.stringify(r2), 'justified?', Math.abs(r2.lastRight - r2.containerW) < 1);
  await browser.close();
})().catch((e) => { console.error('LAUNCH ERR:', e.message); process.exit(1); });
