/**
 * OCR provider 工厂安全断言（无需启动服务，但需要 apps/server/dist 已构建）。
 *
 * 运行：node scripts/_ocr_provider_guard_check.mjs
 *
 * 覆盖注册链路「材料校验 → 高风险功能解锁」的三条边界：
 *  1. 开发环境默认模拟适配器（simulated=true），E2E 可演练三态；
 *  2. 生产环境未配置真实 OCR ⇒ 启动期抛错，绝不静默回退模拟；
 *  3. 显式 aliyun 但凭证缺失 ⇒ 抛错；凭证齐全 ⇒ 真实 provider（simulated=false）且 AK/SK 已清洗。
 *  4. 静态断言模拟参数只由 simulated provider 接受（与 NODE_ENV 解耦）。
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'apps/server/dist/policy/ocr/ocr-provider.js');
const SERVICE = path.join(ROOT, 'apps/server/src/policy/identity-material.service.ts');

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  if (ok) {
    pass += 1;
    console.log(`  PASS ${name}${detail ? ' — ' + detail : ''}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name}${detail ? ' — ' + detail : ''}`);
  }
}

const PROBE = `
const { createRequire } = require('module');
const path = require('path');
const r = createRequire(path.resolve('apps/server/package.json'));
const m = r('./dist/policy/ocr/ocr-provider.js');
try {
  const p = m.resolveOcrProvider();
  console.log(JSON.stringify({ ok: true, name: p.name, simulated: p.simulated, ak: p.ak || null }));
} catch (e) {
  console.log(JSON.stringify({ ok: false, error: e.message }));
}
`;

function probe(overrides, remove = []) {
  const env = { ...process.env, ...overrides };
  for (const k of remove) delete env[k];
  const res = spawnSync(process.execPath, ['-e', PROBE], { cwd: ROOT, env, encoding: 'utf8' });
  const line = (res.stdout || '').trim().split('\n').pop();
  try {
    return JSON.parse(line);
  } catch {
    return { ok: false, error: (res.stderr || 'no output').slice(0, 160) };
  }
}

console.log('=== OCR provider 工厂安全断言 ===\n');
if (!fs.existsSync(DIST)) {
  console.error('缺少 apps/server/dist/policy/ocr/ocr-provider.js，请先 build:compiled');
  process.exit(1);
}

const dev = probe({}, ['NODE_ENV', 'IDENTITY_OCR_PROVIDER', 'ALIBABA_CLOUD_ACCESS_KEY_ID', 'ALIBABA_CLOUD_ACCESS_KEY_SECRET']);
check('开发环境默认模拟适配器', dev.ok && dev.name === 'dev-simulated' && dev.simulated === true, dev.name);

const prodNoProvider = probe({ NODE_ENV: 'production' }, ['IDENTITY_OCR_PROVIDER']);
check('生产未配置 provider ⇒ 启动期拒绝', prodNoProvider.ok === false && /模拟 OCR/.test(prodNoProvider.error || ''), prodNoProvider.error?.slice(0, 50));

const prodAliyunNoCreds = probe({ NODE_ENV: 'production', IDENTITY_OCR_PROVIDER: 'aliyun' },
  ['ALIBABA_CLOUD_ACCESS_KEY_ID', 'ALIBABA_CLOUD_ACCESS_KEY_SECRET']);
check('显式 aliyun 但凭证缺失 ⇒ 拒绝且不回退模拟',
  prodAliyunNoCreds.ok === false && /ACCESS_KEY/.test(prodAliyunNoCreds.error || ''), prodAliyunNoCreds.error?.slice(0, 50));

const prodAliyun = probe({
  NODE_ENV: 'production',
  IDENTITY_OCR_PROVIDER: 'aliyun',
  ALIBABA_CLOUD_ACCESS_KEY_ID: ' <LTAI5tTESTKEY> ',
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: ' <SECRET-TEST> ',
});
check('凭证齐全 ⇒ 真实 provider 且 simulated=false',
  prodAliyun.ok && prodAliyun.name === 'aliyun-ocr' && prodAliyun.simulated === false, prodAliyun.name);
check('AK/SK 尖括号与空白已清洗', prodAliyun.ak === 'LTAI5tTESTKEY', prodAliyun.ak);

const serviceSrc = fs.readFileSync(SERVICE, 'utf8');
check('sample / recognized 由 simulated provider 收口（不再依赖 NODE_ENV）',
  /const simulated = this\.ocr\.simulated/.test(serviceSrc) &&
  /sample:\s*simulated \? dto\.sample : undefined/.test(serviceSrc) &&
  /recognized:\s*simulated \? dto\.recognized : undefined/.test(serviceSrc));

console.log(`\n结果：PASS ${pass} / FAIL ${fail}`);
process.exit(fail ? 1 : 0);
