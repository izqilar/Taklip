/**
 * 头像裁切链路 · 四视角运行时验收（2026-11-11）
 *
 * 背景（用户报障）：
 *   1) web 端「账户详情」编辑头像，进入「裁剪头像」弹窗后**偶尔**看不到已选图片；
 *   2) 运营端四个视角头像编辑，选图 + 裁剪 + 确认后头像**不更新**。
 *
 * 本脚本覆盖：
 *   A. 运营端「管理总台」（自身）头像：弹窗内图片真实可见 → 确认裁剪 → 立即落库 → Hero 刷新；
 *   B. 「用户视角」视察他人（代管通道）头像：同上，且落库到被视察对象；
 *   C. 「服务商视角」「代理商视角」同上；
 *   D. web 端「账户详情」头像：弹窗内图片真实可见 → 确认 → 立即生效。
 *
 * 前置：:3000（最新 dist）、admin :5174、web :5173 已启动。
 * 用法：node scripts/_avatar_crop_four_view_e2e.mjs
 *
 * 防泄漏：try/finally + SIGINT/SIGTERM；还原四个账号 avatar、删除本次已上传的 Asset 行与代管审计。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const localRequire = createRequire(import.meta.url);
process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const { PrismaClient } = localRequire('../apps/server/prisma/prisma-client/index.js');
const prisma = new PrismaClient();

const ADMIN_WEB = process.env.ADMIN_BASE || 'http://localhost:5174';
const WEB = process.env.WEB_BASE || 'http://localhost:5173';
const API = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const SHOT = path.join(__dirname, '../shots');
if (!fs.existsSync(SHOT)) fs.mkdirSync(SHOT, { recursive: true });

const SUPER = { type: 'phone', account: '13800000002', password: 'dev123456' };
const USER_LOGIN = { type: 'phone', account: '13900001001', password: 'Test123456' };
const T = {
  self: { id: null, phone: '13800000002', label: '管理总台' },
  user: { id: 'test_user_alice', phone: '13900001001', label: '用户视角' },
  provider: { id: 'test_provider_design', phone: '13900002001', label: '服务商视角' },
  agent: { id: 'test_agent_x', phone: '13900003001', label: '代理商视角' },
};

let pass = 0;
const fails = [];
const ok = (name, cond, extra) => {
  if (cond) {
    pass += 1;
    console.log(`  ✅ ${name}`);
  } else {
    fails.push(name);
    console.log(`  ❌ ${name}${extra !== undefined ? ' → ' + extra : ''}`);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, p, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* empty */
  }
  return { status: res.status, data };
}

