/**
 * 「长文本标准化 + AI 润色」后端端到端验收（P0/P2 真实链路）
 *
 * 真实起 HTTP 链路：本脚本自带一个 **mock OpenAI 兼容上游**（127.0.0.1:4199），
 * 因此不依赖外部大模型、不消耗额度、结果确定可断言。
 *
 * 覆盖：
 *  1) ADMIN 登录 → 模型接入 CRUD（apiKey 落库加密 / 列表脱敏 / 默认标记）
 *  2) 测试连接（未落库 test + 已落库 :id/test）→ 真实打到 mock 上游
 *  3) GET /api/ai/config → globalEnabled 随是否存在启用(isDefault=true)记录联动（全关则 false）
 *  4) 渲染角色 CRUD → GET /api/ai/roles（前端 Context 数据源）
 *  5) POST /api/ai/polish 四视角通用：
 *     - scene 命中角色 → system prompt 含 persona/constraints + 语气标签
 *     - 显式 role 覆盖 scene
 *     - tone 覆盖角色默认语气
 *     - USER 角色亦可调用（四视角通用）
 *     - 无命中场景 → 通用润色 prompt（role 缺省）
 *  6) 权限：非 ADMIN 访问 /api/admin/ai-* → 403；未登录 polish → 401；空文本 → 400
 *  6.5) 输出纯净契约：上游脏输出（标题/分节/寒暄）回填前净化，接口仅返回改写后正文；
 *       净化后为空 → 502 AI_UPSTREAM_EMPTY_AFTER_CLEAN，拒绝用空串覆盖原文
 *  7) 清理：仅删除本脚本创建的 provider / role（幂等）
 *
 * 用法：node scripts/_verify_ai_polish_e2e.mjs
 * 前置：后端已启动（默认 http://127.0.0.1:3000/api）
 */
import http from 'node:http';

const BASE = process.env.API_BASE || 'http://127.0.0.1:3000/api';
const MOCK_PORT = Number(process.env.MOCK_PORT || 4199);
const ADMIN = { type: 'phone', account: '13800000002', password: 'dev123456' };
const USER = { type: 'phone', account: '13900001001', password: 'Test123456' };

let pass = 0;
let fail = 0;
const ok = (name, cond, extra) => {
  if (cond) {
    pass += 1;
    console.log(`  ✅ ${name}`);
  } else {
    fail += 1;
    console.log(`  ❌ ${name}${extra !== undefined ? ' → ' + JSON.stringify(extra) : ''}`);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ───────────────── mock 上游（OpenAI 兼容） ───────────────── */
/**
 * 脏输出用例：模拟真实模型常见的「标题 / 分节 / 只有标题」包装。
 * 原文里携带 [CASE:*] 标记时返回对应脏输出，用于验证服务端回填前净化。
 * 其余请求仍返回 `【AI润色】${usr}`，保持原有透传断言不变。
 */
const BODY = '本人拟申请成为服务商，具备相关从业经验。';
const DIRTY_CASES = {
  '[CASE:DIRTY_TITLE]': `**润色后的文本：**\n\n${BODY}\n\n希望以上内容对您有帮助。`,
  '[CASE:DIRTY_SECTION]': `原文：我想申请成为服务商。\n润色后：${BODY}`,
  '[CASE:DIRTY_EMPTY]': '**润色后的文本：**',
};
const captured = [];
const mock = http.createServer((req, res) => {
  if (req.method !== 'POST' || !req.url.startsWith('/v1/chat/completions')) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
    return;
  }
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    let body = {};
    try {
      body = JSON.parse(raw);
    } catch {
      /* ignore */
    }
    const sys = body.messages?.find((m) => m.role === 'system')?.content ?? '';
    const usr = body.messages?.find((m) => m.role === 'user')?.content ?? '';
    captured.push({ auth: req.headers.authorization || req.headers['x-api-key'] || '', sys, usr, model: body.model });
    const dirtyKey = Object.keys(DIRTY_CASES).find((k) => usr.includes(k));
    const out = dirtyKey ? DIRTY_CASES[dirtyKey] : `【AI润色】${usr}`;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'chatcmpl-mock',
        object: 'chat.completion',
        model: body.model,
        choices: [{ index: 0, message: { role: 'assistant', content: out }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 11, completion_tokens: 22, total_tokens: 33 },
      }),
    );
  });
});

async function req(method, path, { token, body } = {}) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(BASE + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 429) {
      await sleep(1200 * (attempt + 1));
      continue;
    }
    let data = null;
    const txt = await res.text().catch(() => '');
    try {
      data = txt ? JSON.parse(txt) : null;
    } catch {
      data = txt;
    }
    return { status: res.status, data };
  }
  throw new Error(`rate-limited: ${method} ${path}`);
}

