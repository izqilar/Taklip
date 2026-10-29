/**
 * 运营端服务商视角「宾客名单选择」弹窗修复验证（2026-10-24）
 *
 * 背景：SP 页 ② 弹窗此前不传 ownerType → 服务端回落 SELF 域 → SP 名下无 SELF 名单 →
 * 下拉为空且禁用、人员表空、确认选择不可点（控件全部失效）。
 * 修复：弹窗内新增「归属」单选（自营名单 ORG / 代客名单 CLIENT），名单下拉按归属映射；
 *       UserInvitationCenter 透传 ownerType/clientId + onScopeChange 回写页面选择器。
 *
 * Part A（真实 SP 登录 13800000001，/sp/invitations/generate）：
 *   A1 页面可达；A2 ① 选模板；A3 ② 弹窗打开 + 归属单选（默认自营）；
 *   A4 自营 → 4 个 ORG 名单（含 14 人名单）；A5 切代客 → 自建 2 + 共享 1 两组 + 页面选择器同步 + 勾选重置；
 *   A6 切回自营 → 4 个；A7 选 14 人名单 → 表格 14 行 + 五列（姓名/称谓/性别/工作单位/桌号）；
 *   A8 全选/反选/搜索（含 API 取真实姓名做正向过滤）；A9 确认选择 → 向导「已选 N 人」+ ③ 可用；
 *   A9b ③ 字段配对弹窗打开（ORG 作用域，修复「资源不存在」404）；
 *   A10–A16 代客「共享名单」：下拉含共享组（share:<shareId>）→ 成员内联渲染（姓名/桌号列）
 *     → 只读提示 → 确认物化为名下代客名单 + 建项目 + 落勾选 → API 验证列定义/table_no round-trip → 清理；
 *   A15a 物化后重开② → 同一名单仅出现在「共享名单」组（sourceCircleId 溯源剔除，修复跨组重复）；
 *   A15b ③ 字段配对弹窗打开（CLIENT 作用域，共享名单物化项目）；
 * Part B（ADMIN + subject 用户视角回归）：② 弹窗**无**归属单选、SELF 名单正常加载（行为不回归）；
 *   B3 API 级四参铁律：仅 subject 缺 ownerType → 404，subject+ownerType=CLIENT → 200。
 *
 * 用法：node scripts/_sp_person_picker_e2e.mjs（admin :5174 / api :3000 需已启动）
 */
import { chromium } from 'playwright';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHOTS = path.join(ROOT, 'shots');
const API = 'http://localhost:3000/api';
const ADMIN_WEB = 'http://localhost:5174'; // CORS 只放行 localhost，禁 127.0.0.1

const SP = { type: 'phone', account: '13800000001', password: 'dev123456' };
const ADMIN = { type: 'phone', account: '13800000002', password: 'dev123456' };
const OWNER = { type: 'phone', account: '13900001001', password: 'Test123456' };

