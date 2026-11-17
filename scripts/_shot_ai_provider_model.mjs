import { chromium } from 'playwright';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const API = 'http://127.0.0.1:3000/api';
const ADMIN_WEB = 'http://localhost:5174';
const ADMIN = { type: 'phone', account: '13800000002', password: 'dev123456' };

const lr = await fetch(API + '/auth/login', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(ADMIN),
});
const d = await lr.json();
const b = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 1000 } });
await ctx.addInitScript(([t, u]) => {
  localStorage.setItem('h5_admin_token', t);
  if (u) localStorage.setItem('h5_admin_user', u);
}, [d.accessToken, JSON.stringify(d.user ?? {})]);
const p = await ctx.newPage();
await p.goto(`${ADMIN_WEB}/admin/ai-providers`, { waitUntil: 'domcontentloaded' });
await new Promise((r) => setTimeout(r, 2500));

// 打开「Ollama」这条的编辑抽屉（真实已保存配置）；行内操作是 <a> 链接，不是 Button
await p
  .locator('tbody tr')
  .filter({ hasText: 'Ollama' })
  .getByText('编辑', { exact: true })
  .first()
  .click();
const drawer = p.locator('.ant-drawer-content').last();
await drawer.waitFor({ state: 'visible', timeout: 10000 });
await new Promise((r) => setTimeout(r, 500));

// 点「获取模型」（编辑态且未重填 Key → 走已落库 :id/models）
await drawer.getByRole('button', { name: /获取模型/ }).click();
await p.locator('.ant-select-dropdown:visible .ant-select-item-option').first().waitFor({ timeout: 20000 }).catch(() => {});
await new Promise((r) => setTimeout(r, 400));
await p.screenshot({ path: path.join(__dirname, '../shots/_ai_provider_model_dropdown.png'), fullPage: false });

// 再点一次输入框展开下拉，截下拉全貌
await drawer.locator('input#model').click();
await new Promise((r) => setTimeout(r, 600));
await p.screenshot({ path: path.join(__dirname, '../shots/_ai_provider_model_dropdown_open.png'), fullPage: false });

console.log('drawer text:\n' + (await drawer.evaluate((n) => n.innerText)).slice(0, 400));
await b.close();
