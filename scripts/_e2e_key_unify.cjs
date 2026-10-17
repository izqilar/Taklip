// 端到端验证：歧义键统一后的导入/兜底/映射链路
// 前置：server :3000 已用新 dist 重启；DB 已完成键名迁移
const BASE = 'http://localhost:3000';

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
};

async function login(phone, password) {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account: phone, password }),
  });
  const j = await r.json().catch(() => ({}));
  const token = j.accessToken || j.access_token || j.token || (j.data && j.data.accessToken);
  if (!token) throw new Error(`登录失败 ${phone}: ${JSON.stringify(j).slice(0, 200)}`);
  return token;
}

const auth = (t) => ({ Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' });

(async () => {
  const user = await login('13900001001', 'Test123456');
  const H = auth(user);

  // 1. 系统模板下载：婚礼模板表头应为 husband_name* / wife_name*
  const csvRes = await fetch(`${BASE}/api/guest-lists/template?format=csv&templateId=sys_wedding_invite`, { headers: H });
  const csv = await csvRes.text();
  const firstLine = csv.split('\n')[0];
  check('A1 婚礼模板 CSV 表头首列 = husband_name*', firstLine.includes('husband_name*'), firstLine);
  check('A2 婚礼模板 CSV 表头含 wife_name*', firstLine.includes('wife_name*'), '');
  check('A3 婚礼模板 CSV 不含旧键', !/Gentleman|gentleman|guest_husband|ext_husband/i.test(firstLine), '');

  // 2. 简易宾客模板（seed 已改为 husband_name/wife_name）
  const csv2 = await (await fetch(`${BASE}/api/guest-lists/template?format=csv&templateId=sys_simple_guest`, { headers: H })).text();
  const fl2 = csv2.split('\n')[0];
  check('B1 简易宾客模板表头含 husband_name', fl2.includes('husband_name'), fl2);
  check('B2 简易宾客模板不含 gentleman', !/gentleman/i.test(fl2), '');

  // 3. 旧键兜底：用旧键表头导入到婚礼模板名单
  //    先建一个带婚礼模板的名单
  const mkList = await fetch(`${BASE}/api/guest-lists`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ name: `键名验证_${Date.now()}`, templateId: 'sys_wedding_invite' }),
  });
  const list = await mkList.json().catch(() => ({}));
  const listId = list.id || list.data?.id;
  if (!listId) {
    check('C0 创建婚礼模板名单', false, JSON.stringify(list).slice(0, 200));
  } else {
    check('C0 创建婚礼模板名单', true, listId);
    // 用旧键（Gentleman/Gentlewoman）批量写入 —— 应被别名兜底归一到 husband_name/wife_name
    const wr = await fetch(`${BASE}/api/guest-lists/${listId}/records/batch`, {
      method: 'POST', headers: H,
      body: JSON.stringify({
        records: [
          { data: { Gentleman: '旧键新郎甲', Gentlewoman: '旧键新娘甲' } },
          { data: { gentleman: '旧键新郎乙', gentlewoman: '旧键新娘乙' } },
          { data: { Male: '旧键新郎丙', Female: '旧键新娘丙' } },
        ],
      }),
    });
    const wj = await wr.json().catch(() => ({}));
    const recs = await (await fetch(`${BASE}/api/guest-lists/${listId}/records?page=1&size=50`, { headers: H })).json();
    const items = recs.items || recs.data?.items || recs.records || [];
    const keysSeen = new Set();
    for (const it of items) for (const k of Object.keys(it.data || {})) keysSeen.add(k);
    check('C1 旧键 Gentleman/gentleman/Male 写入后归一到 husband_name', keysSeen.has('husband_name') && !keysSeen.has('Gentleman') && !keysSeen.has('gentleman') && !keysSeen.has('Male'), [...keysSeen].join(','));
    check('C2 旧键 Gentlewoman/gentlewoman/Female 写入后归一到 wife_name', keysSeen.has('wife_name') && !keysSeen.has('Gentlewoman') && !keysSeen.has('gentlewoman') && !keysSeen.has('Female'), '');
    const first = items[0]?.data || {};
    check('C3 值未丢失', first.husband_name === '旧键新郎甲' && first.wife_name === '旧键新娘甲', JSON.stringify(first));
    check('C4 响应 created > 0', (wj.created ?? wj.inserted ?? 0) > 0 || (wj.data?.created ?? 0) > 0, JSON.stringify(wj).slice(0, 160));
  }

  // 4. PlaceholderRegistry 公开读：应无 guest_husband/guest_wife，有 husband_name/wife_name/couple_names
  const ph = await (await fetch(`${BASE}/api/console/placeholders?scope=record`, { headers: H })).json();
  const keys = (ph.items || ph.data?.items || []).map((x) => x.key);
  check('D1 注册表含 husband_name / wife_name', keys.includes('husband_name') && keys.includes('wife_name'), keys.join(','));
  check('D2 注册表不含 guest_husband / guest_wife', !keys.includes('guest_husband') && !keys.includes('guest_wife'), '');

  // 5. 模板字段定义接口（已知设计：/template/schema 不读 templateId，恒返回通用 8 字段，
  //    婚礼字段请走 /template?templateId= 下载。此处仅确认不含旧键）
  const ts = await (await fetch(`${BASE}/api/guest-lists/template/schema`, { headers: H })).json();
  const tkeys = (ts.fields || ts.data?.fields || []).map((f) => f.key);
  check('E1 template/schema 返回通用字段且不含旧键',
    tkeys.includes('guest_name') && !/Gentleman|gentleman|husband|wife/i.test(tkeys.join(',')),
    tkeys.join(','));

  console.log('\n===== 汇总 =====');
  const pass = results.filter((r) => r.ok).length;
  console.log(`${pass}/${results.length} 通过`);
  if (pass !== results.length) process.exitCode = 1;
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
