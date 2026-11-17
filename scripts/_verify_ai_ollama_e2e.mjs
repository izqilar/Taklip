/**
 * 真实 Ollama（思考型模型）AI 接入专项验收
 *
 * 背景缺陷（2026-11-14 修复）：运营端填入 `http://localhost:11434/v1` + `Qwen3.5-9B-GGUF` 点「测试连接」，
 * 报「连接失败：上游未返回有效内容」。根因：Qwen3.5 为**思考型模型**，连接测试只给 16 token，
 * 预算全被 `message.reasoning` 吃尽 → `message.content` 为空、`finish_reason=length`，
 * 后端把「正文为空」误判为上游无响应。
 *
 * 修复：
 *  ① callChatCompletions 归一化 content / reasoning（reasoning_content|reasoning|thinking）；
 *  ② 连接测试预算 16 → 256（可被 extra.max_tokens 覆盖）；HTTP 200 且结构合法即判连通，
 *     正文为空但有思考内容时回传 sample + note；
 *  ③ 润色路径若只有思考内容，给出可操作报错（调大 max_tokens / 换非思考模型），不把思考当结果。
 *
 * 覆盖：
 *  A. 未落库 test（ollama + Qwen3.5-9B-GGUF）→ ok:true 且 sample 非空
 *  B. 未落库 models → 返回真实模型列表（含 Qwen3.5-9B-GGUF:latest）
 *  C. 已落库 :id/test 与 :id/models（走加密 Key 解密路径）
 *  D. polish 真实润色（providerId 指定）→ 正文非空，且仅含改写后正文（无标题/说明/寒暄/格式标记）
 *  E. 回归：extra.max_tokens=8（预算必被思考吃尽）→ test 仍 ok:true 且带 note，不再误报「未返回有效内容」
 *
 * 用法：node scripts/_verify_ai_ollama_e2e.mjs
 * 前置：:3000 后端已启动；本机 Ollama 在 11434（不可达则整脚本 SKIP，退出码 0）
 */
const API = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const OLLAMA = process.env.OLLAMA_BASE || 'http://localhost:11434';
const ADMIN = { type: 'phone', account: '13800000002', password: 'dev123456' };
const MODEL = process.env.OLLAMA_MODEL || 'Qwen3.5-9B-GGUF';

