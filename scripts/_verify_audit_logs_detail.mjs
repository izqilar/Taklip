/**
 * 验证「操作日志」详情弹窗：
 *  - 变更前 / 变更后 不再直接输出原始 JSON（不应出现 {" 这类裸 JSON 字面量）
 *  - 字段名被中文化（昵称 / 服务商状态 / 状态 …）
 *  - 动作 / 目标类型 显示中文标签而非机器码
 * 运行前置：admin :5174 + server :3000 在线。
 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(__dirname, '../apps/server/package.json'));
const puppeteer = require('puppeteer-core');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const BASE = process.env.ADMIN_BASE || 'http://localhost:5174';
const ACCOUNT = process.env.ADMIN_ACCOUNT || '13800000002';
const PASSWORD = process.env.ADMIN_PASSWORD || 'dev123456';

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
const log = (m) => console.log(m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? ' — ' + detail : ''}`);
};

try {
  // 登录
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle2', timeout: 60000 });
  await page.evaluate(() => {
    const btn = document.querySelector('button[type="submit"]');
    if (btn) btn.click();
  });
  await sleep(3500);
  const afterLogin = page.url();
  check('登录成功（离开 /login）', !/\/login/.test(afterLogin), afterLogin);

  // 进入操作日志
  await page.goto(`${BASE}/admin/audit-logs`, { waitUntil: 'networkidle2', timeout: 60000 });
  await sleep(1500);
  await page.waitForSelector('.ant-table-tbody > tr', { timeout: 20000 }).catch(() => {});
  const rowCount = await page.$$eval('.ant-table-tbody > tr', (rs) => rs.length);
  log(`列表行数：${rowCount}`);
  check('列表有数据', rowCount > 0, `rows=${rowCount}`);

  let scanned = 0;
  let sawSnapshot = false;
  let sawRawJson = false;
  let sawHumanField = false;
  let sawZhAction = false;
  let sawMachineCode = false;

  const maxRows = Math.min(rowCount, 10);
  for (let i = 0; i < maxRows; i++) {
    // 重新取当前页的行（关闭弹窗后 DOM 可能重渲染）
    const rowOk = await page.evaluate((idx) => {
      const rows = document.querySelectorAll('.ant-table-tbody > tr');
      const row = rows[idx];
      if (!row) return false;
      const spans = Array.from(row.querySelectorAll('span'));
      const det = spans.find((s) => s.textContent && s.textContent.trim() === '详情');
      if (!det) return false;
      det.click();
      return true;
    }, i);
    if (!rowOk) continue;
    await sleep(700);
    const modal = await page.$('.ant-modal-content');
    if (!modal) { await sleep(300); continue; }
    const text = await modal.evaluate((el) => el.innerText);
    scanned++;

    // 裸 JSON 字面量（{ 紧随 " 的字段），例如 {"nickname"
    if (/\{[\s]*"[\w]+"\s*:/.test(text)) sawRawJson = true;
    // 中文动作标签（非机器码）：列表里的动作列在弹窗中也会显示
    if (/重新提交入队申请|通过服务商|驳回服务商|批准提现|删除服务商|恢复用户|等级变更|新增员工|通过入队申请|驳回入队申请/.test(text)) sawZhAction = true;
    // 机器码残存（动作/目标类型）
    if (/JOIN_APPLICATION_RESUBMIT|TEAM_JOIN_APPLICATION|QUALIFICATION_APPLICATION|PROVIDER_APPROVE|WITHDRAWAL_APPROVE/.test(text)) sawMachineCode = true;
    // 中文化字段名
    if (/昵称|服务商状态|区域路径|区域ID|状态|原状态|审批意见|服务角色/.test(text)) sawHumanField = true;
    // 存在变更前/变更后数据块（非 —）
    if (text.includes('变更前') && text.includes('变更后')) sawSnapshot = true;

    // 关闭弹窗
    await page.evaluate(() => {
      const c = document.querySelector('.ant-modal-close');
      if (c) c.click();
    });
    await sleep(500);
  }

  log(`扫描弹窗数：${scanned}`);
  check('详情弹窗可打开', scanned > 0, `scanned=${scanned}`);
  check('弹窗内未出现裸 JSON 结构体', !sawRawJson);
  check('变更前/变更后 字段已渲染', sawSnapshot);
  check('字段名已中文化', sawHumanField);
  check('动作显示中文标签', sawZhAction);
  check('无机器码残存（动作/目标类型）', !sawMachineCode);
} catch (e) {
  log('ERROR: ' + (e && e.stack ? e.stack : e));
  failed++;
} finally {
  await browser.close();
  log(`\n结果：${failed === 0 ? '全部通过' : failed + ' 项失败'}`);
  process.exit(failed === 0 ? 0 : 1);
}
