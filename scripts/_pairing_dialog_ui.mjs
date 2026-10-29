/**
 * 「字段配对」弹窗重构验证（2026-10-25）。
 *
 * 覆盖：
 *  Part 0 夹具：API 建独立名单 + 直接写 columnDefs（姓名/称谓）+ 写 2 条记录。
 *          —— 目的：构造「占位符名称 == 名单列名称」的真实命中场景（默认环境列是男宾客/女宾客，永不命中）。
 *  Part A 变量视图：展示字段名称（非 key）、自动匹配命中并预填+徽章、手动改选后徽章消失且不被自动匹配回填、
 *         结构对齐（tabs / 琥珀条按需 / 底栏按钮）。
 *  Part B 画布视图：弹窗内直接渲染画布（旧左缩略图/右元素列表已移除）、点选文本对象 → 虚线框 + 浮层、
 *         浮层选字段 → 绑定标识、解绑、点空白取消选中、翻页。
 *
 * 前置：:3000 / :5174 在跑。
 * 用法：node scripts/_pairing_dialog_ui.mjs
 */
import { chromium } from 'playwright';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('../apps/server/prisma/prisma-client');

const API = 'http://localhost:3000/api';
const ADMIN = 'http://localhost:5174';
const SHOTS = path.resolve('shots');
if (!fs.existsSync(SHOTS)) fs.mkdirSync(SHOTS, { recursive: true });