let pass = 0;
let fail = 0;
const jsErrors = [];
const ok = (cond, label, extra = '') => {
  if (cond) {
    pass++;
    console.log(`  ✅ ${label}${extra ? ' — ' + extra : ''}`);
  } else {
    fail++;
    console.log(`  ❌ ${label}${extra ? ' — ' + extra : ''}`);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

const browser = await chromium.launch({ headless: true });

try {
  /* ═══════════ Part A：真实 SP 登录（自有视角） ═══════════ */
  console.log('\n=== Part A：运营端服务商视角（SP 13800000001 登录）===');
  const spLogin = await api('POST', '/auth/login', { body: SP });
  ok(!!spLogin.data?.accessToken, 'A0 SP 登录取 token', String(spLogin.status));
  const spToken = spLogin.data.accessToken;

  const spCtx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const spPage = await spCtx.newPage();
  spPage.on('pageerror', (e) => jsErrors.push('sp:' + e.message));
  await spCtx.addInitScript(
    ([t, u]) => {
      localStorage.setItem('h5_admin_token', t);
      if (u) localStorage.setItem('h5_admin_user', u);
    },
    [spToken, JSON.stringify(spLogin.data.user ?? {})],
  );

  await spPage.goto(`${ADMIN_WEB}/sp/invitations/generate`, { waitUntil: 'domcontentloaded' });
  await sleep(4000);
  ok(/\/sp\/invitations\/generate/.test(spPage.url()), 'A1 批量生成页可达（未跳登录）', spPage.url());
  ok((await spPage.getByText('请柬批量生成').count()) >= 1, 'A1 页面标题「请柬批量生成」');

  /* ── ① 请柬模板选择 ── */
  await spPage.getByRole('button', { name: '① 请柬模板选择' }).click();
  await sleep(2500);
  const tplItem = spPage.locator('button', { hasText: /已发布|草稿/ }).first();
  ok((await tplItem.count()) >= 1, 'A2 模板选择弹窗列出作品', `x${await tplItem.count()}`);
  if ((await tplItem.count()) >= 1) {
    const tplName = (await tplItem.innerText()).split('\n')[0];
    await tplItem.click();
    await sleep(800);
    await spPage.getByRole('button', { name: '确认', exact: true }).click();
    await sleep(2000);
    ok(/模板：/.test(await spPage.innerText('body')), 'A2 ① 已选模板', tplName);
  }

  /* ── ② 宾客名单选择 ── */
  await spPage.getByRole('button', { name: '② 宾客名单选择' }).click();
  await sleep(2500);
  const modal = spPage.getByTestId('person-picker-modal');
  ok((await modal.count()) === 1, 'A3 「宾客名单选择」弹窗打开');
  ok((await modal.getByTestId('picker-scope-switch').count()) === 1, 'A3 「归属」单选行存在（SP 视角）');
  const orgRadio = modal.getByTestId('picker-scope-org').locator('input');
  const clientRadio = modal.getByTestId('picker-scope-client').locator('input');
  ok(await orgRadio.isChecked(), 'A3 默认选中「自营名单」');
  ok(!(await clientRadio.isChecked()), 'A3 「代客名单」未选中');
  await spPage.screenshot({ path: path.join(SHOTS, '_sp_picker_org.png') });

  /* ── 自营名单组（ORG）── */
  const listSelect = modal.getByTestId('picker-list-select');
  ok(await listSelect.isEnabled(), 'A4 名单下拉可交互（非禁用）');
  const orgOptions = await listSelect.locator('option').allInnerTexts();
  ok(orgOptions.length === 4, 'A4 自营名单组 = 4 个 ORG 名单', JSON.stringify(orgOptions));
  ok(
    orgOptions.some((t) => t.includes('تۇمارىس توي') && t.includes('14')),
    'A4 含 14 人名单（名称（人数）格式）',
    orgOptions.find((t) => t.includes('تۇمارىس')) ?? '',
  );

  /* ── 切到代客名单组（CLIENT）：自建 2 + 共享 1（2026-10-24 共享名单合并）── */
  await modal.getByTestId('picker-scope-client').click();
  await sleep(3000);
  const optgroupLabels = await listSelect.locator('optgroup').evaluateAll((els) => els.map((e) => e.getAttribute('label')));
  ok(
    optgroupLabels.includes('自建代客名单') && optgroupLabels.includes('共享名单'),
    'A5 代客下拉分两组（自建代客名单 / 共享名单）',
    JSON.stringify(optgroupLabels),
  );
  const ownOpts = await listSelect.locator('optgroup[label="自建代客名单"] option').allInnerTexts();
  ok(ownOpts.length === 2, 'A5 自建代客名单 = 2 个 CLIENT 名单', JSON.stringify(ownOpts));
  const sharedOpts = await listSelect.locator('optgroup[label="共享名单"] option').allInnerTexts();
  ok(sharedOpts.length >= 1, 'A5 共享名单组 ≥ 1 个（用户共享给 SP 的社交圈）', JSON.stringify(sharedOpts));
  ok(await clientRadio.isChecked(), 'A5 「代客名单」单选已选中');
  ok(
    (await spPage.getByText('代客（CLIENT）').count()) >= 1,
    'A5 页面级归属选择器同步为「代客（CLIENT）」（onScopeChange 上浮）',
  );
  ok(/已选 0 人/.test(await modal.innerText()), 'A5 切换归属后勾选重置为 0');

  /* ── 切回自营：先选空名单验证「按名单字段设计渲染列 + 空态」── */
  const table = modal.getByTestId('picker-table');
  await modal.getByTestId('picker-scope-org').click();
  await sleep(2500);
  const orgOptions2 = await listSelect.locator('option').allInnerTexts();
  ok(orgOptions2.length === 4, 'A6 切回自营 → 4 个名单恢复');
  const emptyOpt = listSelect.locator('option', { hasText: 'Fix自营名单-1792769201059（0）' }).first();
  const emptyValue = await emptyOpt.getAttribute('value');
  await listSelect.selectOption(emptyValue);
  await sleep(2500);
  const emptyHead = await table.locator('thead').innerText();
  ok(
    ['新郎姓名', '新娘姓名'].every((h) => emptyHead.includes(h)),
    'A7a 空名单 → 表头按该名单字段设计渲染（新郎姓名/新娘姓名，动态列）',
    emptyHead.replace(/\n/g, ' '),
  );
  ok(
    /暂无人员，请先导入或在线添加/.test(await table.innerText()),
    'A7a 空名单 → 空态「暂无人员，请先导入或在线添加」（对齐截图）',
  );
  await spPage.screenshot({ path: path.join(SHOTS, '_sp_picker_empty_list.png') });

  /* ── 再选 14 人婚礼名单：动态列按名单字段定义渲染 ── */
  const targetOpt = listSelect.locator('option', { hasText: 'تۇمارىس توي' }).first();
  // 选项值带 'list:' 前缀（2026-10-24 共享名单合并后 list:/share: 双前缀）：
  // selectOption 用带前缀原值，调 API 用剥前缀后的名单 id
  const targetOptValue = (await targetOpt.getAttribute('value')) ?? '';
  const targetValue = targetOptValue.replace(/^list:/, '');
  // 先取 API 列定义与首条姓名（作为表头动态渲染与搜索正向过滤的基准）
  const recResp = await api('GET', `/guest-lists/${targetValue}/records?page=1&size=200&ownerType=ORG`, { token: spToken });
  const recDefs = recResp.data?.columnDefs ?? [];
  const firstRecord = recResp.data?.records?.[0];
  const realName = String(firstRecord?.data?.guest_name ?? firstRecord?.data?.husband_name ?? firstRecord?.data?.wife_name ?? '').trim();
  ok(!!realName, 'A8 API 取得名单首条姓名（兼容标准/婚礼字段）', realName);
  await listSelect.selectOption(targetOptValue);
  await sleep(3000);

  const rowCount = await table.locator('tbody tr').count();
  ok(rowCount === 14, 'A7 14 人名单渲染 14 行', `rows=${rowCount}`);
  const headText = await table.locator('thead').innerText();
  const defLabels = recDefs.map((d) => d.label);
  ok(
    defLabels.length > 0 && defLabels.every((l) => headText.includes(l)),
    'A7 表头按名单字段定义动态渲染（columnDefs）',
    `defs=${JSON.stringify(defLabels)} head=${headText.replace(/\n/g, ' ')}`,
  );

  /* ── 全选 / 反选 ── */
  await modal.getByRole('button', { name: '全选' }).click();
  await sleep(800);
  ok(/已选 14 人/.test(await modal.innerText()), 'A8 全选 → 已选 14 人');
  await modal.getByRole('button', { name: '反选' }).click();
  await sleep(800);
  ok(/已选 0 人/.test(await modal.innerText()), 'A8 反选 → 已选 0 人');
  await modal.getByRole('button', { name: '全选' }).click();
  await sleep(800);

  /* ── 搜索（API 取真实姓名做正向过滤 + 无结果空态）── */
  if (realName) {
    await modal.getByPlaceholder('搜索姓名/单位/桌号').fill(realName);
    await sleep(900);
    const filteredRows = table.locator('tbody tr');
    const filteredCount = await filteredRows.count();
    const allMatch = (await filteredRows.allInnerTexts()).every((t) => t.includes(realName));
    ok(filteredCount >= 1 && filteredCount <= 14 && allMatch, 'A8 搜索姓名正向过滤（可见行均含关键词）', `rows=${filteredCount}`);
    await modal.getByPlaceholder('搜索姓名/单位/桌号').fill('zzz不存在的关键词zzz');
    await sleep(900);
    ok(
      (await table.locator('tbody tr').count()) === 1 && /暂无人员/.test(await table.innerText()),
      'A8 搜索无结果 → 空态「暂无人员」',
    );
    await modal.getByPlaceholder('搜索姓名/单位/桌号').fill('');
    await sleep(900);
    ok((await table.locator('tbody tr').count()) === 14, 'A8 清空搜索 → 14 行恢复');
  }
  await spPage.screenshot({ path: path.join(SHOTS, '_sp_picker_loaded.png') });

  /* ── 确认选择 → 向导联动 ── */
  await modal.getByRole('button', { name: '确认选择' }).click();
  await sleep(3000);
  ok((await modal.count()) === 0, 'A9 弹窗关闭');
  const wizardText = await spPage.innerText('body');
  ok(/已选 \d+ 人/.test(wizardText), 'A9 向导显示「已选 N 人」', (wizardText.match(/已选 \d+ 人/) ?? [''])[0]);
  const pairBtn = spPage.getByRole('button', { name: /③ 字段配对/ });
  ok(await pairBtn.isEnabled(), 'A9 ③ 字段配对按钮可用（链路贯通）');

  /* ── ③ 字段配对弹窗（2026-10-24 修复「资源不存在」404，ORG 作用域）──
   * 根因：openFieldPair 仅传 subject，SP 视角为空 → 服务端回落 SELF 域 →
   * ORG/CLIENT 项目查无 → err404。修复：透传 subject + ownerType + clientId。 */
  await pairBtn.click();
  await sleep(4000);
  const pairCard = spPage.locator('h3', { hasText: '字段配对' }).locator('..');
  ok((await pairCard.count()) === 1, 'A9b ③ 字段配对弹窗打开（ORG 作用域 health/elements 200）');
  ok(!/资源不存在/.test(await spPage.innerText('body')), 'A9b 页面无「资源不存在」报错');
  ok((await spPage.getByRole('button', { name: '变量视图' }).count()) >= 1, 'A9b 配对弹窗含「变量视图」模式');
  await spPage.screenshot({ path: path.join(SHOTS, '_sp_pair_dialog_org.png') });
  await pairCard.getByRole('button', { name: '取消', exact: true }).click();
  await sleep(1200);
  await spPage.screenshot({ path: path.join(SHOTS, '_sp_picker_confirmed.png') });

  /* ═══════════ Part A2：代客「共享名单」展示 + 物化确认（2026-10-24） ═══════════ */
  console.log('\n=== Part A2：代客共享名单（用户共享给 SP 的社交圈）===');
  const sharedResp = await api('GET', '/social-circles/shared-with-me?kind=PROVIDER', { token: spToken });
  const sharedCircles = Array.isArray(sharedResp.data) ? sharedResp.data : [];
  ok(sharedCircles.length >= 1, 'A10 SP 收到 ≥1 个代客共享圈（API）', `count=${sharedCircles.length}`);
  const targetSc = sharedCircles[0];

  if (targetSc) {
    await spPage.getByRole('button', { name: '② 宾客名单选择' }).click();
    await sleep(3000);
    const modal2 = spPage.getByTestId('person-picker-modal');
    ok((await modal2.count()) === 1, 'A10 ② 弹窗重新打开');
    // 页面级归属已在 A5/A9 同步为代客；再点一次单选确保弹窗内 state 一致（幂等）
    await modal2.getByTestId('picker-scope-client').click();
    await sleep(3000);
    const sel2 = modal2.getByTestId('picker-list-select');
    const sharedOpt = sel2.locator('option', { hasText: targetSc.circle.name }).first();
    ok((await sharedOpt.count()) === 1, 'A11 代客下拉含共享名单（与宾客名单页代客区同源）', targetSc.circle.name);
    const sharedValue = await sharedOpt.getAttribute('value');
    ok(!!sharedValue && sharedValue.startsWith('share:'), 'A11 共享选项值为 share:<shareId>（无 GuestList id）', String(sharedValue));
    await sel2.selectOption(sharedValue);
    await sleep(1500);

    const t2 = modal2.getByTestId('picker-table');
    const sRows = await t2.locator('tbody tr').count();
    ok(sRows === targetSc.members.length, 'A12 共享名单成员按内联数据渲染', `rows=${sRows} expect=${targetSc.members.length}`);
    const sHead = await t2.locator('thead').innerText();
    ok(sHead.includes('姓名'), 'A12 表头含姓名列', sHead.replace(/\n/g, ' '));
    if (targetSc.members.some((m) => (m.extra?.table_no ?? '').trim())) {
      ok(sHead.includes('桌号'), 'A12 表头含桌号列（extra 授权键，对齐圈字段设计）', sHead.replace(/\n/g, ' '));
    }
    ok(/共享名单（由 .+ 共享，只读）/.test(await modal2.innerText()), 'A13 只读提示条（共享归属 + 手机号不随共享下发）');
    ok(/已选 \d+ 人/.test(await modal2.innerText()), 'A13 选中共享名单默认勾选全员', (await modal2.innerText()).match(/已选 \d+ 人/)?.[0] ?? '');
    await spPage.screenshot({ path: path.join(SHOTS, '_sp_picker_shared.png') });

    await modal2.getByRole('button', { name: '确认选择' }).click();
    await sleep(5000);
    ok((await modal2.count()) === 0, 'A14 弹窗关闭（物化 + 建项目 + 落勾选完成）');
    const wiz2 = await spPage.innerText('body');
    ok(/已选 \d+ 人/.test(wiz2), 'A14 向导显示「已选 N 人」', (wiz2.match(/已选 \d+ 人/) ?? [''])[0]);
    ok(await spPage.getByRole('button', { name: /③ 字段配对/ }).isEnabled(), 'A14 ③ 字段配对可用（共享名单链路贯通）');

    /* ── A15a：物化后重开② → 同一名单只出现在「共享名单」组（2026-10-24 分组去重）──
     * 根因：共享圈确认后物化为同名 CLIENT 名单，修复前该名单同时出现在
     * 「自建代客名单 / 共享名单」两个分组（同一名单重复展示）。
     * 修复：物化名单带 sourceCircleId，来源圈仍有效共享时仅归「共享名单」组。 */
    await spPage.getByRole('button', { name: '② 宾客名单选择' }).click();
    await sleep(3000);
    const modal3 = spPage.getByTestId('person-picker-modal');
    ok((await modal3.count()) === 1, 'A15a ② 弹窗再次打开');
    await modal3.getByTestId('picker-scope-client').click();
    await sleep(3000);
    const sel3 = modal3.getByTestId('picker-list-select');
    const ownOpts3 = await sel3.locator('optgroup[label="自建代客名单"] option').allInnerTexts();
    const sharedOpts3 = await sel3.locator('optgroup[label="共享名单"] option').allInnerTexts();
    ok(
      !ownOpts3.some((t) => t.includes(targetSc.circle.name)),
      'A15a 物化名单不进「自建代客名单」组（sourceCircleId 溯源剔除）',
      JSON.stringify(ownOpts3),
    );
    ok(
      sharedOpts3.filter((t) => t.includes(targetSc.circle.name)).length === 1,
      'A15a 共享圈仅出现在「共享名单」组',
      JSON.stringify(sharedOpts3),
    );
    const allOpts3 = await sel3.locator('option').allInnerTexts();
    ok(
      allOpts3.filter((t) => t.includes(targetSc.circle.name)).length === 1,
      'A15a 同一名单在整个下拉中仅出现 1 次（修复前两分组各 1 次）',
      `occurrences=${allOpts3.filter((t) => t.includes(targetSc.circle.name)).length}`,
    );
    // 选中源 reconcile：默认选中应落在自建组（非物化名单），下拉不留空白
    const sel3Value = await sel3.inputValue();
    ok(!!sel3Value && sel3Value.startsWith('list:'), 'A15a 默认选中源为自建名单（reconcile 生效，无空白下拉）', sel3Value);
    await spPage.screenshot({ path: path.join(SHOTS, '_sp_picker_dedup.png') });
    await modal3.getByRole('button', { name: '取消', exact: true }).click();
    await sleep(1200);

    /* ── A15b：③ 字段配对（CLIENT 作用域，共享名单物化项目）── */
    const pairBtn2 = spPage.getByRole('button', { name: /③ 字段配对/ });
    ok(await pairBtn2.isEnabled(), 'A15b ③ 字段配对按钮可用（代客共享名单物化项目）');
    await pairBtn2.click();
    await sleep(4000);
    const pairCard2 = spPage.locator('h3', { hasText: '字段配对' }).locator('..');
    ok((await pairCard2.count()) === 1, 'A15b ③ 字段配对弹窗打开（CLIENT 作用域 health/elements 200，不再 404）');
    ok(!/资源不存在/.test(await spPage.innerText('body')), 'A15b 页面无「资源不存在」报错');
    await spPage.screenshot({ path: path.join(SHOTS, '_sp_pair_dialog_client.png') });
    await pairCard2.getByRole('button', { name: '取消', exact: true }).click();
    await sleep(1200);

    /* ── API 验证物化结果 + 清理 ── */
    const clResp = await api('GET', '/guest-lists?ownerType=CLIENT', { token: spToken });
    const clLists = Array.isArray(clResp.data) ? clResp.data : [];
    const matList = clLists.find((l) => l.name === targetSc.circle.name);
    ok(!!matList, 'A15 物化名单出现在代客组（宾客名单页同源）', matList ? `id=${matList.id}` : 'not found');
    if (matList) {
      const mr = await api('GET', `/guest-lists/${matList.id}/records?page=1&size=50&ownerType=CLIENT`, { token: spToken });
      const defs = (mr.data?.columnDefs ?? []).map((d) => `${d.key}:${d.label}`);
      ok(defs.some((d) => d.startsWith('guest_name')), 'A15 物化名单列定义含姓名', JSON.stringify(defs));
      ok(
        (mr.data?.records ?? []).some((r) => (r.data?.table_no ?? '').trim()),
        'A15 物化记录 table_no round-trip（extra 授权键未丢）',
      );
      // 清理：先删本次新建的批量项目（草稿物理删），再软删物化名单
      const projs = await api('GET', '/invitations/projects?ownerType=CLIENT', { token: spToken });
      const projArr = Array.isArray(projs.data) ? projs.data : (projs.data?.projects ?? []);
      const newProj = projArr.find((p) => p.listId === matList.id);
      if (newProj) {
        const dp = await api('DELETE', `/invitations/projects/${newProj.id}?ownerType=CLIENT`, { token: spToken });
        ok(dp.status === 200 || dp.status === 204, 'A16 清理批量项目（草稿物理删）', String(dp.status));
      }
      const dl = await api('DELETE', `/guest-lists/${matList.id}?ownerType=CLIENT`, { token: spToken });
      ok(dl.status === 200 || dl.status === 204, 'A16 清理物化名单（软删）', String(dl.status));
      const after = await api('GET', '/guest-lists?ownerType=CLIENT', { token: spToken });
      ok((after.data ?? []).length === 2, 'A16 代客自建名单数恢复 2（无夹具残留）', `count=${(after.data ?? []).length}`);
    }
  }

  /* ═══════════ Part B：用户视角回归（ADMIN + subject） ═══════════ */
  console.log('\n=== Part B：运营端用户视角回归（ADMIN + subject=13900001001）===');
  const adminLogin = await api('POST', '/auth/login', { body: ADMIN });
  ok(!!adminLogin.data?.accessToken, 'B0 ADMIN 登录取 token', String(adminLogin.status));
  const admCtx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const admPage = await admCtx.newPage();
  admPage.on('pageerror', (e) => jsErrors.push('admin:' + e.message));
  await admCtx.addInitScript(
    ([t, u]) => {
      localStorage.setItem('h5_admin_token', t);
      if (u) localStorage.setItem('h5_admin_user', u);
    },
    [adminLogin.data.accessToken, JSON.stringify(adminLogin.data.user ?? {})],
  );
  await admPage.goto(`${ADMIN_WEB}/admin/dashboard`, { waitUntil: 'domcontentloaded' });
  await sleep(3000);
  const userViewBtn = admPage.getByRole('button', { name: '用户视角' });
  if ((await userViewBtn.count()) >= 1) {
    await userViewBtn.click();
    await sleep(2500);
  }
  await admPage.goto(`${ADMIN_WEB}/user/invitations/jobs`, { waitUntil: 'domcontentloaded' });
  await sleep(3500);
  const search = admPage.locator('[data-testid="objscope-search"] input');
  if ((await search.count()) >= 1) {
    await search.fill(OWNER.account);
    await admPage.getByRole('button', { name: /检\s*索/ }).click();
    await sleep(2500);
    const opt = admPage.locator('.ant-select-item').first();
    if ((await opt.count()) >= 1) await opt.click();
    await sleep(4000);
  }
  await admPage.locator('.acc-trigger').click();
  await sleep(800);
  const superMode = admPage.locator('.ap-mode', { hasText: '超级管理员' }).first();
  if ((await superMode.count()) === 1) {
    await superMode.click();
    await sleep(1200);
    await admPage.keyboard.press('Escape');
    await sleep(600);
  }
  await sleep(2000);

  await admPage.getByRole('button', { name: '① 请柬模板选择' }).click();
  await sleep(2500);
  const bTpl = admPage.locator('button', { hasText: /已发布|草稿/ }).first();
  if ((await bTpl.count()) >= 1) {
    await bTpl.click();
    await sleep(800);
    await admPage.getByRole('button', { name: '确认', exact: true }).click();
    await sleep(2000);
  }
  await admPage.getByRole('button', { name: '② 宾客名单选择' }).click();
  await sleep(2500);
  const bModal = admPage.getByTestId('person-picker-modal');
  ok((await bModal.count()) === 1, 'B1 用户视角②弹窗打开');
  ok((await bModal.getByTestId('picker-scope-switch').count()) === 0, 'B1 用户视角**无**「归属」单选（不回归）');
  const bSelect = bModal.getByTestId('picker-list-select');
  const bOptions = await bSelect.locator('option').allInnerTexts();
  ok(bOptions.length > 0, 'B1 用户视角 SELF 名单正常加载', `options=${bOptions.length}`);
  ok(await bSelect.isEnabled(), 'B1 用户视角名单下拉可交互');

  /* B2：选「空列定义 + 0 人」名单 → 标准五列 + 空态（严格对齐截图样式） */
  const bTable = bModal.getByTestId('picker-table');
  const bEmptyOpt = bSelect.locator('option', { hasText: '空勾选名单-1791135746726（0）' }).first();
  if ((await bEmptyOpt.count()) >= 1) {
    const bEmptyValue = await bEmptyOpt.getAttribute('value');
    await bSelect.selectOption(bEmptyValue);
    await sleep(2500);
    const bHead = await bTable.locator('thead').innerText();
    ok(
      ['姓名', '称谓', '性别', '工作单位', '桌号'].every((h) => bHead.includes(h)),
      'B2 空列定义名单 → 标准五列（姓名/称谓/性别/工作单位/桌号，严格对齐截图）',
      bHead.replace(/\n/g, ' '),
    );
    ok(/暂无人员，请先导入或在线添加/.test(await bTable.innerText()), 'B2 空态文案对齐截图');
    ok(/免费赠样 3 人；剩余可生成 \d+/.test(await bModal.innerText()), 'B2 底栏配额文案对齐截图');
    await admPage.screenshot({ path: path.join(SHOTS, '_sp_picker_userview_standard.png') });
  } else {
    ok(false, 'B2 空列定义名单可选', 'option not found');
  }
  await admPage.screenshot({ path: path.join(SHOTS, '_sp_picker_userview.png') });

  /* ── B3：ADMIN+subject 监督 SP 的字段配对链路（resolveScope 四参铁律，API 级）──
   * 监督窗口以被视察 SP 的 SELF/ORG/CLIENT 作用域查询：仅 subject 缺 ownerType 时
   * 对 ORG/CLIENT 项目回落 SELF 域 → 404（复现根因）；subject+ownerType 才放行。 */
  const spProjects = await api('GET', '/invitations/projects?subject=dev_provider_001&ownerType=CLIENT', {
    token: adminLogin.data.accessToken,
  });
  const spProjArr = Array.isArray(spProjects.data) ? spProjects.data : [];
  ok(spProjArr.length >= 1, 'B3 ADMIN+subject 可见 SP 代客项目（监督口径）', `count=${spProjArr.length}`);
  if (spProjArr.length) {
    const pid = spProjArr[0].id;
    const hBad = await api('GET', `/invitations/projects/${pid}/health?subject=dev_provider_001`, {
      token: adminLogin.data.accessToken,
    });
    ok(hBad.status === 404, 'B3 仅 subject（缺 ownerType）→ 404 资源不存在（回落 SELF 域，复现根因）', String(hBad.status));
    const hGood = await api('GET', `/invitations/projects/${pid}/health?subject=dev_provider_001&ownerType=CLIENT`, {
      token: adminLogin.data.accessToken,
    });
    ok(hGood.status === 200, 'B3 subject+ownerType=CLIENT → 200（四参 resolveScope 修复生效）', String(hGood.status));
  }

  ok(jsErrors.length === 0, 'Z 运行期无 JS 未捕获异常', jsErrors.slice(0, 3).join(' | '));
} finally {
  await browser.close();
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
