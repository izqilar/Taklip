/**
 * FS13 孤儿回收验收（任务遗留项）。
 *
 * 端点：POST /api/flow/admin/gc-orphans（仅 ADMIN，ttlHours 可选）。
 * 机制（flow-asset.service.ts:175）：清理 origin='flow' + status='uploading' + 无 FlowAttachment 引用 + 超 TTL 的 Asset，并删落盘文件、incOrphanReclaimed。
 *
 * 验证：
 *   P1 正向：上传孤儿附件（不绑定）→ 触发 gc(ttl=0) → Asset 删除 + 落盘文件删除 + 指标 +1
 *   P2 反向：上传并绑定到工单 → gc → 有引用附件不被回收
 *   P3 权限：非 ADMIN 触发 gc → 403
 */
const BASE = process.env.FLOW_E2E_BASE || 'http://localhost:3000';
const PASSWORD = 'dev123456';
const USER_PASSWORD = 'Test123456';
const PG = 'h5design-postgres';

let passed = 0;
let failed = 0;
const failures = [];

function ok(name, cond, extra = '') {
  if (cond) {
    passed += 1;
    console.log(`  ✅ ${name}`);
  } else {
    failed += 1;
    failures.push(`${name}${extra ? ` — ${extra}` : ''}`);
    console.log(`  ❌ ${name}${extra ? ` — ${extra}` : ''}`);
  }
}

import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

function psql(sql) {
  return execSync(`docker exec -i ${PG} psql -U h5design -d h5design_platform -t -A`, {
    encoding: 'utf8',
    input: sql,
  })
    .trim()
    .replace(/\r/g, '');
}

async function login(phone, pwd) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'phone', account: phone, password: pwd }),
  });
  if (!res.ok) throw new Error(`登录失败 ${phone}: ${res.status}`);
  return (await res.json()).accessToken;
}

async function api(token, method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* ignore */
  }
  return { status: res.status, json, text };
}

const create = (token, body) => api(token, 'POST', '/api/flow/tickets', body);
const trans = (token, id, body) => api(token, 'POST', `/api/flow/tickets/${id}/transition`, body);
const metrics = async (token) => (await api(token, 'GET', '/api/flow/admin/flow-metrics')).json;

async function uploadAsset(token, category) {
  const realPdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'utf8');
  const form = new FormData();
  form.append('file', new Blob([realPdf], { type: 'application/pdf' }), 'contract.pdf');
  const res = await fetch(`${BASE}/api/flow/assets/upload?category=${category}`, {
    method: 'POST',
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: form,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

async function main() {
  console.log('════════════════════════════════════════');
  console.log(' FS13 孤儿回收验收');
  console.log('════════════════════════════════════════\n');

  const adminTok = await login('13800000002', PASSWORD);
  const userTok = await login('13900001001', USER_PASSWORD);

  try {
    /* ── P1 正向：孤儿回收 ── */
    console.log('【FS13-P1】上传孤儿附件 → 触发 gc → 删除 + 指标 +1');
    const up1 = await uploadAsset(adminTok, 'FILE');
    ok(' P1-1 上传成功', up1.status === 201 && !!up1.json?.assetId, `status=${up1.status}`);
    const assetId1 = up1.json.assetId;
    const sk1 = psql(`SELECT storage_key FROM "Asset" WHERE id='${assetId1}';`);
    const file1 = join('apps/server', sk1);
    ok(' P1-2 落盘文件存在', existsSync(file1), `path=${file1}`);
    const m0 = (await metrics(adminTok)).orphanAssetReclaimedTotal ?? 0;

    const gc1 = await api(adminTok, 'POST', '/api/flow/admin/gc-orphans?ttlHours=0');
    ok(' P1-3 gc 端点返回 201', gc1.status === 201, `status=${gc1.status} body=${JSON.stringify(gc1.json)}`);
    ok(' P1-4 回收机制生效（reclaimed>=1）', (gc1.json?.reclaimed ?? 0) >= 1, `reclaimed=${gc1.json?.reclaimed}`);

    const after1 = psql(`SELECT id FROM "Asset" WHERE id='${assetId1}';`);
    ok(' P1-5 孤儿 Asset 已删除', after1 === '', `row=${after1 || '(空)'}`);
    ok(' P1-6 落盘文件已删', !existsSync(file1));
    const m1 = (await metrics(adminTok)).orphanAssetReclaimedTotal ?? 0;
    ok(
      ' P1-7 指标增量 = 实际回收数',
      m1 === m0 + (gc1.json?.reclaimed ?? 0),
      `before=${m0} after=${m1} reclaimed=${gc1.json?.reclaimed}`,
    );

    /* ── P2 反向：有引用附件不被回收 ── */
    console.log('\n【FS13-P2】上传并绑定到工单 → gc 不回收');
    const up2 = await uploadAsset(userTok, 'FILE');
    ok(' P2-1 上传成功', up2.status === 201 && !!up2.json?.assetId, `status=${up2.status}`);
    const assetId2 = up2.json.assetId;
    const c2 = await create(userTok, {
      kind: 'QUALIFICATION_UPLOAD',
      title: `FS13-绑定-${Date.now()}`,
    });
    ok(' P2-2 建单成功', c2.status === 201, `status=${c2.status}`);
    const id2 = c2.json?.ticket?.id;
    const sub = await trans(userTok, id2, {
      action: 'SUBMIT',
      attachments: [{ assetId: assetId2, category: 'FILE' }],
    });
    ok(' P2-3 带附件 SUBMIT 成功', sub.status === 201, `status=${sub.status}`);
    const sk2 = psql(`SELECT storage_key FROM "Asset" WHERE id='${assetId2}';`);

    const gc2 = await api(adminTok, 'POST', '/api/flow/admin/gc-orphans?ttlHours=0');
    ok(' P2-4 gc 再次返回 201', gc2.status === 201, `status=${gc2.status}`);
    ok(' P2-5 有引用附件不被回收', gc2.json?.reclaimed === 0, `reclaimed=${gc2.json?.reclaimed}`);
    const after2 = psql(`SELECT id FROM "Asset" WHERE id='${assetId2}';`);
    ok(' P2-6 绑定 Asset 仍存在', after2 === assetId2, `row=${after2}`);
    ok(' P2-7 落盘文件保留', existsSync(join('apps/server', sk2)));

    /* ── P3 权限：非 ADMIN 拒绝 ── */
    console.log('\n【FS13-P3】权限：非 ADMIN 触发 gc → 403');
    const gc3 = await api(userTok, 'POST', '/api/flow/admin/gc-orphans?ttlHours=0');
    ok(' P3-1 非 ADMIN 返回 403', gc3.status === 403, `status=${gc3.status}`);
  } finally {
    console.log('\n──── 验收结果 ────');
    console.log(` 通过 ${passed} / 失败 ${failed}`);
    if (failed) {
      console.log(' 失败项：');
      for (const f of failures) console.log(`   - ${f}`);
    }
  }

  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error('FS13 验收异常:', e);
  process.exit(2);
});