const SP = { type: 'phone', account: '13800000001', password: 'dev123456' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = Date.now();

/** 夹具列定义：与默认模板（婚礼列）不同，刻意用「姓名 / 称谓」制造名称命中 */
const FIXTURE_FIELDS = [
  { key: 'guest_name', label: '姓名', type: 'text', kind: 'text', required: true },
  { key: 'guest_title', label: '称谓', type: 'text', kind: 'text', required: false },
];

let pass = 0;
let fail = 0;
const ok = (cond, name, detail = '') => {
  if (cond) {
    pass += 1;
    console.log(`  ✅ ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    fail += 1;
    console.log(`  ❌ ${name}${detail ? ` — ${detail}` : ''}`);
  }
};

async function api(method, p, { body, token } = {}) {
  const res = await fetch(`${API}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

const prisma = new PrismaClient();
let fixtureListId = null;
const browser = await chromium.launch({ headless: true });
const jsErrors = [];

try {
  /* ══════ Part 0：夹具 ══════ */
  const login = await api('POST', '/auth/login', { body: SP });
  ok(login.status === 201 || login.status === 200, 'P0 SP 登录取 token', `status=${login.status}`);
  const token = login.data?.accessToken;

  const lr = await api('POST', '/guest-lists?ownerType=ORG', { token, body: { name: `E2E配对夹具-${stamp}` } });
  fixtureListId = lr.data?.id ?? null;
  ok(!!fixtureListId, 'P1 建夹具名单', `${lr.status} ${fixtureListId}`);
  await prisma.guestList.update({ where: { id: fixtureListId }, data: { columnDefs: FIXTURE_FIELDS } });
  // ★ ownerType 必须带：不带则 resolveScope 回落 SELF 域 → ORG 名单 404（四参铁律）
  const rec = await api('POST', `/guest-lists/${fixtureListId}/records/batch?ownerType=ORG`, {
    token,
    body: {
      records: [
        { guest_name: `配对宾客甲-${stamp}`, guest_title: '先生' },
        { guest_name: `配对宾客乙-${stamp}`, guest_title: '女士' },
      ],
    },
  });
  ok(rec.status === 201 || rec.status === 200, 'P2 夹具名单写入 2 条记录', `${rec.status}`);

  /* ══════ 打开向导 → ③ ══════ */
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 1020 } });
  await ctx.addInitScript(
    ([t, u]) => {
      localStorage.setItem('h5_admin_token', t);
      localStorage.setItem('h5_admin_user', u);
    },
    [token, JSON.stringify(login.data?.user ?? {})],
  );
  const page = await ctx.newPage();
  page.on('pageerror', (e) => jsErrors.push(String(e)));

  await page.goto(`${ADMIN}/sp/invitations/generate`, { waitUntil: 'domcontentloaded' });
  await sleep(4000);

  await page.getByRole('button', { name: '① 请柬模板选择' }).click();
  await sleep(2500);
  await page.locator('button', { hasText: /已发布|草稿/ }).first().click();
  await sleep(800);
  await page.getByRole('button', { name: '确认', exact: true }).click();
  await sleep(2000);

  await page.getByRole('button', { name: '② 宾客名单选择' }).click();
  await sleep(3000);
  const modal = page.getByTestId('person-picker-modal');
  const listSelect = modal.getByTestId('picker-list-select');
  const optVals = await listSelect.locator('option').evaluateAll((os) =>
    os.map((o) => ({ v: o.value, t: o.textContent || '' })),
  );
  const fixtureOpt = optVals.find((o) => o.t.includes(`E2E配对夹具-${stamp}`));
  ok(!!fixtureOpt, 'P3 夹具名单出现在②下拉', fixtureOpt?.t);
  await listSelect.selectOption(fixtureOpt.v);
  await sleep(2500);
  // 等表格真的加载出夹具记录（否则「全选」选中 0 行 → 确认按钮 disabled）
  const tableRows = modal.getByTestId('picker-table').locator('tbody tr');
  await tableRows
    .first()
    .waitFor({ state: 'visible', timeout: 15000 })
    .catch(() => {});
  const rowN = await tableRows.count();
  ok(rowN > 0, 'P3b 夹具名单记录加载到表格', `rows=${rowN} · ${(await tableRows.first().innerText().catch(() => '')).slice(0, 40)}`);
  await modal.getByRole('button', { name: '全选' }).click();
  await sleep(800);
  const confirmBtn = modal.getByRole('button', { name: '确认选择' });
  ok(await confirmBtn.isEnabled(), 'P3c 勾选后「确认选择」可点', `enabled=${await confirmBtn.isEnabled()}`);
  await confirmBtn.click();
  await sleep(4000);

  const pairBtn = page.getByRole('button', { name: /③ 字段配对/ });
  ok(await pairBtn.isEnabled(), 'P4 ③ 字段配对可用');
  await pairBtn.click();
  await sleep(4500);
  const dlg = page.getByTestId('pairing-dialog');
  ok((await dlg.count()) === 1, 'A1 字段配对弹窗打开');

  /* ══════ Part A：变量视图 ══════ */
  const varRows = dlg.getByTestId('var-row');
  const rowCount = await varRows.count();
  ok(rowCount > 0, 'A2 渲染出变量行', `rows=${rowCount}`);

  const rowsInfo = await varRows.evaluateAll((rows) =>
    rows.map((r) => ({
      key: r.getAttribute('data-var-key'),
      label: (r.querySelector('span')?.textContent || '').trim(),
      mapped: r.getAttribute('data-mapped'),
      auto: r.getAttribute('data-auto'),
      bg: getComputedStyle(r).backgroundColor,
      value: r.querySelector('select')?.value ?? '',
      full: (r.textContent || '').trim(),
    })),
  );
  ok(
    rowsInfo.every((r) => !/^[a-z0-9_]+$/.test(r.label)),
    'A3 行标签为「字段名称」而非字段 key',
    rowsInfo.map((r) => `${r.key}=${r.label}`).join(' | '),
  );
  ok(
    rowsInfo.every((r) => !/\((?:[a-z0-9_]+)\)/.test(r.full) && !/·\s*\d+\s*元素/.test(r.full)),
    'A4 已移除「(字段key)」与「· N 元素」后缀',
  );
  ok(
    rowsInfo.every((r) => /映射到名单列/.test(r.full)),
    'A5 每行为「名称 + 映射到名单列 + 下拉」内联排列',
  );

  // A6/A7：自动匹配命中（guest_name/姓名 ↔ 名单列「姓名」）
  const autoRows = rowsInfo.filter((r) => r.auto === '1');
  ok(autoRows.length > 0, 'A6 自动匹配命中并标示「自动匹配」', autoRows.map((r) => r.key).join(','));
  ok(
    autoRows.every((r) => r.mapped === '1' && r.value),
    'A7 命中项默认选中（值非空 + 绿底）',
    autoRows.map((r) => `${r.key}→${r.value}`).join(','),
  );
  ok(
    autoRows.every((r) => r.bg === 'rgb(236, 253, 245)'),
    'A8 命中行绿底（#ecfdf5）',
    autoRows.map((r) => r.bg).join(','),
  );
  const unmatched = rowsInfo.filter((r) => r.mapped === '0');
  if (unmatched.length) {
    ok(
      unmatched.every((r) => r.bg === 'rgb(255, 251, 235)'),
      'A9 未命中行琥珀底高亮',
      unmatched.map((r) => `${r.key}=${r.bg}`).join(','),
    );
  } else {
    ok(true, 'A9 无未命中的非空行（本轮模板变量全部命中）');
  }

  // 琥珀条：仅「部分映射」时出现（0 < mapped < varCount）
  const mappedCount = rowsInfo.filter((r) => r.mapped === '1').length;
  const expectAmber = mappedCount > 0 && mappedCount < rowCount;
  ok(
    (await dlg.getByTestId('amber-bar').count()) === (expectAmber ? 1 : 0),
    'A10 琥珀提示条按「部分映射」条件出现',
    `mapped=${mappedCount}/${rowCount} amber=${expectAmber}`,
  );
  // 共享包用内联样式（不依赖宿主 Tailwind 生成任意值类名），故校验计算色
  const tabBg = await dlg
    .getByTestId('mode-variable')
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  ok(tabBg === 'rgb(200, 30, 66)', 'A11 变量视图标签红底选中态', tabBg);
  ok((await dlg.getByTestId('mode-canvas').innerText()).includes('画布视图'), 'A12 「画布点选」更名为「画布视图」');
  await page.screenshot({ path: path.join(SHOTS, '_pair_variable_view.png') });

  // A13/A14：手动改选 → 徽章消失；改回原值仍视为手选
  if (autoRows.length) {
    const row = dlg.locator(`[data-testid="var-row"][data-var-key="${autoRows[0].key}"]`);
    const sel = row.locator('select');
    const cur = await sel.inputValue();
    const opts = await sel.locator('option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
    const other = opts.find((v) => v !== cur);
    if (other) {
      await sel.selectOption(other);
      await sleep(400);
      ok((await dlg.getByTestId('var-badge-auto').count()) === autoRows.length - 1, 'A13 手动改选后「自动匹配」徽章消失');
      await sel.selectOption(cur);
      await sleep(300);
      ok((await dlg.getByTestId('var-badge-auto').count()) === autoRows.length - 1, 'A14 改回原值仍不复原自动徽章（手动优先）');
    } else {
      ok(true, 'A13 跳过（候选字段唯一）');
    }
  }

  /* ══════ Part B：画布视图 ══════ */
  await dlg.getByTestId('mode-canvas').click();
  await sleep(2500);
  const stage = dlg.getByTestId('canvas-stage');
  ok((await stage.count()) === 1, 'B1 弹窗内直接渲染画布（canvas-stage）');
  ok((await dlg.getByText('无可选元素').count()) === 0, 'B2 旧右侧元素列表文案已移除');
  const indicator = dlg.getByTestId('canvas-page-indicator');
  const hasPager = (await indicator.count()) === 1;
  ok((await stage.boundingBox()).width > 0, 'B3 画布已布局', hasPager ? await indicator.innerText() : '单页');

  /* ══════ Part C：画布区域光标（2026-10-25 修正：crosshair → pointer） ══════ */
  const cur = await page.evaluate(() => {
    const st = document.querySelector('[data-testid="canvas-stage"]');
    const dlgEl = document.querySelector('[data-testid="pairing-dialog"]');
    const cs = (n) => getComputedStyle(n).cursor;
    const inside = st ? Array.from(st.querySelectorAll('*')).map(cs) : [];
    const outside = dlgEl ? Array.from(dlgEl.querySelectorAll('*')).filter((n) => !st || !st.contains(n)).map(cs) : [];
    return {
      stage: st ? cs(st) : null,
      els: st ? Array.from(st.querySelectorAll('[data-element-id]')).map(cs) : [],
      insideCrosshair: inside.filter((c) => String(c).includes('crosshair')).length,
      outsideCrosshair: outside.filter((c) => String(c).includes('crosshair')).length,
      outsideAll: Array.from(new Set(outside)).slice(0, 10),
    };
  });
  ok(cur.stage === 'pointer', 'C1 画布空白区光标为手型 pointer（原 crosshair）', String(cur.stage));
  ok(cur.insideCrosshair === 0, 'C2 画布内无 crosshair 残留', `n=${cur.insideCrosshair}`);
  ok(
    cur.els.length > 0 && cur.els.every((c) => c === 'pointer'),
    'C3 画布内可点选对象均为 pointer（含 Renderer 内联 default 的 button）',
    cur.els.join(','),
  );
  ok(cur.outsideCrosshair === 0, 'C4 画布以外区域未受影响（无外溢）', cur.outsideAll.join(','));

  // 点选画布内的文本对象（按 DOM 命中，实际选中项以 data-el-id 为准）
  const hit = await page.evaluate(() => {
    const st = document.querySelector('[data-testid="canvas-stage"]');
    if (!st) return null;
    const sr = st.getBoundingClientRect();
    const cand = Array.from(st.querySelectorAll('[data-element-id]'))
      .map((n) => ({ id: n.getAttribute('data-element-id'), r: n.getBoundingClientRect() }))
      .filter((x) => x.r.width > 60 && x.r.height >= 10 && x.r.height <= 40 && x.r.top >= sr.top && x.r.bottom <= sr.bottom);
    if (!cand.length) return null;
    return { x: cand[0].r.left + cand[0].r.width / 2, y: cand[0].r.top + cand[0].r.height / 2 };
  });
  ok(!!hit, 'B4 定位到画布内可点选文本对象');
  let selId = null;
  if (hit) {
    await page.mouse.click(hit.x, hit.y);
    await sleep(900);
    const frame = dlg.getByTestId('canvas-selection-frame');
    ok((await frame.count()) === 1, 'B5 选中后显示虚线描边框');
    selId = await frame.getAttribute('data-el-id');
    ok(!!selId, 'B6 选中对象已确定', `id=${selId}`);
    ok((await dlg.getByTestId('pick-popover').count()) === 1, 'B7 描边框下方浮出字段浮层');
    const popText = await dlg.getByTestId('pick-popover').innerText();
    ok(/元素/.test(popText) && /字段/.test(popText), 'B8 浮层保留原提示文案「元素：X（字段）」', popText.split('\n')[0]);
    await page.screenshot({ path: path.join(SHOTS, '_pair_canvas_selected.png') });

    const pickSel = dlg.getByTestId('pick-field-select');
    const fieldVals = await pickSel.locator('option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
    ok(fieldVals.length > 0, 'B9 浮层含可绑定名单字段列表', `n=${fieldVals.length}`);
    if (fieldVals.length) {
      await pickSel.selectOption(fieldVals[0]);
      await sleep(800);
      ok(
        (await dlg.locator(`[data-testid="canvas-bound-${selId}"]`).count()) === 1,
        'B10 选字段后该对象显示绑定标识 ✓',
      );
      await dlg.getByTestId('pick-unbind').click();
      await sleep(500);
      ok(
        (await dlg.locator(`[data-testid="canvas-bound-${selId}"]`).count()) === 0,
        'B11 解绑后绑定标识消失',
      );
      // 再绑一次并保留，验证「已绑定」在翻页/重开时可见（截图用）
      await pickSel.selectOption(fieldVals[0]);
      await sleep(600);
    }

    const box = await stage.boundingBox();
    await page.mouse.click(box.x + 3, box.y + box.height - 3);
    await sleep(700);
    ok((await dlg.getByTestId('canvas-selection-frame').count()) === 0, 'B12 点击空白处取消选中');
  }

  if (hasPager) {
    const before = await indicator.innerText();
    const nextBtn = dlg.getByTestId('canvas-page-next');
    if (await nextBtn.isEnabled()) {
      await nextBtn.click();
      await sleep(1500);
      ok(before !== (await indicator.innerText()), 'B13 「下一页」切换页面', `${before} → ${await indicator.innerText()}`);
      await dlg.getByTestId('canvas-page-prev').click();
      await sleep(1200);
      ok((await indicator.innerText()) === before, 'B14 「上一页」回到原页');
    } else {
      ok(true, 'B13 跳过翻页（当前已是末页）');
    }
  }
  await page.screenshot({ path: path.join(SHOTS, '_pair_canvas_view.png') });

  ok((await dlg.getByTestId('pairing-save').count()) === 1, 'B15 底栏「保存配对」存在');
  ok((await dlg.getByRole('button', { name: '取消' }).count()) >= 1, 'B16 底栏「取消」存在');

  // B17–B19：保存后重开 → 既有绑定从 previewSchema 回填并显示标识（seedElementBindings）
  if (selId) {
    await dlg.getByTestId('pairing-save').click();
    await sleep(5000);
    ok((await page.getByTestId('pairing-dialog').count()) === 0, 'B17 保存配对后弹窗关闭');
    await page.getByRole('button', { name: /③ 字段配对/ }).click();
    await sleep(4500);
    const dlg2 = page.getByTestId('pairing-dialog');
    await dlg2.getByTestId('mode-canvas').click();
    await sleep(2500);
    ok(
      (await dlg2.locator(`[data-testid="canvas-bound-${selId}"]`).count()) === 1,
      'B18 重开后既有绑定回填并显示标识（seedElementBindings）',
      `id=${selId}`,
    );
    await page.screenshot({ path: path.join(SHOTS, '_pair_canvas_reopen.png') });

    // C5：切回「变量视图」→ 画布卸载，且弹窗内不存在任何 crosshair（其他模式不受影响）
    await dlg2.getByTestId('mode-variable').click();
    await sleep(1200);
    const varCur = await page.evaluate(() => {
      const dlgEl = document.querySelector('[data-testid="pairing-dialog"]');
      const list = dlgEl ? Array.from(dlgEl.querySelectorAll('*')).map((n) => getComputedStyle(n).cursor) : [];
      return {
        hasStage: !!document.querySelector('[data-testid="canvas-stage"]'),
        crosshair: list.filter((c) => String(c).includes('crosshair')).length,
      };
    });
    ok(!varCur.hasStage, 'C5 变量视图下不渲染画布');
    ok(varCur.crosshair === 0, 'C6 变量视图弹窗内无 crosshair');

    await dlg2.getByRole('button', { name: '取消' }).last().click();
    await sleep(800);
    ok((await page.getByTestId('pairing-dialog').count()) === 0, 'B19 取消关闭弹窗');
  }

  ok(jsErrors.length === 0, 'Z 全程无 JS 未捕获异常', jsErrors.slice(0, 3).join(' | '));
} finally {
  await browser.close();
  // 夹具清理：删掉引用该名单的草稿项目 + 软删名单（成功/失败两条路径都走）
  try {
    if (fixtureListId) {
      const leftovers = await prisma.batchRenderProject.findMany({
        where: { listId: fixtureListId },
        select: { id: true },
      });
      for (const p of leftovers) {
        await prisma.renderJob.deleteMany({ where: { projectId: p.id } });
        await prisma.batchRenderProject.delete({ where: { id: p.id } }).catch(() => {});
      }
      await prisma.guestRecord.deleteMany({ where: { listId: fixtureListId } });
      await prisma.guestList.update({ where: { id: fixtureListId }, data: { deletedAt: new Date() } }).catch(() => {});
      console.log(`  · 夹具清理：项目 ${leftovers.length} 个、名单 ${fixtureListId} 已处理`);
    }
  } catch (e) {
    console.log('  ! 夹具清理异常：', String(e).slice(0, 200));
  }
  await prisma.$disconnect().catch(() => {});
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