/* 320×180 双色 PNG（非方形）：可验证 cover 缩放 / 居中 / canvas 裁切，截图能肉眼确认画面 */
function makePng(w = 320, h = 180) {
  const rowBytes = w * 3 + 1;
  const raw = Buffer.alloc(rowBytes * h);
  for (let y = 0; y < h; y += 1) {
    const row = y * rowBytes;
    raw[row] = 0;
    for (let x = 0; x < w; x += 1) {
      const o = row + 1 + x * 3;
      const left = x < w / 2;
      raw[o] = left ? 210 : 234;
      raw[o + 1] = left ? 72 : 179;
      raw[o + 2] = left ? 48 : 8;
      if (y < 14) {
        raw[o] = 42;
        raw[o + 1] = 33;
        raw[o + 2] = 24;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const crcTable = [];
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  };
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const TMP_PNG = path.join(SHOT, '_avatar_four_view_src.png');
fs.writeFileSync(TMP_PNG, makePng());

let browser = null;
let stopped = false;
let createdAssetIds = [];
const origAvatar = {}; // userId → 原 avatar
let adminUserId = null;
const startedAt = new Date();

async function cleanup() {
  if (browser) {
    try {
      await browser.close();
    } catch {
      /* ignore */
    }
    browser = null;
  }
  for (const [uid, val] of Object.entries(origAvatar)) {
    try {
      await prisma.user.update({ where: { id: uid }, data: { avatar: val || null } });
    } catch (e) {
      console.log(`  ⚠️ 头像还原失败 ${uid}: ${e.message}`);
    }
  }
  // 删除本次上传产生的 Asset（response 监听是异步的，可能漏记 → 再用「时间窗 + 账号」兜底扫描）
  const userIds = Object.keys(origAvatar);
  try {
    const sweep = await prisma.asset.findMany({
      where: { createdAt: { gte: startedAt }, userId: { in: userIds } },
      select: { id: true },
    });
    const ids = [...new Set([...createdAssetIds, ...sweep.map((a) => a.id)])];
    if (ids.length) {
      // WorkImageRef 是 Restrict 外键，必须先删引用行
      await prisma.workImageRef.deleteMany({ where: { assetId: { in: ids } } }).catch(() => {});
      await prisma.asset.deleteMany({ where: { id: { in: ids } } }).catch(() => {});
    }
  } catch (e) {
    console.log(`  ⚠️ Asset 清理异常：${e.message}`);
  }
  try {
    await prisma.auditLog.deleteMany({
      where: {
        action: 'ACCOUNT_PROFILE_EDIT',
        reason: '超级管理员代管更新头像',
        createdAt: { gte: startedAt },
      },
    });
  } catch {
    /* ignore */
  }
  try {
    fs.unlinkSync(TMP_PNG);
  } catch {
    /* ignore */
  }
  await prisma.$disconnect().catch(() => {});
}
function onStop() {
  if (stopped) return;
  stopped = true;
  cleanup().finally(() => process.exit(130));
}
process.on('SIGINT', onStop);
process.on('SIGTERM', onStop);

/** 切换运营端视角（objectScope 不落 localStorage，视察视角要靠检索条选对象） */
async function openView(page, view) {
  await page.goto(`${ADMIN_WEB}/account/profile`, { waitUntil: 'domcontentloaded' });
  await page.evaluate((v) => localStorage.setItem('layer.view', v), view);
  await page.goto(`${ADMIN_WEB}/account/profile`, { waitUntil: 'domcontentloaded' });
  if (view === 'console') {
    await page.waitForSelector('.profile-hero', { timeout: 25000 });
  } else {
    await page.waitForSelector('[data-testid="objscope-search"]', { timeout: 25000 });
  }
  await sleep(700);
}

async function pickObject(page, keyword) {
  const box = page.locator('[data-testid="objscope-search"] input, input[data-testid="objscope-search"]').first();
  await box.click();
  await box.fill(keyword);
  await page.waitForSelector('.ant-select-item-option', { timeout: 15000 });
  await page.locator('.ant-select-item-option').first().click();
  await page.waitForSelector('.profile-hero', { timeout: 20000 });
  await sleep(900);
}

/** 断言弹窗内图片真实可见（宽高 > 0 且非 visibility:hidden）—— 问题 1 的回归守卫 */
async function cropStageState(page) {
  return page
    .$eval('[data-testid="avatar-crop-image"]', (el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return { w: Math.round(r.width), h: Math.round(r.height), vis: cs.visibility, nat: el.naturalWidth };
    })
    .catch(() => null);
}

async function confirmEnabled(page) {
  await page
    .waitForFunction(
      () => {
        const b = document.querySelector('[data-testid="avatar-crop-confirm"]');
        return !!b && !b.hasAttribute('disabled');
      },
      { timeout: 10000 },
    )
    .catch(() => {});
}

async function main() {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const adminLogin = await api('POST', '/auth/login', { body: SUPER });
  if (!adminLogin.data?.accessToken) throw new Error('超管登录失败');
  const adminToken = adminLogin.data.accessToken;
  const me = await api('GET', '/auth/me', { token: adminToken });
  adminUserId = me.data?.id;
  T.self.id = adminUserId;

  /* 记录四个账号原头像 */
  for (const key of ['self', 'user', 'provider', 'agent']) {
    const u = await prisma.user.findUnique({ where: { id: T[key].id }, select: { id: true, avatar: true } });
    if (!u) throw new Error(`缺少测试账号 ${T[key].id}`);
    origAvatar[u.id] = u.avatar;
  }

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const adminUser = JSON.stringify(adminLogin.data.user ?? {});
  // 运营端会话键见 apps/admin/src/utility.ts：h5_admin_token / h5_admin_user
  await ctx.addInitScript(
    ([t, u]) => {
      localStorage.setItem('h5_admin_token', t);
      if (u) localStorage.setItem('h5_admin_user', u);
    },
    [adminToken, adminUser],
  );
  const page = await ctx.newPage();
  const jsErrors = [];
  page.on('pageerror', (e) => jsErrors.push(e.message));
  page.on('response', async (res) => {
    if (res.url().includes('/api/assets/upload') && res.ok()) {
      try {
        const j = await res.json();
        if (j?.id) createdAssetIds.push(j.id);
      } catch {
        /* ignore */
      }
    }
  });

  /** 单个视角的头像链路：返回是否成功 */
  async function cropInView(view, target, shotName) {
    console.log(`\n=== ${target.label} ===`);
    await openView(page, view);
    if (view !== 'console') {
      // 用手机号检索，命中该视角下唯一对象
      await pickObject(page, target.phone);
    }
    const before = await prisma.user.findUnique({ where: { id: target.id }, select: { avatar: true } });
    await page.locator('[data-testid="avatar-file-input"]').setInputFiles(TMP_PNG);
    await page.waitForSelector('text=裁剪头像', { timeout: 12000 });
    await page
      .waitForFunction(
        () => {
          const im = document.querySelector('[data-testid="avatar-crop-image"]');
          return !!im && im.naturalWidth > 0;
        },
        { timeout: 10000 },
      )
      .catch(() => {});
    const st = await cropStageState(page);
    ok(`${target.label}：弹窗内图片真实可见（宽高 > 0，非隐藏）`,
      !!st && st.w > 0 && st.h > 0 && st.vis === 'visible' && st.nat > 0, JSON.stringify(st));
    // antd Modal 有 zoom-in / fade 入场动画：立刻截图会拍到 opacity≈0 的过渡帧（页面正常、弹窗"看不见"）
    await sleep(400);
    await page.screenshot({ path: path.join(SHOT, `_avatar_crop_${shotName}.png`) });
    await confirmEnabled(page);
    await page.locator('[data-testid="avatar-crop-confirm"]').click();
    const toastOk = await page
      .waitForSelector('text=头像已更新', { timeout: 20000 })
      .then(() => true)
      .catch(() => false);
    ok(`${target.label}：确认裁剪后提示「头像已更新」（不再要求再点保存）`, toastOk);
    const after = await prisma.user.findUnique({ where: { id: target.id }, select: { avatar: true } });
    ok(`${target.label}：目标账号 DB 头像已变更`,
      !!after?.avatar && after.avatar !== before?.avatar, `before=${before?.avatar} after=${after?.avatar}`);
    const heroSrc = await page
      .$eval('[data-testid="hero-avatar"] img', (el) => el.getAttribute('src') || '')
      .catch(() => '');
    ok(`${target.label}：Hero 头像已刷新为新图`,
      !!heroSrc && heroSrc.includes(String(after?.avatar || '').split('/').pop()), heroSrc);
    return after?.avatar;
  }

  await cropInView('console', T.self, 'console');
  await cropInView('user', T.user, 'user');
  await cropInView('provider', T.provider, 'provider');
  await cropInView('agent', T.agent, 'agent');

  /* —— web 端 —— */
  console.log('\n=== web 端「账户详情」 ===');
  const ul = await api('POST', '/auth/login', { body: USER_LOGIN });
  if (!ul.data?.accessToken) throw new Error('web 测试账号登录失败');
  const webCtx = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  await webCtx.addInitScript(
    ([t, r, u]) => {
      localStorage.setItem('access_token', t);
      if (r) localStorage.setItem('refresh_token', r);
      if (u) localStorage.setItem('user_info', u);
    },
    [ul.data.accessToken, ul.data.refreshToken ?? '', JSON.stringify(ul.data.user ?? {})],
  );
  const wp = await webCtx.newPage();
  wp.on('pageerror', (e) => jsErrors.push('web:' + e.message));
  wp.on('response', async (res) => {
    if (res.url().includes('/api/assets/upload') && res.ok()) {
      try {
        const j = await res.json();
        if (j?.id) createdAssetIds.push(j.id);
      } catch {
        /* ignore */
      }
    }
  });
  await wp.goto(`${WEB}/user/account`, { waitUntil: 'domcontentloaded' });
  // 隐藏 file input 不可见，只能等 attached
  await wp.waitForSelector('[data-testid="avatar-file-input"]', { state: 'attached', timeout: 25000 });
  await sleep(800);
  const wBefore = origAvatar[T.user.id];
  await wp.locator('[data-testid="avatar-file-input"]').setInputFiles(TMP_PNG);
  await wp.waitForSelector('text=裁剪头像', { timeout: 12000 });
  await wp
    .waitForFunction(
      () => {
        const im = document.querySelector('[data-testid="avatar-crop-image"]');
        return !!im && im.naturalWidth > 0;
      },
      { timeout: 10000 },
    )
    .catch(() => {});
  const wst = await cropStageState(wp);
  ok('web 端：弹窗内图片真实可见（宽高 > 0，非隐藏）',
    !!wst && wst.w > 0 && wst.h > 0 && wst.vis === 'visible' && wst.nat > 0, JSON.stringify(wst));
  await wp.screenshot({ path: path.join(SHOT, '_avatar_crop_web.png') });
  await confirmEnabled(wp);
  await wp.locator('[data-testid="avatar-crop-confirm"]').click();
  const wToast = await wp
    .waitForSelector('text=头像已更新', { timeout: 20000 })
    .then(() => true)
    .catch(() => false);
  ok('web 端：确认裁剪后提示「头像已更新」', wToast);
  ok('web 端：弹窗已关闭', (await wp.locator('text=裁剪头像').count()) === 0);
  const me1 = await api('GET', '/auth/me', { token: ul.data.accessToken });
  ok('web 端：DB 头像已变更且为新上传 URL',
    !!me1.data?.avatar && me1.data.avatar !== wBefore, `before=${wBefore} after=${me1.data?.avatar}`);
  // 🔴 还原基准仍是脚本启动时的 `origAvatar`（首批快照），绝不能用本阶段「before」覆盖，
  //    否则清理会把运营端阶段上传的临时图当成原值留在库里。
  ok('全程无页面 JS 异常', jsErrors.length === 0, jsErrors.join(' | '));
}

try {
  await main();
} catch (e) {
  console.log('\n💥 运行异常：' + (e?.message || e));
  fails.push('运行异常');
} finally {
  await cleanup();
}

console.log(`\n总计 ${pass}/${pass + fails.length}`);
if (fails.length) console.log('未通过：\n - ' + fails.join('\n - '));
process.exit(fails.length ? 1 : 0);