async function login(acc) {
  const { status, data } = await req('POST', '/auth/login', { body: acc });
  if (status !== 200 || !data?.accessToken) throw new Error(`login failed (${status}): ${JSON.stringify(data)}`);
  return data.accessToken;
}

const created = { providerId: null, providerId2: null, roleId: null, restoreDefaultId: null };

async function main() {
  await new Promise((resolve, reject) => mock.listen(MOCK_PORT, '127.0.0.1', resolve).on('error', reject));
  console.log(`\n▶ mock 上游已就绪 http://127.0.0.1:${MOCK_PORT}/v1\n`);

  /* ── 1. 登录 ── */
  console.log('── 1. 鉴权 ──');
  const adminTok = await login(ADMIN);
  ok('ADMIN 登录成功（真实 POST /api/auth/login）', !!adminTok);
  const userTok = await login(USER);
  ok('USER 登录成功', !!userTok);

  const anon = await req('POST', '/ai/polish', { body: { text: 'x' } });
  ok('未登录调用 /api/ai/polish → 401', anon.status === 401, anon.status);

  /* ── 2. provider CRUD ── */
  console.log('\n── 2. 模型接入（provider）──');
  const before = await req('GET', '/admin/ai-providers', { token: adminTok });
  const baseline = Array.isArray(before.data) ? before.data.length : -1;
  // 记录基线默认项：本脚本创建 isDefault=true provider 会顶掉它，cleanup 必须恢复
  created.restoreDefaultId = (before.data ?? []).find((p) => p.isDefault)?.id ?? null;
  ok('GET /api/admin/ai-providers 可用（ADMIN）', before.status === 200 && baseline >= 0, before.status);

  const created1 = await req('POST', '/admin/ai-providers', {
    token: adminTok,
    body: {
      name: 'E2E Mock 上游',
      vendor: 'custom',
      baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`,
      apiKey: 'sk-e2e-secret-abcd1234',
      model: 'mock-polish-1',
      isDefault: true,
      extra: { temperature: 0.2 },
    },
  });
  ok('POST 新建 provider → 201/200', created1.status === 200 || created1.status === 201, created1.status);
  created.providerId = created1.data?.id ?? null;
  ok('返回体含 id', !!created.providerId, created1.data);
  ok(
    'apiKey 已脱敏（非明文，仅留末 4 位）',
    typeof created1.data?.apiKey === 'string' && !created1.data.apiKey.includes('sk-e2e-secret') && created1.data.apiKey.endsWith('1234'),
    created1.data?.apiKey,
  );

  const after = await req('GET', '/admin/ai-providers', { token: adminTok });
  ok('列表数量 +1', Array.isArray(after.data) && after.data.length === baseline + 1, after.data?.length);
  ok('isDefault 生效（默认项唯一）', after.data?.filter((p) => p.isDefault).length === 1, after.data?.map((p) => p.isDefault));

  /* ── 3. 连接测试 ── */
  console.log('\n── 3. 连接测试 ──');
  const testUnsaved = await req('POST', '/admin/ai-providers/test', {
    token: adminTok,
    body: { vendor: 'custom', baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`, apiKey: 'k', model: 'mock-polish-1' },
  });
  ok('未落库 test → ok:true', testUnsaved.data?.ok === true, testUnsaved.data);
  ok('未落库 test 返回延迟与模型名', typeof testUnsaved.data?.latencyMs === 'number' && testUnsaved.data?.model === 'mock-polish-1', testUnsaved.data);

  const testSaved = await req('POST', `/admin/ai-providers/${created.providerId}/test`, { token: adminTok });
  ok('已落库 :id/test → ok:true（复用加密后的 apiKey 解密）', testSaved.data?.ok === true, testSaved.data);
  const lastCall = captured[captured.length - 1];
  ok('上游收到 Bearer 鉴权头', typeof lastCall?.auth === 'string' && lastCall.auth.startsWith('Bearer '), lastCall?.auth);

  /* ── 4. 配置下发 ── */
  console.log('\n── 4. 前端 Context 数据源 ──');
  const cfg = await req('GET', '/ai/config', { token: userTok });
  ok('GET /api/ai/config → globalEnabled:true', cfg.data?.globalEnabled === true, cfg.data);
  ok('defaultVendor 为厂商中文标签', cfg.data?.defaultVendor === '自定义 (OpenAI 兼容)', cfg.data?.defaultVendor);

  /* ── 5. 渲染角色 ── */
  console.log('\n── 5. 渲染角色（role）──');
  const role = await req('POST', '/admin/ai-roles', {
    token: adminTok,
    body: {
      key: 'e2e_apply_reason',
      name: 'E2E 申请说明',
      scene: 'apply_reason',
      persona: '你是政府事务文书润色专家，行文严谨、条理清晰。',
      constraints: '不得新增事实，不得编造政策依据。',
      defaultTone: 'formal',
      enabled: true,
      priority: 100,
    },
  });
  ok('POST 新建渲染角色 → 200/201', role.status === 200 || role.status === 201, role.status);
  created.roleId = role.data?.id ?? null;

  const rolesLite = await req('GET', '/ai/roles', { token: userTok });
  ok(
    'GET /api/ai/roles 含该角色（且仅返回精简字段）',
    Array.isArray(rolesLite.data) && rolesLite.data.some((r) => r.key === 'e2e_apply_reason' && r.persona && !('id' in r)),
    rolesLite.data?.map?.((r) => r.key),
  );

  /* ── 6. 润色主链路 ── */
  console.log('\n── 6. 润色主链路（/api/ai/polish）──');
  const TEXT = '我想申请成为服务商，因为我有相关经验。';
  const p1 = await req('POST', '/ai/polish', { token: userTok, body: { text: TEXT, scene: 'apply_reason', tone: 'formal' } });
  ok('scene 命中角色 → 200', p1.status === 200 || p1.status === 201, p1.status);
  ok('返回润色文本（= 上游 out）', p1.data?.text === `【AI润色】${TEXT}`, p1.data?.text);
  ok('返回 role 键正确', p1.data?.role === 'e2e_apply_reason', p1.data?.role);
  ok('返回 provider 标签与 model', p1.data?.provider === '自定义 (OpenAI 兼容)' && p1.data?.model === 'mock-polish-1', p1.data);
  ok('返回 tokens 用量', p1.data?.tokens === 33, p1.data?.tokens);

  const sys1 = captured[captured.length - 1]?.sys ?? '';
  ok('system prompt 注入 persona', sys1.includes('政府事务文书润色专家'), sys1.slice(0, 80));
  ok('system prompt 注入 constraints', sys1.includes('不得新增事实'), '');
  ok('system prompt 注入语气标签（正式书面）', sys1.includes('正式书面'), '');
  ok('system prompt 要求仅返回润色文本', sys1.includes('不要添加任何解释'), '');

  // 显式 role 覆盖 scene
  const p2 = await req('POST', '/ai/polish', {
    token: adminTok,
    body: { text: '你好', scene: 'feedback', role: 'e2e_apply_reason', tone: 'warm' },
  });
  const sys2 = captured[captured.length - 1]?.sys ?? '';
  ok('显式 role 覆盖 scene（role 键生效）', p2.data?.role === 'e2e_apply_reason', p2.data?.role);
  ok('tone=warm 覆盖角色默认语气', sys2.includes('温和有礼'), sys2.slice(-60));

  // 无命中场景 → 通用 prompt
  const p3 = await req('POST', '/ai/polish', { token: userTok, body: { text: '反馈内容示例', scene: 'feedback' } });
  const sys3 = captured[captured.length - 1]?.sys ?? '';
  ok('无命中场景走通用润色 prompt', sys3.includes('你是文本润色助手'), sys3.slice(0, 40));
  ok('无命中场景 role 缺省', p3.data?.role === undefined || p3.data?.role === null, p3.data?.role);

  // 多语种保持
  const p4 = await req('POST', '/ai/polish', { token: userTok, body: { text: 'ئىلتىماس قىلىش', scene: 'message', lang: 'ug' } });
  ok('维语文本可润色（语种保持由 prompt 约束）', p4.status === 200 || p4.status === 201, p4.status);

  /* ── 6.5 输出纯净契约（回填前净化，仅返回改写后正文）── */
  console.log('\n── 6.5 润色输出净化 ──');
  ok('system prompt 含「不新增、不删减、不推断」信息范围约束', sys1.includes('不新增、不删减、不推断'));
  ok('system prompt 含「严禁输出任何标题」纯净契约', sys1.includes('严禁输出任何标题') && sys1.includes('额外格式标记'));
  ok('system prompt 声明输出规则为最高优先级（覆盖角色设定）', sys1.includes('最高优先级'));

  const dTitle = await req('POST', '/ai/polish', {
    token: userTok,
    body: { text: '[CASE:DIRTY_TITLE]', scene: 'apply_reason' },
  });
  ok('上游「加粗标题 + 尾部寒暄」→ 接口仅返回正文', dTitle.data?.text === BODY, dTitle.data?.text);

  const dSection = await req('POST', '/ai/polish', {
    token: userTok,
    body: { text: '[CASE:DIRTY_SECTION]', scene: 'apply_reason' },
  });
  ok('上游「原文→润色后」分节 → 接口仅返回润色正文', dSection.data?.text === BODY, dSection.data?.text);

  const dEmpty = await req('POST', '/ai/polish', {
    token: userTok,
    body: { text: '[CASE:DIRTY_EMPTY]', scene: 'apply_reason' },
  });
  ok(
    '净化后为空 → 502 且拒绝回填（原文保持不变）',
    dEmpty.status === 502 && dEmpty.data?.code === 'AI_UPSTREAM_EMPTY_AFTER_CLEAN',
    dEmpty,
  );

  /* ── 7. 参数与权限 ── */
  console.log('\n── 7. 参数校验与权限边界 ──');
  const empty = await req('POST', '/ai/polish', { token: userTok, body: { text: '' } });
  ok('空文本 → 400（DTO 拦截）', empty.status === 400, empty.status);

  const longText = 'x'.repeat(8001);
  const tooLong = await req('POST', '/ai/polish', { token: userTok, body: { text: longText } });
  ok('超 8000 字 → 400', tooLong.status === 400, tooLong.status);

  const noRoleProvider = await req('GET', '/admin/ai-providers', { token: userTok });
  ok('USER 访问 provider 列表 → 403', noRoleProvider.status === 403, noRoleProvider.status);
  const userCreate = await req('POST', '/admin/ai-providers', {
    token: userTok,
    body: { name: 'x', vendor: 'custom', baseUrl: 'http://x', model: 'm' },
  });
  ok('USER 新建 provider → 403', userCreate.status === 403, userCreate.status);
  const userRole = await req('POST', '/admin/ai-roles', {
    token: userTok,
    body: { key: 'x', name: 'x', scene: 'x', persona: 'x' },
  });
  ok('USER 新建渲染角色 → 403', userRole.status === 403, userRole.status);

  /* ── 8. 上游异常可观测 ── */
  console.log('\n── 8. 上游异常可观测 ──');
  const badProv = await req('POST', '/admin/ai-providers', {
    token: adminTok,
    body: { name: 'E2E 坏上游', vendor: 'custom', baseUrl: `http://127.0.0.1:${MOCK_PORT}/nope`, model: 'm', isDefault: false },
  });
  created.providerId2 = badProv.data?.id ?? null;
  const badTest = await req('POST', `/admin/ai-providers/${created.providerId2}/test`, { token: adminTok });
  ok('坏上游 test → ok:false 且带 error', badTest.data?.ok === false && !!badTest.data?.error, badTest.data);
}

