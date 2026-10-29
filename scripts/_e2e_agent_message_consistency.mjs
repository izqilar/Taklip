/**
 * 代理商视角「通知公告 / 业务消息」数据一致性验收（账号 13900003001）。
 *
 * 覆盖三类历史 bug：
 *  1. 未读气泡(agentMessages) 与 业务消息列表(kind=business) 不一致
 *     —— 旧 bug：agentMessages 统计 PENDING+REGION 时未排除 ANNOUNCEMENT，
 *        把代理商自己的待审公告误计入「业务消息」角标，而业务消息列表按类型排除公告，
 *        导致角标 N、列表却为空。现 agentMessages 与 kind=business 同口径（双向 REGION 可见），
 *        保证 角标 ⊆ 列表（点进去必有内容）。
 *  2. 详情页内容为空 —— 同上（旧 role 判定 + 角标误算），现列表真实可见。
 *  3. 发布区域性业务消息后「发布记录」无新增
 *     —— 旧 bug：发布记录(publish tab) 复用 messages/audit（仅 PENDING 队列且前端又过滤掉 PENDING），
 *        AGENT 直发的 PUBLISHED 业务消息与待审公告都不显示。现改查 /messages/mine（本人发布全状态）。
 *
 * 另校验 ADMIN 视察该代理商时三口径一致。
 */
const API = 'http://localhost:3000/api';
const AGENT_PHONE = '13900003001';
const AGENT_PWD = 'Test123456';
const ADMIN_PHONE = '13800000002';
const ADMIN_PWD = 'dev123456';

let failures = 0;
const ok = (c, label, extra = '') => {
  if (c) console.log(`  ✅ ${label}${extra ? ' — ' + extra : ''}`);
  else { failures += 1; console.log(`  ❌ ${label}${extra ? ' — ' + extra : ''}`); }
};

const login = async (a, p) => {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'phone', account: a, password: p }) });
  const b = await r.json();
  if (!b?.accessToken) throw new Error(`登录失败 ${a}: ${JSON.stringify(b).slice(0, 160)}`);
  return b.accessToken;
};
const get = async (u, t) => {
  const r = await fetch(`${API}/${u}`, { headers: { Authorization: `Bearer ${t}` } });
  if (!r.ok) { const tx = await r.text(); throw new Error(`GET ${u} → ${r.status} ${tx.slice(0, 120)}`); }
  const b = await r.json();
  return Array.isArray(b) ? b : b.items ?? [];
};
const post = async (u, body, t) => {
  const r = await fetch(`${API}/${u}`, { method: 'POST', headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { ok: r.ok, status: r.status, body: await r.json().catch(() => null) };
};

async function main() {
  const t = await login(AGENT_PHONE, AGENT_PWD);

  console.log('\n───── 一致性：13900003001 ─────');
  const biz = await get('messages?kind=business', t);
  const ann = await get('messages?kind=announcement', t);
  const badge = await (await fetch(`${API}/console/badges`, { headers: { Authorization: `Bearer ${t}` } })).json();
  const mine = await get('messages/mine', t);

  console.log(`  业务列表=${biz.length} | 公告列表=${ann.length} | 业务气泡=${badge.agentMessages} | 我的发布=${mine.length}`);
  ok(ann.every((m) => m.type === 'ANNOUNCEMENT'), '通知公告全为 ANNOUNCEMENT', `异物=${ann.filter((m) => m.type !== 'ANNOUNCEMENT').length}`);
  ok(biz.every((m) => m.type !== 'ANNOUNCEMENT'), '业务列表不含 ANNOUNCEMENT', `混入=${biz.filter((m) => m.type === 'ANNOUNCEMENT').length}`);
  ok(badge.agentMessages <= biz.length, '业务气泡 ⊆ 业务列表（点进去必有内容）', `气泡=${badge.agentMessages} 列表=${biz.length}`);
  ok(badge.noticeUnread <= ann.length, '通知公告气泡 ⊆ 公告列表', `气泡=${badge.noticeUnread} 列表=${ann.length}`);

  console.log('\n───── 问题3：发布区域性业务消息 ─────');
  const res = await post('messages', { type: 'NOTICE', scope: 'REGION', title: '【E2E】区域性业务请求', content: 'e2e' }, t);
  if (!res.ok) { ok(false, '发布成功', `HTTP ${res.status}`); }
  else {
    const id = res.body.id;
    const biz2 = await get('messages?kind=business', t);
    const mine2 = await get('messages/mine', t);
    ok(biz2.some((m) => m.id === id), '发布后该业务消息对该代理商可见');
    ok(mine2.some((m) => m.id === id), '发布后「我的发布」新增记录');
    // 清理
    await fetch(`${API}/messages/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${t}` } }).catch(() => {});
    console.log('  已清理探针消息');
  }

  console.log('\n───── ADMIN 视察 13900003001 ─────');
  const tAd = await login(ADMIN_PHONE, ADMIN_PWD);
  const sub = '?subject=' + encodeURIComponent('test_agent_x');
  const bizA = await get(`messages?kind=business${sub}`, tAd);
  const badgeA = await (await fetch(`${API}/console/badges${sub}`, { headers: { Authorization: `Bearer ${tAd}` } })).json();
  console.log(`  视察业务列表=${bizA.length} | 视察业务气泡=${badgeA.agentMessages}`);
  ok(badgeA.agentMessages <= bizA.length, 'ADMIN 视察：业务气泡 ⊆ 业务列表', `气泡=${badgeA.agentMessages} 列表=${bizA.length}`);

  console.log(`\n${failures === 0 ? '🎉 全部断言通过' : `💥 ${failures} 项断言失败`}`);
}

main().catch((e) => { console.error('💥 异常：', e.message); failures += 1; })
  .finally(() => process.exit(failures === 0 ? 0 : 1));
