/**
 * 运营端「账户详情」× web 端一致性 + 头像裁切链路 · 运行时验收（2026-11-10）
 *
 * 前置：:3000 已启动、web :5173、admin :5174 vite dev 已启动。
 * 用法：node scripts/_account_profile_parity_e2e.mjs
 * 产出：shots/_account_parity_*.png
 *
 * 覆盖：
 *  A. 运营端「管理总台」视角账户详情：五个公共板块的标题、副标题、字段项与**先后顺序**
 *     在真实 DOM 中与 web 端「用户视角」真值一致（真值读 zh-CN i18n userCenter.account）；
 *  B. 归属与作用域取值口径：管理员 / 全平台 / 管理总台；
 *  C. 头像裁切（admin）：选择图片 → 弹窗内图片**真实可见** → 确认裁剪 → 立即上传并落库（Hero 刷新）；
 *  D. 头像裁切（web）：同上，确认裁剪 → 头像立即更新（末尾还原两端原头像）。
 *
 * E2E 防泄漏：try/finally + SIGINT/SIGTERM；finally 内删除本次上传的 Asset 行、还原 web 测试账号头像。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const localRequire = createRequire(import.meta.url);
process.env.DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const { PrismaClient } = localRequire('../apps/server/prisma/prisma-client/index.js');
const prisma = new PrismaClient();

const API = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const WEB = process.env.WEB_BASE || 'http://localhost:5173';
const ADMIN_WEB = process.env.ADMIN_BASE || 'http://localhost:5174';
const SHOT = path.join(__dirname, '../shots');
if (!fs.existsSync(SHOT)) fs.mkdirSync(SHOT, { recursive: true });

const ADMIN = { type: 'phone', account: '13800000002', password: 'dev123456' };
const USER = { type: 'phone', account: '13900001001', password: 'Test123456' };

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

/* 320×180 双色 PNG：非方形，可同时验证「铺满视窗的 cover 缩放」「居中定位」「canvas 裁切」，
 * 且截图里能肉眼看到图片内容（1×1 透明图只能验证宽高，无法确认真的画出了画面）。 */