async function cleanup() {
  try {
    const adminTok = await login(ADMIN);
    for (const id of [created.providerId, created.providerId2]) {
      if (id) await req('DELETE', `/admin/ai-providers/${id}`, { token: adminTok });
    }
    if (created.roleId) await req('DELETE', `/admin/ai-roles/${created.roleId}`, { token: adminTok });
    const left = await req('GET', '/admin/ai-providers', { token: adminTok });
    const leftRoles = await req('GET', '/admin/ai-roles', { token: adminTok });
    const cfg = await req('GET', '/ai/config', { token: adminTok });
    console.log('\n── 清理 ──');
    ok('已删除本脚本创建的 provider', !left.data?.some?.((p) => p.name?.startsWith('E2E ')), left.data?.map?.((p) => p.name));
    ok('已删除本脚本创建的渲染角色', !leftRoles.data?.some?.((r) => r.key === 'e2e_apply_reason'), leftRoles.data?.map?.((r) => r.key));
    const anyEnabled = (left.data ?? []).some((p) => p.isDefault);
    ok(
      'globalEnabled 与是否存在启用（isDefault=true）记录一致（全关则 false）',
      cfg.data?.globalEnabled === anyEnabled,
      { globalEnabled: cfg.data?.globalEnabled, enabled: (left.data ?? []).filter((p) => p.isDefault).map((p) => p.name) },
    );
    // 恢复基线默认项（断言已基于删除后状态完成，恢复不影响上面的校验）
    if (created.restoreDefaultId) {
      await req('PATCH', `/admin/ai-providers/${created.restoreDefaultId}`, {
        token: adminTok,
        body: { isDefault: true },
      });
      console.log('  ↩️ 已恢复基线默认 provider（isDefault=true）');
    }
  } catch (e) {
    console.log('  ⚠️ 清理异常：', e instanceof Error ? e.message : e);
  } finally {
    mock.close();
  }
}

main()
  .catch((e) => {
    fail += 1;
    console.error('\n💥 脚本异常：', e instanceof Error ? e.stack || e.message : e);
  })
  .finally(async () => {
    await cleanup();
    console.log(`\n════════ 结果：PASS ${pass} / FAIL ${fail} ════════\n`);
    process.exit(fail === 0 ? 0 : 1);
  });
