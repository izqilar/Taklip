#!/usr/bin/env node
/**
 * 「申请内容」板块字段真源验收 —— 覆盖四条链路 + 空值场景。
 *
 * 直接以 TypeScript 编译器转译 packages/qualification/src 下两个纯 TS 模块
 * （apply-content.ts 依赖 region.ts），不依赖 Vite / 浏览器，验证字段集合
 * 是否按「申请类型 × 申请层次」动态派生、值是否来自申请单、空值是否稳定占位。
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(path.join(ROOT, 'apps/server/package.json'));
const ts = require('typescript');

/** 把一个纯 TS 模块转译成 CJS 并执行，deps 给出相对依赖 */
function loadTs(rel, deps = {}) {
  const js = ts.transpileModule(fs.readFileSync(path.join(ROOT, rel), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
  }).outputText;
  const mod = { exports: {} };
  const req = (id) => (id in deps ? deps[id] : require(id));
  new Function('module', 'exports', 'require', js)(mod, mod.exports, req);
  return mod.exports;
}

const region = loadTs('packages/qualification/src/region.ts');
const { buildApplyContentFields } = loadTs('packages/qualification/src/apply-content.ts', {
  './region': region,
});

let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};

const REGION = '新疆维吾尔自治区 / 昌吉回族自治州 / 昌吉市';
const REASON = '擅长主持人，婚礼策划，婚庆摄影';
const base = {
  orgName: '阿迪力',
  regionLabel: REGION,
  reason: REASON,
  serviceScopes: ['DESIGN', 'PHOTO'],
  scopeLabel: (v) => ({ DESIGN: '设计', PHOTO: '摄影', VENUE: '场地' }[v] ?? v),
};
const keysOf = (fields) => fields.map((f) => f.key).join(',');
const valOf = (fields, key) => fields.find((f) => f.key === key)?.value;

/* ── A. JOIN × PROVIDER（附件示例：Matao JA-20261105-9DM7） ── */
const joinProvider = buildApplyContentFields({ ...base, kind: 'JOIN', layer: 'PROVIDER' });
check('A1 JOIN×服务商 字段顺序', keysOf(joinProvider) === 'mode,layer,target,region,reason', keysOf(joinProvider));
check('A2 申请类型=加入', valOf(joinProvider, 'mode') === '加入');
check('A3 申请层次=服务商', valOf(joinProvider, 'layer') === '服务商');
check('A4 归属团队标签与表单更名一致', joinProvider.find((f) => f.key === 'target')?.label === '归属团队');
check('A5 归属团队值=团队·层次·区域短名', valOf(joinProvider, 'target') === '阿迪力 · 服务商 · 昌吉', valOf(joinProvider, 'target'));
check('A6 所属区域=完整行政链', valOf(joinProvider, 'region') === REGION);
check('A7 申请说明=表单落库值', valOf(joinProvider, 'reason') === REASON);
check('A8 JOIN 不显示服务类型', !joinProvider.some((f) => f.key === 'scope'));
check('A9 字段无重复', new Set(joinProvider.map((f) => f.key)).size === joinProvider.length);

/* ── B. JOIN × AGENT（加入代理商团队） ── */
const joinAgent = buildApplyContentFields({ ...base, kind: 'JOIN', layer: 'AGENT' });
check('B1 JOIN×代理商 字段顺序', keysOf(joinAgent) === 'mode,layer,target,region,reason', keysOf(joinAgent));
check('B2 申请层次=代理商', valOf(joinAgent, 'layer') === '代理商');
check('B3 归属团队值含代理商', valOf(joinAgent, 'target') === '阿迪力 · 代理商 · 昌吉', valOf(joinAgent, 'target'));

/* ── C. SETTLE × PROVIDER（入驻服务商） ── */
const settleProvider = buildApplyContentFields({ ...base, kind: 'SETTLE', layer: 'PROVIDER' });
check('C1 入驻服务商 字段顺序', keysOf(settleProvider) === 'mode,layer,region,scope,reason', keysOf(settleProvider));
check('C2 申请类型=入驻', valOf(settleProvider, 'mode') === '入驻');
check('C3 不显示归属团队', !settleProvider.some((f) => f.key === 'target'));
check('C4 服务类型按枚举文案映射', valOf(settleProvider, 'scope') === '设计 / 摄影', valOf(settleProvider, 'scope'));

/* ── D. SETTLE × AGENT（入驻代理商） ── */
const settleAgent = buildApplyContentFields({ ...base, kind: 'SETTLE', layer: 'AGENT' });
check('D1 入驻代理商 字段顺序', keysOf(settleAgent) === 'mode,layer,region,reason', keysOf(settleAgent));
check('D2 不显示归属团队 / 服务类型', !settleAgent.some((f) => f.key === 'target' || f.key === 'scope'));

/* ── E. 空值 / 边界：字段数量不变、占位稳定、无 undefined ── */
const empty = buildApplyContentFields({
  kind: 'JOIN',
  layer: 'PROVIDER',
  orgName: '',
  regionLabel: null,
  reason: '',
  serviceScopes: [],
});
check('E1 空值场景字段数仍为 5', empty.length === 5, `len=${empty.length}`);
check('E2 所属区域占位', valOf(empty, 'region') === '—' && empty.find((f) => f.key === 'region')?.empty === true);
check('E3 申请说明占位', valOf(empty, 'reason') === '—' && empty.find((f) => f.key === 'reason')?.empty === true);
check('E4 归属团队空值不产生悬空分隔符', valOf(empty, 'target') === '服务商', valOf(empty, 'target'));
const allText = [...joinProvider, ...joinAgent, ...settleProvider, ...settleAgent, ...empty]
  .map((f) => `${f.label}: ${f.value}`)
  .join(' | ');
check('E5 文案无 undefined / null / [object Object]', !/undefined|null|\[object Object\]/.test(allText));
check('E6 无空标签 / 空值', [...empty].every((f) => f.label && f.value));

/* ── F. 宿主 i18n / 值覆盖 ── */
const localized = buildApplyContentFields({
  ...base,
  kind: 'JOIN',
  layer: 'PROVIDER',
  tr: (k, fb) => ({ 'target.label': 'Team', 'mode.join': 'Join' }[k] ?? fb),
  targetText: '自定义团队',
  emptyText: 'N/A',
  reason: null,
});
check('F1 宿主 i18n 标签生效', localized.find((f) => f.key === 'target')?.label === 'Team');
check('F2 枚举文案走 i18n', valOf(localized, 'mode') === 'Join');
check('F3 targetText 覆盖生效', valOf(localized, 'target') === '自定义团队');
check('F4 自定义占位符生效', valOf(localized, 'reason') === 'N/A');

console.log(`\nRESULT ${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