let pass = 0;
const fails = [];
const ok = (name, cond, extra) => {
  if (cond) {
    pass += 1;
    console.log(`  ✅ ${name}`);
  } else {
    fails.push(name);
    console.log(`  ❌ ${name}${extra !== undefined ? ' → ' + JSON.stringify(extra) : ''}`);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, p, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  for (let i = 0; i < 4; i += 1) {
    const res = await fetch(API + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (res.status === 429) {
      await sleep(1500 * (i + 1));
      continue;
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* empty */
    }
    return { status: res.status, data };
  }
  throw new Error('rate limited: ' + p);
}

const created = { providerId: null };

async function main() {
  // 前置：Ollama 可达性
  let tagOk = false;
  try {
    const r = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(4000) });
    tagOk = r.ok;
  } catch {
    tagOk = false;
  }
  if (!tagOk) {
    console.log(`\n⏭️  SKIP：${OLLAMA} 不可达，本脚本仅在有本机 Ollama 时执行\n`);
    process.exit(0);
  }

  const lr = await api('POST', '/auth/login', { body: ADMIN });
  if (!lr.data?.accessToken) throw new Error('admin login failed: ' + JSON.stringify(lr.data));
  const token = lr.data.accessToken;
  console.log(`\n▶ 目标 Ollama ${OLLAMA} · 模型 ${MODEL}\n`);

  const base = { vendor: 'ollama', baseUrl: `${OLLAMA}/v1`, model: MODEL };

  /* A. 未落库连接测试 —— 原缺陷直接现场 */
  console.log('=== A. 连接测试（问题 1 现场复验）===');
  const t1 = await api('POST', '/admin/ai-providers/test', { token, body: base });
  ok('HTTP 2xx', t1.status === 200 || t1.status === 201, t1.status);
  ok('ok:true（不再报「上游未返回有效内容」）', t1.data?.ok === true, t1.data);
  ok('返回延迟毫秒数', typeof t1.data?.latencyMs === 'number' && t1.data.latencyMs > 0, t1.data?.latencyMs);
  ok('sample 非空（正文或思考内容至少有其一）', typeof t1.data?.sample === 'string' && t1.data.sample.length > 0, t1.data?.sample);
  ok('无 error 字段', !t1.data?.error, t1.data?.error);

  /* B. 未落库模型列表 */
  console.log('\n=== B. 获取模型列表（问题 2 后端能力）===');
  const m1 = await api('POST', '/admin/ai-providers/models', { token, body: base });
  ok('HTTP 2xx', m1.status === 200 || m1.status === 201, m1.status);
  const models = m1.data?.models ?? [];
  ok('返回非空模型数组', Array.isArray(models) && models.length > 0, models);
  ok(`列表含 ${MODEL}:latest`, models.includes(`${MODEL}:latest`), models);
  ok('去重后无空值', new Set(models).size === models.length && models.every((x) => typeof x === 'string' && x), models);
  ok('返回实际命中的端点', typeof m1.data?.endpoint === 'string' && m1.data.endpoint.includes('/models'), m1.data?.endpoint);

  /* C. 已落库路径 */
  console.log('\n=== C. 已落库接入（加密 Key 解密路径）===');
  const cp = await api('POST', '/admin/ai-providers', {
    token,
    body: { name: 'E2E Ollama 接入', ...base, apiKey: '', isDefault: false, extra: { temperature: 0.3 } },
  });
  created.providerId = cp.data?.id ?? null;
  ok('新建 ollama 接入成功', !!created.providerId, cp.data);
  const t2 = await api('POST', `/admin/ai-providers/${created.providerId}/test`, { token });
  ok(':id/test → ok:true', t2.data?.ok === true, t2.data);
  const m2 = await api('GET', `/admin/ai-providers/${created.providerId}/models`, { token });
  ok(':id/models → 非空列表', (m2.data?.models ?? []).length > 0, m2.data?.models);

  /* D. 真实润色（思考型模型的正文提取） */
  console.log('\n=== D. 真实润色（思考型模型正文提取）===');
  const TEXT = '我想申请成为服务商，因为我做过很多婚礼现场。';
  const t0 = Date.now();
  const p1 = await api('POST', '/ai/polish', { token, body: { text: TEXT, scene: 'apply_reason', providerId: created.providerId } });
  const cost = Date.now() - t0;
  ok('polish HTTP 2xx', p1.status === 200 || p1.status === 201, { status: p1.status, data: p1.data });
  ok('返回正文非空（未把思考内容当结果）', typeof p1.data?.text === 'string' && p1.data.text.trim().length > 0, p1.data?.text);
  ok('正文与原文不同（确实润色）', p1.data?.text !== TEXT, p1.data?.text);
  ok('model 回显正确', p1.data?.model === MODEL, p1.data?.model);

  /* 输出纯净契约：真实模型最常见的违规是「**润色后的文本：**」标题 + 尾部解释说明 */
  const outText = String(p1.data?.text ?? '');
  const NOISE_RE =
    /(?:润色后的文本|润色结果|改写后的文本|以下是润色|Polished\s+text|Here\s+is\s+the\s+polished|希望以上[^\n]{0,20}帮助|如需[^\n]{0,20}告知|说明：|```|~~~)/im;
  ok('真实输出不含标题/说明/寒暄/代码块等包装', !NOISE_RE.test(outText), outText.slice(0, 160));
  ok(
    '真实输出首字符即为正文（无「润色后的文本：」类前缀）',
    !/^\s*(?:\*\*|#|>|「|"|【)?\s*(?:润色|改写|优化|修改|整理)(?:后)?(?:的)?(?:文本|内容|版本|结果|如下)/u.test(outText),
    outText.slice(0, 100),
  );
  ok('真实输出不含 markdown 围栏/标题行', !/^\s*(?:```|~~~|#{1,6}\s)/mu.test(outText), outText.slice(0, 100));
  console.log(`     （真实推理耗时 ${cost}ms，正文 ${outText.length} 字，预览：${outText.slice(0, 100).replace(/\n/g, '\\n')}）`);

  /* E. 回归：预算被思考吃尽时不得误报 */
  console.log('\n=== E. 回归：max_tokens=8（预算必被思考吃尽）===');
  const patch = await api('PATCH', `/admin/ai-providers/${created.providerId}`, { token, body: { extra: { temperature: 0.3, max_tokens: 8 } } });
  ok('把 max_tokens 调为 8 成功', (patch.status === 200 || patch.status === 201) && patch.data?.extra?.max_tokens === 8, patch.data?.extra);
  const t3 = await api('POST', `/admin/ai-providers/${created.providerId}/test`, { token });
  ok('预算不足时仍判连通（ok:true）', t3.data?.ok === true, t3.data);
  ok('给出「思考型模型」说明 note', typeof t3.data?.note === 'string' && t3.data.note.includes('思考'), t3.data?.note);
  ok('note 存在时 sample 仍有凭据内容', typeof t3.data?.sample === 'string' && t3.data.sample.length > 0, t3.data?.sample);
}

async function cleanup() {
  try {
    const lr = await api('POST', '/auth/login', { body: ADMIN });
    const token = lr.data?.accessToken;
    if (token && created.providerId) {
      await api('DELETE', `/admin/ai-providers/${created.providerId}`, { token });
      created.providerId = null;
    }
    if (token) {
      const left = await api('GET', '/admin/ai-providers', { token });
      console.log('\n── 清理 ──');
      ok('E2E Ollama 接入已删除', !(left.data ?? []).some((p) => p.name === 'E2E Ollama 接入'), (left.data ?? []).map((p) => p.name));
    }
  } catch (e) {
    console.log('  ⚠️ 清理异常：', e instanceof Error ? e.message : e);
  }
}

const onSignal = async (sig) => {
  console.log(`\n⚠️ 收到 ${sig}，清理…`);
  await cleanup();
  process.exit(1);
};
process.on('SIGINT', () => void onSignal('SIGINT'));
process.on('SIGTERM', () => void onSignal('SIGTERM'));

main()
  .catch((e) => {
    fails.push('脚本异常');
    console.error('\n💥 脚本异常：', e instanceof Error ? e.stack || e.message : e);
  })
  .finally(async () => {
    await cleanup();
    console.log(`\n════════ 结果：PASS ${pass} / FAIL ${fails.length} ════════`);
    if (fails.length) console.log('失败项：', fails.join(' / '));
    console.log('');
    process.exit(fails.length === 0 ? 0 : 1);
  });
