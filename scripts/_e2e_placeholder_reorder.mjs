// E2E：运营端「占位符管理」序号插入式重排 + 持久化验收。
// 登录 ADMIN → 列表 → 断言 1..N 唯一连续 → 将第 11 位记录 B 的序号改为 3（插入式）
// → 断言 B 落到第 3 位、原第 3 位 A 后移到第 4 位 → 再取列表确认持久化 → 还原 B 到第 11 位。
const API = 'http://localhost:3000/api';
const PHONE = '13800000002';
const PASSWORD = 'dev123456';

const fail = (msg) => { console.error('❌', msg); throw new Error(msg); };

async function login() {
  const r = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account: PHONE, password: PASSWORD }),
  });
  if (!r.ok) throw new Error('login failed: ' + (await r.text()).slice(0, 200));
  return (await r.json()).accessToken;
}

async function list(token) {
  const r = await fetch(`${API}/admin/placeholders?pageSize=9999`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!r.ok) throw new Error('list failed: ' + (await r.text()).slice(0, 200));
  const b = await r.json();
  // 按 sortOrder 升序返回；本地再排一次保险
  const items = (b.items || []).slice().sort((a, c) => a.sortOrder - c.sortOrder);
  return items;
}

function assertContiguous(items) {
  const n = items.length;
  const orders = items.map((x) => x.sortOrder).sort((a, b) => a - b);
  for (let i = 0; i < n; i++) {
    if (orders[i] !== i + 1) {
      fail(`序号非 1..${n} 连续唯一：实际=${JSON.stringify(orders)}`);
    }
  }
  if (new Set(orders).size !== n) fail('序号存在重复');
  console.log(`✅ 序号唯一连续 1..${n}`);
}

async function patchOrder(token, id, sortOrder) {
  const r = await fetch(`${API}/admin/placeholders/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ sortOrder }),
  });
  if (!r.ok) throw new Error('patchOrder failed: ' + (await r.text()).slice(0, 200));
  return r.json();
}

async function main() {
  const token = await login();
  console.log('✅ 已登录 ADMIN');

  let items = await list(token);
  const N = items.length;
  console.log(`初始记录数=${N}，初始序(key@sortOrder):`,
    items.map((x) => `${x.key}@${x.sortOrder}`).join(' '));
  assertContiguous(items);

  if (N < 11) fail(`记录数 ${N} < 11，无法验证第 11 位→第 3 位插入式重排`);

  // 选“第 11 位”记录 B（index 10），以及“第 3 位”记录 A（index 2）
  const B = items[10];
  const A = items[2];
  console.log(`B(原第11位)=${B.key}@${B.sortOrder}  A(原第3位)=${A.key}@${A.sortOrder}`);

  // 插入式：把 B 的序号改为 3
  await patchOrder(token, B.id, 3);
  console.log(`→ PATCH ${B.key} sortOrder -> 3`);

  // 重新拉取，校验
  items = await list(token);
  assertContiguous(items);
  const Bnow = items.find((x) => x.id === B.id);
  const Anow = items.find((x) => x.id === A.id);
  if (Bnow.sortOrder !== 3) fail(`B 未落到第 3 位（实际 ${Bnow.sortOrder}）`);
  if (Anow.sortOrder !== 4) fail(`原第 3 位 A 未后移到第 4 位（实际 ${Anow.sortOrder}）`);
  console.log(`✅ B(${B.key}) 落到第 3 位；原第 3 位 A(${A.key}) 后移到第 4 位`);
  console.log('重排后序(key@sortOrder):', items.map((x) => `${x.key}@${x.sortOrder}`).join(' '));

  // 持久化：再发一次独立 GET，确认服务端已落库（非内存假象）
  const items2 = await list(token);
  const Bp = items2.find((x) => x.id === B.id);
  const Ap = items2.find((x) => x.id === A.id);
  if (Bp.sortOrder !== 3 || Ap.sortOrder !== 4) fail('重排未持久化（二次拉取不一致）');
  console.log('✅ 二次独立 GET 确认持久化（B=3, A=4）');

  // 还原：把 B 改回第 11 位，验证双向插入式也正确
  await patchOrder(token, B.id, 11);
  items = await list(token);
  assertContiguous(items);
  const Brestored = items.find((x) => x.id === B.id);
  const Arestored = items.find((x) => x.id === A.id);
  if (Brestored.sortOrder !== 11) fail(`还原失败：B 未回到第 11 位（实际 ${Brestored.sortOrder}）`);
  if (Arestored.sortOrder !== 3) fail(`还原失败：A 未回到第 3 位（实际 ${Arestored.sortOrder}）`);
  console.log(`✅ 还原成功：B(${B.key}) 回到第 11 位，A(${A.key}) 回到第 3 位，原序完全恢复`);

  console.log('\n🎉 全部断言通过：序号唯一连续 + 插入式后移 + 持久化均符合需求');
  process.exit(0);
}

main().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