const PNG_W = 320;
const PNG_H = 180;
function makePng(w = PNG_W, h = PNG_H) {
  const rowBytes = w * 3 + 1;
  const raw = Buffer.alloc(rowBytes * h);
  for (let y = 0; y < h; y += 1) {
    const row = y * rowBytes;
    raw[row] = 0;
    for (let x = 0; x < w; x += 1) {
      const o = row + 1 + x * 3;
      // 左半朱砂、右半浅金 + 顶部深色带：任何偏移/缩放错误都能一眼看出来
      const left = x < w / 2;
      raw[o] = left ? 210 : 234;
      raw[o + 1] = left ? 72 : 179;
      raw[o + 2] = left ? 48 : 8;
      if (y < 14) { raw[o] = 42; raw[o + 1] = 33; raw[o + 2] = 24; }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolor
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
  const zlib = localRequire('node:zlib');
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const TMP_PNG = path.join(SHOT, '_account_parity_avatar_src.png');
fs.writeFileSync(TMP_PNG, makePng());

/* web 真值：zh-CN i18n */
const acc = JSON.parse(
  fs.readFileSync(path.join(__dirname, '../apps/web/src/i18n/locales/zh-CN/common.json'), 'utf8'),
).userCenter.account;

const EXPECT = {
  // 2026-11-26 新布局（8 格 4 行）：用户等级 / 认证状态已集成到 Hero 账号板块；
  // 原「账户状态」板块的注册时间 / 最后登录 / 写操作权限并入基础数据，账户状态标签并入写操作权限格。
  [acc.basisData]: [acc.basisHint, [
    '管理员 ID', acc.nickname, acc.phone, acc.registeredAt, acc.email, acc.lastLogin, acc.bio, acc.writePerm,
  ]],
  [acc.identityGroup]: [
    acc.identityHint,
    // 2026-11-14：「身份证号 ↔ 出生日期」互换；10 个字段由共享标准模块统一渲染。
    ['身份证 · 人像面', '身份证 · 国徽面', acc.name, acc.gender, acc.nation,
      acc.idCard, acc.birthDate, acc.idAddress, '有效期至', '长期有效'],
  ],
  [acc.securityGroup]: [acc.securityHint, [acc.password, acc.wechat, acc.alipay, acc.qq]],
  [acc.scopeGroup]: [acc.scopeHint, [acc.systemRole, '所在省/市/区域', acc.scope, acc.loginLevel]],
};

let browser = null;
let stopped = false;
let createdAssetIds = [];
let origUserAvatar = null;
let origAdminAvatar = null;
/** 是否已捕获原头像：原值可能本来就是 null，不能用 `!== null` 判断是否需要还原 */
let userAvatarCaptured = false;
let adminAvatarCaptured = false;
let userToken = null;

async function cleanup() {
  if (browser) {
    try {
      await browser.close();
    } catch {
      /* ignore */
    }
    browser = null;
  }
  // 还原 web 测试账号头像（走 DB 精确还原为原值，避免 '' / null 差异）
  try {
    if (userAvatarCaptured) {
      await prisma.user.update({
        where: { phone: USER.account },
        data: { avatar: origUserAvatar || null },
      });
    }
  } catch (e) {
    console.log('  ⚠️ 头像还原失败：' + e.message);
  }
  // 还原 admin 自身头像（确认裁剪即落库，不再依赖「保存」）
  try {
    if (adminAvatarCaptured) {
      await prisma.user.update({
        where: { phone: ADMIN.account },
        data: { avatar: origAdminAvatar || null },
      });
    }
  } catch (e) {
    console.log('  ⚠️ 管理员头像还原失败：' + e.message);
  }
  // 删除本次上传产生的 Asset 行（避免污染配额与图库）
  // WorkImageRef 对 Asset 是 Restrict 外键：必须先删引用行，否则 asset.delete 会静默失败
  for (const id of createdAssetIds) {
    try {
      await prisma.workImageRef.deleteMany({ where: { assetId: id } });
      await prisma.asset.delete({ where: { id } });
    } catch {
      /* ignore */
    }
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

async function readPanels(page) {
  return page.$$eval('.profile-panel', (nodes) =>
    nodes.map((n) => ({
      title: n.querySelector('.panel-title')?.textContent?.trim() ?? '',
      hint: n.querySelector('.panel-hint')?.textContent?.trim() ?? '',
      labels: [...n.querySelectorAll('.pf-label')].map((l) => l.textContent.trim()),
      values: [...n.querySelectorAll('.pf-val')].map((v) => v.textContent.trim()),
    })),
  );
}

async function main() {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });

  /* ───────── A/B：运营端「管理总台」视角 ───────── */
  console.log('\n=== A. 运营端 管理总台 · 账户详情 板块与字段一致性 ===');
  const adminLogin = await api('POST', '/auth/login', { body: ADMIN });
  if (!adminLogin.data?.accessToken) throw new Error('admin login failed: ' + JSON.stringify(adminLogin.data));
  const adminToken = adminLogin.data.accessToken;

  const jsErrors = [];
  const admCtx = await browser.newContext({ viewport: { width: 1500, height: 1100 } });
  await admCtx.addInitScript(
    ([t, u]) => {
      localStorage.setItem('h5_admin_token', t);
      if (u) localStorage.setItem('h5_admin_user', u);
    },
    [adminToken, JSON.stringify(adminLogin.data.user ?? {})],
  );
  const page = await admCtx.newPage();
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

  await page.goto(`${ADMIN_WEB}/account/profile`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.profile-panel', { timeout: 20000 });
  await sleep(1200);

  let panels = await readPanels(page);
  const titles = panels.map((p) => p.title);
  // 2026-11-26：账户状态已合并进基础数据，面板序列为 4 个公共板块（+角色专属）
  ok('A1 面板序列 = 基础数据→身份认证资料→账号安全→归属与作用域（账户状态已合并，+角色专属）',
    titles.slice(0, 4).join('|') ===
      [acc.basisData, acc.identityGroup, acc.securityGroup, acc.scopeGroup].join('|'),
    titles.join(' / '));
  ok('A2 管理总台追加「职能与权限」专属板块', titles[4] === '职能与权限', titles[4]);

  for (const [title, [hint, labels]] of Object.entries(EXPECT)) {
    const p = panels.find((x) => x.title === title);
    ok(`A3 ${title} · 副标题 "${hint}"`, !!p && p.hint === hint, p?.hint);
    ok(`A4 ${title} · 字段顺序 ${labels.join('→')}`,
      !!p && p.labels.join('|') === labels.join('|'),
      p?.labels.join(' / '));
  }

  const scope = panels.find((x) => x.title === acc.scopeGroup);
  const scopeVals = panels.find((x) => x.title === acc.scopeGroup)?.values ?? [];
  ok('B1 归属与作用域取值 = 管理员 / 全平台 / 管理总台',
    scopeVals[0] === '管理员' && scopeVals[2] === '全平台' && scopeVals[3] === '管理总台',
    JSON.stringify(scopeVals.slice(0, 4)));
  ok('B2 系统角色/作用域无角色代码后缀', !/（(ADMIN|ALL|SELF|REGION)\)?）/.test(scopeVals.join(' ')), scopeVals.join(' | '));

  await page.screenshot({ path: path.join(SHOT, '_account_parity_admin_top.png'), fullPage: false });

  /* ───────── C：admin 头像裁切 ───────── */
  console.log('\n=== C. 运营端 头像裁切链路 ===');
  const adminMe0 = await api('GET', '/auth/me', { token: adminToken });
  origAdminAvatar = adminMe0.data?.avatar ?? null;
  adminAvatarCaptured = true;
  const fileInput = page.locator('[data-testid="avatar-file-input"]');
  ok('C0 存在隐藏 file input', (await fileInput.count()) === 1);
  await fileInput.setInputFiles(TMP_PNG);
  await page.waitForSelector('text=裁剪头像', { timeout: 8000 });
  ok('C1 选择图片后弹出「裁剪头像」弹窗', true);
  // 等图片 onLoad 完成（裁切依赖 naturalWidth/Height，未加载完 confirm 会提前 return）
  await page
    .waitForFunction(
      () => {
        const im = document.querySelector('.ant-modal img[src^="data:image"]');
        return !!im && im.naturalWidth > 0;
      },
      { timeout: 8000 },
    )
    .catch(() => {});
  const croppedImgOk = await page
    .$eval('.ant-modal img[src^="data:image"]', (el) => el.naturalWidth > 0)
    .catch(() => false);
  ok('C2 弹窗内已加载所选图片', croppedImgOk);
  // 回归守卫（问题 1）：图片不仅要 onLoad，还必须真实可见（宽高 > 0 且未被 visibility 隐藏），
  // 否则就是「弹窗里看不到已选图片」的那个偶发缺陷。
  const stageBox = await page
    .$eval('[data-testid="avatar-crop-image"]', (el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return { w: Math.round(r.width), h: Math.round(r.height), vis: cs.visibility, op: cs.opacity };
    })
    .catch(() => null);
  ok('C2b 弹窗内图片真实可见（宽高 > 0，非隐藏态）',
    !!stageBox && stageBox.w > 0 && stageBox.h > 0 && stageBox.vis === 'visible' && stageBox.op !== '0',
    JSON.stringify(stageBox));
  const stageReady = await page
    .$eval('[data-testid="avatar-crop-placeholder"]', (el) => el.getBoundingClientRect().width)
    .catch(() => 0);
  ok('C2c 加载完成后不再显示「加载中」占位', !stageReady, String(stageReady));
  await page.screenshot({ path: path.join(SHOT, '_account_parity_admin_cropper.png') });
  // 图片就绪前确认按钮为 disabled（防止在空白视窗上裁剪），等其可用再点
  await page
    .waitForFunction(
      () => {
        const b = document.querySelector('[data-testid="avatar-crop-confirm"]');
        return !!b && !b.hasAttribute('disabled');
      },
      { timeout: 8000 },
    )
    .catch(() => {});
  await page.locator('[data-testid="avatar-crop-confirm"]').click();
  await page.waitForSelector('text=头像已更新', { timeout: 15000 });
  ok('C3 确认裁剪 → 立即上传并落库（提示「头像已更新」）', true);
  // antd Modal 关闭后节点仍留在 DOM（display:none），且带关闭动画 → 先等隐藏再判定可见性
  await page.waitForSelector('.ant-modal-content', { state: 'hidden', timeout: 6000 }).catch(() => {});
  ok('C4 弹窗已关闭', (await page.locator('.ant-modal-content:visible').count()) === 0);
  ok('C5 上传接口被调用且返回 asset', createdAssetIds.length >= 1, `assets=${createdAssetIds.length}`);
  const adminMe1 = await api('GET', '/auth/me', { token: adminToken });
  ok('C6 DB 头像已变更且为新上传 URL（确认裁剪即生效，无需再点保存）',
    !!adminMe1.data?.avatar && adminMe1.data.avatar !== origAdminAvatar,
    `before=${origAdminAvatar} after=${adminMe1.data?.avatar}`);
  const heroSrc = await page
    .$eval('[data-testid="hero-avatar"] img', (el) => el.getAttribute('src') || '')
    .catch(() => '');
  ok('C7 Hero 头像已刷新为新图（不再保持原样）',
    !!heroSrc && heroSrc.includes(String(adminMe1.data?.avatar || '').split('/').pop()),
    heroSrc);

  /* ───────── D：web 头像裁切 ───────── */
  console.log('\n=== D. web 端 头像裁切链路 ===');
  const userLogin = await api('POST', '/auth/login', { body: USER });
  if (!userLogin.data?.accessToken) throw new Error('user login failed');
  userToken = userLogin.data.accessToken;
  const me0 = await api('GET', '/auth/me', { token: userToken });
  origUserAvatar = me0.data?.avatar ?? null;
  userAvatarCaptured = true;

  const webCtx = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  await webCtx.addInitScript(
    ([t, r, u]) => {
      // web 会话键见 apps/web/src/api/session.ts：access_token / refresh_token / user_info
      localStorage.setItem('access_token', t);
      if (r) localStorage.setItem('refresh_token', r);
      if (u) localStorage.setItem('user_info', u);
    },
    [userToken, userLogin.data.refreshToken ?? '', JSON.stringify(userLogin.data.user ?? {})],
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
  await wp.waitForSelector('[data-testid="avatar-upload"]', { timeout: 20000 });
  await sleep(1200);
  await wp.locator('[data-testid="avatar-file-input"]').setInputFiles(TMP_PNG);
  await wp.waitForSelector('text=裁剪头像', { timeout: 8000 });
  ok('D1 选择图片后弹出「裁剪头像」弹窗', true);
  // 同上：等图片 onLoad（web 端弹窗仅在 open 时渲染，确认前必须已拿到 naturalWidth）
  await wp
    .waitForFunction(
      () => {
        const im = [...document.querySelectorAll('img')].find((i) => i.currentSrc?.startsWith('data:image'));
        return !!im && im.naturalWidth > 0;
      },
      { timeout: 8000 },
    )
    .catch(() => {});
  await wp.screenshot({ path: path.join(SHOT, '_account_parity_web_cropper.png') });
  // 回归守卫（问题 1）：web 端同样必须「图片真实可见」后才可确认
  const webStageBox = await wp
    .$eval('[data-testid="avatar-crop-image"]', (el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return { w: Math.round(r.width), h: Math.round(r.height), vis: cs.visibility };
    })
    .catch(() => null);
  ok('D1b 弹窗内图片真实可见（宽高 > 0，非隐藏态）',
    !!webStageBox && webStageBox.w > 0 && webStageBox.h > 0 && webStageBox.vis === 'visible',
    JSON.stringify(webStageBox));
  await wp
    .waitForFunction(
      () => {
        const b = document.querySelector('[data-testid="avatar-crop-confirm"]');
        return !!b && !b.hasAttribute('disabled');
      },
      { timeout: 8000 },
    )
    .catch(() => {});
  await wp.locator('[data-testid="avatar-crop-confirm"]').click();
  await wp.waitForSelector('text=头像已更新', { timeout: 20000 });
  ok('D2 确认裁剪 → 头像立即更新（提示「头像已更新」）', true);
  ok('D3 弹窗已关闭', (await wp.locator('text=裁剪头像').count()) === 0);
  const me1 = await api('GET', '/auth/me', { token: userToken });
  ok('D4 DB 头像已变更且为新上传 URL', !!me1.data?.avatar && me1.data.avatar !== origUserAvatar, me1.data?.avatar);

  ok('E1 全程无页面 JS 异常', jsErrors.length === 0, jsErrors.join(' | '));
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
