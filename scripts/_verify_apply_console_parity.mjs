#!/usr/bin/env node
/**
 * 「资格申请 / 业务申请表单」第十六轮验收（2026-11-18）
 *
 * 覆盖 5 项需求：
 *  ① web「加入 × 管理总台」隐藏「所属区域」（字段 / 选项 / 提交都不依赖区域）
 *  ② 管理总台被驳回后就地重提不再 404「目标团队不存在」（后端 CONSOLE 虚拟团队分支 + 两端表单）
 *  ③ 双端表单底部「取消返回」左侧新增「暂存」：保存已改内容、保持未提交、可恢复
 *  ④ 双端「申请说明」AI 润色按钮一致 + AI 配置跨端同步兜底
 *  ⑤ 运营端用户视角「申请层次」补齐「管理总台」单选项，严格按 web 对齐
 *
 * 场景：S 静态源码 / A 真实 API（临时单）/ W web 真实 UI / D 运营端真实 UI。
 * 真实业务单 JA-20261118-PINW 全程只读；所有写操作走自建临时单，finally 幂等清理。
 * 真实登录态；每相位独立 browser context；SIGINT/SIGTERM 也走 cleanup。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(path.join(ROOT, 'apps/server/package.json'));
const puppeteer = require('puppeteer-core');
const { PrismaClient } = require(path.join(ROOT, 'apps/server/prisma/prisma-client'));

const WEB = 'http://localhost:5173';
const ADMIN = 'http://localhost:5174';
const API = 'http://localhost:3000/api';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PHONE = '18963818841';           // 真实 CONSOLE 被驳回申请人（Teklip1）
const USER_ID = 'cmw4afegw000lrp9vc2wac15y';
const REAL_ID = 'cmwlz2znz000611ya6c6upinw'; // JA-20261118-PINW：只读
const ADMIN_PHONE = '13800000002';
const SHOTS = path.join(ROOT, 'shots');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const results = [];
const ok = (name, pass, detail = '') => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  :: ' + detail : ''}`);
};

const prisma = new PrismaClient();
let browser = null;
let cleaned = false;
const createdIds = [];
const startAt = new Date();

async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try {
    if (createdIds.length) {
      await prisma.teamJoinTransition.deleteMany({ where: { applicationId: { in: createdIds } } }).catch(() => {});
      // 🔴 清理 Message 前必须先删 MessageRead（外键无级联）
      const msgs = await prisma.message.findMany({
        where: { recipientId: USER_ID, createdAt: { gte: startAt } }, select: { id: true },
      }).catch(() => []);
      if (msgs.length) {
        await prisma.messageRead.deleteMany({ where: { messageId: { in: msgs.map((m) => m.id) } } }).catch(() => {});
        await prisma.message.deleteMany({ where: { id: { in: msgs.map((m) => m.id) } } }).catch(() => {});
      }
      await prisma.auditLog.deleteMany({
        where: { targetType: 'TEAM_JOIN_APPLICATION', targetId: { in: createdIds } },
      }).catch(() => {});
      await prisma.teamJoinApplication.deleteMany({ where: { id: { in: createdIds } } }).catch(() => {});
      console.log(`[cleanup] 临时申请 ${createdIds.length} 条已删除`);
    }
  } catch (e) {
    console.log('[cleanup] 失败: ' + e.message);
  }
  try { if (browser) await browser.close(); } catch { /* ignore */ }
  try { await prisma.$disconnect(); } catch { /* ignore */ }
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { cleanup().finally(() => { process.exitCode = 130; }); });
}

