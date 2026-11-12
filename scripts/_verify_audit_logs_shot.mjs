import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(__dirname, '../apps/server/package.json'));
const puppeteer = require('puppeteer-core');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = 'http://localhost:5174';
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox','--disable-dev-shm-usage','--font-render-hinting=none'], defaultViewport: { width: 1600, height: 1000 } });
const page = await browser.newPage();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle2' });
  await page.evaluate(() => { const b=document.querySelector('button[type="submit"]'); if(b) b.click(); });
  await sleep(3500);
  await page.goto(`${BASE}/admin/audit-logs`, { waitUntil: 'networkidle2' });
  await sleep(1500);
  await page.waitForSelector('.ant-table-tbody > tr', { timeout: 20000 });
  // 找到含“变更前/变更后”数据的弹窗
  let shot = false;
  const rows = await page.$$('.ant-table-tbody > tr');
  for (let i=0;i<rows.length && !shot;i++){
    const ok = await page.evaluate((idx)=>{const rs=document.querySelectorAll('.ant-table-tbody > tr');const r=rs[idx];if(!r)return false;const s=Array.from(r.querySelectorAll('span')).find(x=>x.textContent&&x.textContent.trim()==='详情');if(!s)return false;s.click();return true;},i);
    if(!ok) continue;
    await sleep(700);
    const modal = await page.$('.ant-modal-content');
    if(!modal){await sleep(300);continue;}
    const t = await modal.evaluate(e=>e.innerText);
    if(t.includes('变更前')&&t.includes('变更后')&&!/\{[\s]*"[\w]+"\s*:/.test(t)){
      await modal.screenshot({ path: path.join(__dirname,'../shots/audit_logs_detail.png') });
      shot = true;
    }
    await page.evaluate(()=>{const c=document.querySelector('.ant-modal-close');if(c)c.click();});
    await sleep(400);
  }
  console.log(shot ? 'SHOT_OK' : 'NO_SNAPSHOT_MODAL');
} finally { await browser.close(); }
