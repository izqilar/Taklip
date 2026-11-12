#!/usr/bin/env node
/**
 * 镜像单标题多语言渲染校验（Phase 6 静态侧）
 * ─────────────────────────────────────────────────────────────
 * 目的：UI 真机只跑 zh / en 两条链路，其余四语种（kk-CN / ky-CN / ug / uz-CN）靠本脚本兜住：
 *   ① 12 份 locale（admin|web × 6 语言）里 `flow.mirror.title.*` 五类模板齐全；
 *   ② 按 `{{amount}} / {{who}} / {{code}}` 插值后**不留占位符**，且参数值确实出现在结果里；
 *   ③ 各语言渲染结果互不相同（排除「复制了中文/英文」的伪翻译）；
 *   ④ 中文结果包含货币符号与两位小数，英文以 Agent/Provider 开头（语义可读性底线）。
 *
 * 只读文件，不触库、不改值。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LANGS = ['zh-CN', 'en', 'kk-CN', 'ky-CN', 'ug', 'uz-CN'];
const APPS = ['admin', 'web'];
const TITLES = ['withdrawalAgent', 'withdrawalProvider', 'recruit', 'roleUpgrade', 'teamJoin'];
const SAMPLE = { amount: '1280.50', who: '张三 13800001234', code: 'QA-2026-0001' };
/** 每个 key 唯一合法的插值参数（与 flow-core 的模板约定一致） */
const PARAM_OF = {
  withdrawalAgent: 'amount',
  withdrawalProvider: 'amount',
  recruit: 'who',
  roleUpgrade: 'code',
  teamJoin: 'code',
};

let pass = 0;
const fails = [];
const ok = (cond, label, detail = '') => {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${label}`);
  } else {
    fails.push(`${label}${detail ? ' — ' + detail : ''}`);
    console.log(`  ✗ ${label}${detail ? ' — ' + detail : ''}`);
  }
};

/** 极简 i18next 兼容插值：把 {{k}} 替换成 params[k] */
function render(tpl, params) {
  return tpl.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in params ? params[k] : m));
}

const rendered = {};

for (const app of APPS) {
  for (const lang of LANGS) {
    const file = path.join(ROOT, 'apps', app, 'src', 'i18n', 'locales', lang, 'common.json');
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const mirror = data?.flow?.mirror;
    const label = `${app}/${lang}`;
    if (!mirror?.title) {
      ok(false, `${label} 存在 flow.mirror.title 段`);
      continue;
    }
    for (const key of TITLES) {
      const tpl = mirror.title[key];
      if (typeof tpl !== 'string' || !tpl.trim()) {
        ok(false, `${label} title.${key} 非空`);
        continue;
      }
      const out = render(tpl, SAMPLE);
      const hasPlaceholder = /\{\{|\}\}/.test(out);
      // 参数必须真的出现在结果里（防「模板写了参数但渲染时被丢弃」）
      const paramUsed = out.includes(SAMPLE[PARAM_OF[key]]);
      ok(!hasPlaceholder, `${label} title.${key} 插值后无占位符`, out);
      ok(paramUsed, `${label} title.${key} 确实使用了参数 ${PARAM_OF[key]}`, out);
      rendered[`${lang}.${key}`] = out;
    }
  }
}

// ③ 语言间互异（同 key 下六语种结果至少 4 种不同写法，防止「复制粘贴没有翻译」）
for (const key of TITLES) {
  const values = LANGS.map((l) => rendered[`${l}.${key}`]).filter(Boolean);
  ok(new Set(values).size >= 4, `title.${key} 六语种渲染结果互异（去重 ${new Set(values).size}/6）`);
}

// ④ 语义底线
ok(/¥\d+\.\d{2}/.test(rendered['zh-CN.withdrawalAgent'] ?? ''), '中文提现标题含 ¥ 与两位小数', rendered['zh-CN.withdrawalAgent']);
ok(/^Agent withdrawal review/.test(rendered['en.withdrawalAgent'] ?? ''), 'en 提现标题以 Agent withdrawal review 开头', rendered['en.withdrawalAgent']);
ok(/^Provider withdrawal review/.test(rendered['en.withdrawalProvider'] ?? ''), 'en 服务商提现标题以 Provider withdrawal review 开头', rendered['en.withdrawalProvider']);
ok((rendered['zh-CN.recruit'] ?? '').startsWith('招商意向'), '中文招商标题以「招商意向」开头', rendered['zh-CN.recruit']);

console.log(`\n静态渲染校验：通过 ${pass}，失败 ${fails.length}`);
if (fails.length) {
  fails.forEach((f) => console.log('  - ' + f));
  process.exitCode = 1;
}
