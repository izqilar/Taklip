/**
 * 数据清理：彻底清除 E2E 泄漏的夹具社交圈（2026-10-24）
 *
 * 背景：可加入区域「多条记录」根因 = 历次 E2E 失败运行泄漏的 SHARED 夹具圈。
 * 本脚本按 owner（13900001001）身份走正规删除链路：
 *   DELETE /social-circles/:id（软删，入回收站）→ DELETE /recycle/:itemId/permanent（物理清除，含成员/共享行）
 * 仅清理白名单内的 11 个夹具圈 id（均属 test_user_alice，无真实用户数据、无绑定活动）。
 */
const API = 'http://localhost:3000/api';

const OWNER = { type: 'phone', account: '13900001001', password: 'Test123456' };

const LEAKED = [
  // 6× Hide验证圈（_member_hidden_ui.mjs 失败运行残留，2026-10-24 13:03–13:21）
  'cmvlybeew001u4qemxqiiwcgn',
  'cmvly80q4001o4qemestpyapv',
  'cmvly2ozw001i4qem7g46qevp',
  'cmvlxyfsz001c4qem0hzr6ti0',
  'cmvlxqp5r00164qemn6phm3ua',
  'cmvlxone500104qemrc08r38b',
  // 2× Fix共享圈（_circle_share_fix_verify.mjs）
  'cmvl4hsq5000im1u9vdlzaumv',
  'cmvl48tvc0030fzuio3j7nn7d',
  // 1× UI共享圈（_circle_share_ui.mjs）
  'cmvl40ecq000ifzuihdgk9i2k',
  // 2× E2E共享圈（_circle_share_e2e.cjs 无清理 / _social_share_flow_e2e.cjs）
  'cmvkkwyfu000vpu7435chzxg3',
  'cmvkha5ey009x5223vkj3udc4',
];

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

const login = await api('POST', '/auth/login', { body: OWNER });
if (!login.data?.accessToken) throw new Error('owner login failed: ' + JSON.stringify(login.data));
const token = login.data.accessToken;
console.log('owner 登录成功');

let okCount = 0;
const failures = [];
for (const id of LEAKED) {
  // 软删（入回收站）
  const soft = await api('DELETE', `/social-circles/${id}`, { token });
  if (soft.status !== 200 && soft.status !== 204) {
    failures.push(`${id} 软删失败 HTTP ${soft.status} ${JSON.stringify(soft.data)}`);
    continue;
  }
  // 找回收站登记行 → 彻底删除（物理清除：成员行 + 共享行 + 登记行同事务）
  const bin = await api('GET', '/recycle?contentType=CIRCLE', { token });
  const item = (bin.data?.items ?? bin.data ?? []).find((it) => it.contentId === id);
  if (!item) {
    failures.push(`${id} 回收站无登记行（软删后未找到）`);
    continue;
  }
  const purge = await api('DELETE', `/recycle/${item.id}/permanent`, { token });
  if (purge.status !== 200 && purge.status !== 204) {
    failures.push(`${id} 彻底删除失败 HTTP ${purge.status} ${JSON.stringify(purge.data)}`);
    continue;
  }
  okCount += 1;
  console.log(`  ✅ ${id} 已彻底清除`);
}

console.log(`\n清理完成：${okCount}/${LEAKED.length}`);
if (failures.length) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