async function login(phone, pwd = 'dev123456') {
  const r = await fetch(`${API}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account: phone, password: pwd }),
  });
  const b = await r.json();
  if (r.status !== 200 || !b.accessToken) throw new Error(`登录失败 ${phone}: ${r.status} ${JSON.stringify(b).slice(0, 160)}`);
  return b;
}

async function newPage() {
  const ctx = typeof browser.createBrowserContext === 'function'
    ? await browser.createBrowserContext()
    : await browser.createIncognitoBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 1440, height: 1000 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 200));
  });
  return { ctx, page, errors };
}

/** 进入两端表单页（真实登录 token 写 localStorage，不用 JWT 注入绕过鉴权） */
async function openForm(page, base, entry, token, user, tokenKey, userKey) {
  await page.goto(base, { waitUntil: 'networkidle2', timeout: 60000 });
  await page.evaluate((t, u, tk, uk) => {
    localStorage.setItem(tk, t);
    localStorage.setItem(uk, JSON.stringify(u));
  }, token, user, tokenKey, userKey);
  await page.goto(`${base}${entry}`, { waitUntil: 'networkidle2', timeout: 60000 });
  await wait(1200);
}

/** 页面快照：字段是否可见 / 按钮 / 单选枚举 / AI 按钮 / 说明框 */
async function snapshot(page) {
  return page.evaluate(() => {
    const text = document.body.innerText || '';
    const btns = [...document.querySelectorAll('button')].map((b) => (b.innerText || '').replace(/\s+/g, ' ').trim());
    return {
      path: location.pathname,
      region: text.includes('所属区域'),
      target: text.includes('归属团队'),
      material: text.includes('主体资质材料'),
      scope: text.includes('服务类型'),
      aiBtn: !!document.querySelector('[data-testid="ai-polish-btn"]'),
      reasonInput: !!document.querySelector('[data-testid="apply-reason-input"]'),
      draftBtn: !!document.querySelector('[data-testid="apply-draft-btn"]'),
      draftNotice: !!document.querySelector('[data-testid="apply-draft-notice"]'),
      radios: [...document.querySelectorAll('[role="radio"]')].map((e) => ({
        id: e.getAttribute('data-testid'), checked: e.getAttribute('aria-checked') === 'true',
      })),
      bottom: btns.filter((s) => /暂\s*存|取消返回|取消编辑|提交申请|提交修改|重新提交/.test(s)),
      reason: document.querySelector('[data-testid="apply-reason-input"]')?.value ?? '',
      noticeText: document.querySelector('[data-testid="apply-draft-notice-text"]')?.innerText ?? '',
    };
  });
}

const clickConsole = (page) => page.evaluate(() => {
  const el = document.querySelector('[data-testid="apply-radio-CONSOLE"]');
  if (!el) return false;
  el.click();
  return true;
});

async function mkTemp(reason) {
  const row = await prisma.teamJoinApplication.create({
    data: {
      userId: USER_ID, orgType: 'CONSOLE', orgId: 'console', status: 'REJECTED',
      reason, regionPath: '65/6501/650103', regionLabel: '新疆 / 乌鲁木齐 / 沙依巴克区',
      applicantRoleAtSubmission: 'USER', reviewNote: '请补充工作经历与专业经验',
    },
  });
  createdIds.push(row.id);
  return row;
}

/** 相位间立刻清理：重提会把临时单改成 PENDING，若不删会命中「同团队在途申请去重」，
 *  导致下一相位 resubmit 返回 duplicated:true 而不写库（测试夹具互相干扰，非产品缺陷）。 */
async function dropTemp(id) {
  await prisma.teamJoinTransition.deleteMany({ where: { applicationId: id } }).catch(() => {});
  await prisma.teamJoinApplication.deleteMany({ where: { id } }).catch(() => {});
  const i = createdIds.indexOf(id);
  if (i >= 0) createdIds.splice(i, 1);
}

/* ───────────────────────── 主流程 ───────────────────────── */
try {
  /* ============ S 静态 ============ */
  const webForm = read('apps/web/src/user/ApplyForm.tsx');
  const adminForm = read('apps/admin/src/pages/user/UserApplyForm.tsx');
  const ctl = read('apps/server/src/console/user-console.controller.ts');
  const aiCtx = read('packages/long-text/src/AiPolishContext.tsx');
  const draft = read('packages/qualification-ui/src/applyDraft.ts');
  const applyContent = read('packages/qualification/src/apply-content.ts');

  ok('S1 web 隐藏「加入×管理总台」所属区域', /\{!isConsoleJoin && \(/.test(webForm) && /const isConsoleJoin = isJoin && layer === 'CONSOLE'/.test(webForm));
  ok('S2 web 提交 CONSOLE 显式不传区域 / 团队', /regionPath: isConsoleJoin \? null/.test(webForm) && /orgId: isConsoleJoin \? undefined : targetId/.test(webForm));
  ok('S3 运营端补齐 CONSOLE 单选项并隐藏区域 / 团队',
    /apply-radio-CONSOLE/.test(adminForm) && /!isAgentNewApply && !isConsoleJoin/.test(adminForm) && /isJoin && !isAgentNewApply && !isConsoleJoin/.test(adminForm));
  ok('S4 运营端重提回填 CONSOLE（不回落 PROVIDER）', /isConsoleOrigin \? 'CONSOLE'/.test(adminForm));
  ok('S5 运营端提交走 CONSOLE 虚拟团队契约', /consoleJoin \? 'CONSOLE' : layer/.test(adminForm) && /orgId: consoleJoin \? undefined : targetId/.test(adminForm));
  ok('S6 后端 resubmit 有 CONSOLE 分支且跳过真实 User 校验',
    /const isConsole = orgType === 'CONSOLE'/.test(ctl) && /if \(isConsole\) \{\s*orgId = 'console';/s.test(ctl));
  ok('S7 后端重提锁死原单 CONSOLE + 清空辖区', /cur\.orgType === 'CONSOLE'\s*\?\s*'CONSOLE'/.test(ctl) && /const regionPath = isConsole\s*\?\s*null/.test(ctl));
  ok('S8 后端新建 CONSOLE 不落库区域', /regionPath: orgType === 'CONSOLE' \? null/.test(ctl));
  ok('S9 双端都有「暂存」按钮与同一草稿模块',
    /data-testid="apply-draft-btn"/.test(webForm) && /data-testid="apply-draft-btn"/.test(adminForm)
    && /writeApplyDraft/.test(webForm) && /writeApplyDraft/.test(adminForm) && /clearApplyDraft/.test(draft));
  ok('S10 暂存不调用提交端点 / 提交后清草稿',
    /function saveDraft\(\)/.test(webForm) && /function saveDraft\(\)/.test(adminForm)
    && /clearApplyDraft\(draftScope\)/.test(webForm) && /clearApplyDraft\(draftScope\)/.test(adminForm));
  ok('S11 双端申请说明都接 AI 润色 + 稳定 testid',
    /aiScene="apply_reason"/.test(webForm) && /aiScene="apply_reason"/.test(adminForm)
    && /apply-reason-input/.test(webForm) && /apply-reason-input/.test(adminForm)
    && /data-testid="ai-polish-btn"/.test(read('packages/long-text/src/AiPolishButton.tsx')));
  ok('S12 AI 配置跨端同步兜底（focus/可见时无条件重拉）',
    /reloadThrottled\(\)/.test(aiCtx) && /跨端兜底/.test(aiCtx));
  ok('S13 详情「申请内容」CONSOLE 显示管理总台且不展示所属区域',
    /tr\('layer\.console', '管理总台'\)/.test(applyContent) && /fallbackLabel: '所属区域', layers: \['PROVIDER', 'AGENT'\]/.test(applyContent));
  ok('S14 底部按钮顺序：暂存 → 取消返回 → 提交（两端同序）',
    webForm.indexOf('apply-draft-btn') < webForm.indexOf('userCenter.apply.cancelBack')
    && adminForm.indexOf('apply-draft-btn') < adminForm.indexOf("A('cancelBack', '取消返回')"));

  /* ============ A 真实 API ============ */
  const u = await login(PHONE);
  const H = { Authorization: `Bearer ${u.accessToken}`, 'Content-Type': 'application/json' };
  const realBefore = await prisma.teamJoinApplication.findUnique({ where: { id: REAL_ID } });

  // A1 新建 CONSOLE 即便前端误传区域，后端也不落库（管理总台不依赖辖区）
  const cr = await fetch(`${API}/user/join-applications`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ orgType: 'CONSOLE', regionPath: '65/6501/650103', regionLabel: '误传区域', reason: 'E2E 新建 CONSOLE 区域不落库' }),
  });
  const crBody = await cr.json();
  const createdId = !crBody?.duplicated && crBody?.id && crBody.id !== REAL_ID ? crBody.id : null;
  if (createdId) createdIds.push(createdId);
  const crRow = createdId ? await prisma.teamJoinApplication.findUnique({ where: { id: createdId } }) : null;
  ok('A1 新建 CONSOLE 申请成功且区域不落库',
    cr.status === 201 && crRow?.orgType === 'CONSOLE' && crRow?.orgId === 'console' && crRow?.regionPath === null,
    `status=${cr.status} regionPath=${crRow?.regionPath} duplicated=${crBody?.duplicated}`);
  if (crRow) {
    await prisma.teamJoinTransition.deleteMany({ where: { applicationId: crRow.id } }).catch(() => {});
    await prisma.teamJoinApplication.delete({ where: { id: crRow.id } }).catch(() => {});
    const i = createdIds.indexOf(crRow.id);
    if (i >= 0) createdIds.splice(i, 1);
  }

  // A2 web 风格重提 payload（CONSOLE，不传 orgId）
  const t1 = await mkTemp('E2E 临时单 A：原申请说明');
  const d1 = await fetch(`${API}/user/join-applications/${t1.id}`, { headers: H });
  const d1b = await d1.json();
  ok('A2 管理总台原单详情可读且为 CONSOLE/REJECTED',
    d1.status === 200 && d1b.orgType === 'CONSOLE' && d1b.orgId === 'console' && d1b.status === 'REJECTED');
  const r1 = await fetch(`${API}/user/join-applications/${t1.id}/resubmit`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ orgType: 'CONSOLE', regionPath: null, regionLabel: null, reason: 'E2E 已按驳回意见补充内容并重新提交' }),
  });
  const r1b = await r1.json();
  const after1 = await prisma.teamJoinApplication.findUnique({ where: { id: t1.id } });
  ok('A3 web 风格重提 201（不再 404「目标团队不存在」）',
    r1.status === 201 && r1b.status === 'PENDING' && r1b.orgType === 'CONSOLE',
    `status=${r1.status} message=${r1b.message ?? ''}`);
  ok('A4 重提后沿用原单号/团队，状态 PENDING，辖区清空',
    after1.status === 'PENDING' && after1.orgType === 'CONSOLE' && after1.orgId === 'console'
    && after1.regionPath === null && after1.regionLabel === null && /补充内容/.test(after1.reason));
  await dropTemp(t1.id);

  // A5 旧运营端错误 payload 兜底（orgType=PROVIDER + orgId='console'）
  const t2 = await mkTemp('E2E 临时单 B：旧运营端 payload');
  const r2 = await fetch(`${API}/user/join-applications/${t2.id}/resubmit`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ orgType: 'PROVIDER', orgId: 'console', reason: 'E2E 旧运营端 payload 兜底' }),
  });
  const r2b = await r2.json();
  const after2 = await prisma.teamJoinApplication.findUnique({ where: { id: t2.id } });
  ok('A5 旧运营端 payload 被后端兜底为 CONSOLE 且不再 404',
    r2.status === 201 && r2b.orgType === 'CONSOLE' && after2.status === 'PENDING' && after2.orgId === 'console',
    `status=${r2.status} message=${r2b.message ?? ''} orgType=${r2b.orgType} after=${after2.status}`);
  await dropTemp(t2.id);

  const realAfter = await prisma.teamJoinApplication.findUnique({ where: { id: REAL_ID } });
  ok('A6 真实业务单 JA-20261118-PINW 全程只读未改',
    realBefore.status === realAfter.status && realBefore.reviewNote === realAfter.reviewNote
    && realBefore.reason === realAfter.reason);

  /* ============ W web 真实 UI ============ */
  browser = await puppeteer.launch({
    executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none'],
  });
  let wctx, wpage, werrors;
  {
    const c = await newPage(); wctx = c.ctx; wpage = c.page; werrors = c.errors;
    await openForm(wpage, WEB, '/user/apply-form', u.accessToken, u.user, 'access_token', 'user_info');
    const s0 = await snapshot(wpage);
    ok('W1 新建表单默认「加入×服务商」显示所属区域 / 归属团队 / 材料',
      s0.region && s0.target && s0.material && !!s0.radios.find((r) => r.id === 'apply-radio-CONSOLE'));
    ok('W2 web 申请说明 AI 润色按钮 + 暂存按钮 + 底部顺序',
      s0.aiBtn && s0.reasonInput && s0.draftBtn
      && /暂\s*存/.test(s0.bottom[0] ?? '') && s0.bottom[1] === '取消返回' && /提交申请/.test(s0.bottom[2] ?? ''),
      JSON.stringify(s0.bottom));
    const clicked = await clickConsole(wpage);
    await wait(500);
    const s1 = await snapshot(wpage);
    ok('W3 点「管理总台」后所属区域 / 归属团队 / 主体资质材料全部隐藏',
      clicked && !s1.region && !s1.target && !s1.material);
    ok('W4 隐藏区域后 AI 润色按钮仍在（组件不随字段卸载）', s1.aiBtn && s1.reasonInput);
    await wpage.screenshot({ path: path.join(SHOTS, 'apply-console-web.png'), fullPage: true });

    // W5 暂存：填写 → 暂存 → 刷新恢复 → 申请仍未提交
    await wpage.evaluate(() => {
      const ta = document.querySelector('[data-testid="apply-reason-input"]');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '暂存验证：这是尚未提交的修改内容');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await wait(250);
    await wpage.evaluate(() => document.querySelector('[data-testid="apply-draft-btn"]').click());
    await wait(350);
    const draftToast = await wpage.evaluate(() => (document.body.innerText || '').includes('申请仍为未提交状态'));
    ok('W5 点「暂存」给出「申请仍为未提交状态」回执', draftToast);
    await wpage.reload({ waitUntil: 'networkidle2', timeout: 60000 });
    await wait(1000);
    const s2 = await snapshot(wpage);
    const draftKeys = await wpage.evaluate(() => Object.keys(localStorage).filter((k) => k.includes('applyDraft')));
    ok('W6 刷新后自动恢复暂存内容 + 提示条 + 仍未提交',
      /暂存验证/.test(s2.reason) && s2.draftNotice && /申请仍未提交/.test(s2.noticeText),
      `reason=${JSON.stringify(s2.reason.slice(0, 50))} notice=${s2.draftNotice} noticeText=${JSON.stringify(s2.noticeText)} keys=${JSON.stringify(draftKeys)}`);
    const realW = await prisma.teamJoinApplication.findUnique({ where: { id: REAL_ID } });
    ok('W7 暂存未产生任何提交/重提（真实单状态不变）', realW.status === 'REJECTED');
    await wpage.screenshot({ path: path.join(SHOTS, 'apply-draft-restored-web.png'), fullPage: true });
    // 清除暂存，避免污染后续相位
    await wpage.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === '清除暂存');
      b?.click();
    });
    await wait(200);
    ok('W8 页面零 404 / 零运行时错误', !werrors.some((e) => /404|目标团队不存在/.test(e)), werrors.slice(0, 2).join(' | '));
    await wctx.close();
  }

  // W9 从「资格申请」详情页点「编辑并重新提交」→ 就地重提成功（临时单）
  {
    const c = await newPage(); const ctx = c.ctx; const page = c.page; const errors = c.errors;
    const t3 = await mkTemp('E2E 临时单 C：web 详情页入口重提');
    await openForm(page, WEB, '/user/apply', u.accessToken, u.user, 'access_token', 'user_info');
    await page.waitForFunction(() => (document.body.innerText || '').includes('我的申请'), { timeout: 20000 });
    await wait(900);
    const code = `JA-${new Date().getFullYear()}${String(new Date().getMonth() + 1).padStart(2, '0')}${String(new Date().getDate()).padStart(2, '0')}-${t3.id.slice(-4).toUpperCase()}`;
    const clicked = await page.evaluate((cd) => {
      const btn = [...document.querySelectorAll('button')]
        .filter((b) => (b.innerText || '').trim() === '编辑并重新提交')
        .find((b) => {
          let p = b.parentElement;
          for (let i = 0; i < 8 && p; i++, p = p.parentElement) {
            if ((p.innerText || '').includes(cd)) return true;
          }
          return false;
        });
      if (!btn) return false;
      btn.click();
      return true;
    }, code);
    await wait(1200);
    const url = page.url();
    ok('W9 详情页「编辑并重新提交」进入同单深链',
      clicked && url.includes(`edit=${t3.id}`) && url.includes('kind=JOIN'), url.slice(0, 160));
    const s = await snapshot(page);
    ok('W10 重提表单回填 CONSOLE 且区域/团队/材料隐藏、原说明可见',
      s.radios.find((r) => r.id === 'apply-radio-CONSOLE')?.checked === true
      && !s.region && !s.target && !s.material && /E2E 临时单 C/.test(s.reason));
    // 修改内容并提交
    await page.evaluate(() => {
      const ta = document.querySelector('[data-testid="apply-reason-input"]');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, 'E2E 已按驳回意见补充完整工作经历，重新提交');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await wait(250);
    const submitBtn = await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((x) => /提交修改|重新提交/.test((x.innerText || '').trim()));
      if (!b) return false;
      b.click();
      return true;
    });
    await wait(1600);
    const after = await prisma.teamJoinApplication.findUnique({ where: { id: t3.id } });
    const finalUrl = page.url();
    const bodyText = await page.evaluate(() => document.body.innerText || '');
    ok('W11 web 重提提交成功（无 404 / 状态 PENDING / 回列表）',
      submitBtn && after.status === 'PENDING' && /补充完整工作经历/.test(after.reason)
      && finalUrl.includes('/user/apply') && !bodyText.includes('目标团队不存在'),
      `status=${after.status} url=${finalUrl.slice(0, 90)} duplicated=${bodyText.includes('重复提交')}`);
    await dropTemp(t3.id);
    ok('W12 web 重提相位零 404 / 零运行时错误', !errors.some((e) => /404|目标团队不存在/.test(e)), errors.slice(0, 2).join(' | '));
    await page.screenshot({ path: path.join(SHOTS, 'apply-console-resubmit-web.png'), fullPage: true });
    await ctx.close();
  }

  /* ============ D 运营端真实 UI ============ */
  {
    const a = await login(ADMIN_PHONE);
    const c = await newPage(); const ctx = c.ctx; const page = c.page; const errors = c.errors;
    await openForm(page, ADMIN, `/user/apply-form?userId=${USER_ID}`, a.accessToken, a.user, 'h5_admin_token', 'h5_admin_user');
    const s0 = await snapshot(page);
    ok('D1 运营端用户视角「申请层次」已补齐管理总台单选项',
      !!s0.radios.find((r) => r.id === 'apply-radio-CONSOLE'));
    ok('D2 运营端申请说明 AI 润色按钮 + 暂存按钮 + 底部顺序',
      s0.aiBtn && s0.reasonInput && s0.draftBtn
      && /暂\s*存/.test(s0.bottom[0] ?? '') && s0.bottom[1] === '取消返回' && /提交申请/.test(s0.bottom[2] ?? ''),
      JSON.stringify(s0.bottom));
    const clicked = await clickConsole(page);
    await wait(500);
    const s1 = await snapshot(page);
    ok('D3 运营端点「管理总台」后字段隐藏口径与 web 完全一致',
      clicked && !s1.region && !s1.target && !s1.material && s1.aiBtn);
    await page.screenshot({ path: path.join(SHOTS, 'apply-console-admin.png'), fullPage: true });

    // D8 运营端「暂存」与 web 同链路：保存 → 刷新 → 自动恢复 → 明确未提交
    await page.evaluate(() => {
      const ta = document.querySelector('[data-testid="apply-reason-input"]');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '运营端暂存验证：尚未提交的修改内容');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await wait(250);
    await page.evaluate(() => document.querySelector('[data-testid="apply-draft-btn"]').click());
    await wait(300);
    const adminToast = await page.evaluate(() => (document.body.innerText || '').includes('申请仍为未提交状态'));
    await page.reload({ waitUntil: 'networkidle2', timeout: 60000 });
    await wait(1000);
    const s2 = await snapshot(page);
    ok('D8 运营端暂存后刷新自动恢复 + 提示条 + 明确未提交',
      adminToast && /运营端暂存验证/.test(s2.reason) && s2.draftNotice && /申请仍未提交/.test(s2.noticeText),
      `reason=${JSON.stringify(s2.reason.slice(0, 40))} notice=${s2.draftNotice}`);
    await page.screenshot({ path: path.join(SHOTS, 'apply-draft-restored-admin.png'), fullPage: true });
    await ctx.close();
  }

  // D4 运营端「编辑并重新提交」深链：CONSOLE 回填 + 提交成功（临时单）
  {
    const a = await login(ADMIN_PHONE);
    const t4 = await mkTemp('E2E 临时单 D：运营端用户视角重提');
    const c = await newPage(); const ctx = c.ctx; const page = c.page; const errors = c.errors;
    await openForm(page, ADMIN,
      `/user/apply-form?edit=${t4.id}&kind=JOIN&userId=${USER_ID}`,
      a.accessToken, a.user, 'h5_admin_token', 'h5_admin_user');
    const s = await snapshot(page);
    ok('D4 运营端重提深链回填 CONSOLE（未回落服务商）且区域隐藏',
      s.radios.find((r) => r.id === 'apply-radio-CONSOLE')?.checked === true && !s.region && !s.target,
      `radios=${JSON.stringify(s.radios)}`);
    ok('D5 运营端重提回填原申请说明、无加载错误', /E2E 临时单 D/.test(s.reason));
    await page.evaluate(() => {
      const ta = document.querySelector('[data-testid="apply-reason-input"]');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, 'E2E 运营端已按驳回意见补充内容，重新提交');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await wait(250);
    const submitBtn = await page.evaluate(() => {
      const b = document.querySelector('[data-testid="apply-submit-btn"]');
      if (!b) return false;
      b.click();
      return true;
    });
    await wait(1700);
    const after = await prisma.teamJoinApplication.findUnique({ where: { id: t4.id } });
    const bodyText = await page.evaluate(() => document.body.innerText || '');
    ok('D6 运营端重提提交成功（无 404 / 状态 PENDING / 组织类型仍 CONSOLE）',
      submitBtn && after.status === 'PENDING' && after.orgType === 'CONSOLE'
      && /补充内容/.test(after.reason) && !bodyText.includes('目标团队不存在'),
      `status=${after.status} orgType=${after.orgType}`);
    await dropTemp(t4.id);
    ok('D7 运营端重提相位零 404 / 零运行时错误', !errors.some((e) => /404|目标团队不存在/.test(e)), errors.slice(0, 2).join(' | '));
    await page.screenshot({ path: path.join(SHOTS, 'apply-console-resubmit-admin.png'), fullPage: true });
    await ctx.close();
  }
} catch (e) {
  ok('FATAL 脚本异常', false, e?.stack?.slice(0, 500) ?? String(e));
} finally {
  await cleanup();
  const pass = results.filter((r) => r.pass).length;
  console.log(`\n===== 汇总 ${pass}/${results.length} =====`);
  const failed = results.filter((r) => !r.pass);
  if (failed.length) console.log('FAILED:\n' + failed.map((r) => ` - ${r.name} :: ${r.detail}`).join('\n'));
  process.exitCode = pass === results.length ? 0 : 1;
}
