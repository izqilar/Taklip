#!/usr/bin/env node
/**
 * P0 · 字段命名守卫（可重复执行）
 * 依据《字段架构重构-标准化落地开发规范.md》§3.5 禁用词表 + §3.2 词法硬约束。
 *
 * 断言三件事：
 *   1. GUEST_FIELD_DEFS（源码真值）首列必须是 guest_name 且 required=true；
 *      wechat / qq 两个标准键已登记。
 *   2. KEY_RE / TOKEN_RE 两道词法闸门仍在其源码位置存在（防被顺手删掉）。
 *   3. 源码树中不得出现禁用键的**字面量形式**（ quoted 形式，避免误伤自然语言）。
 *
 * 退出码：0 = 全部通过；1 = 有断言失败（附定位）。
 *
 * 用法：node scripts/_field_naming_guard.cjs
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

/** 扫描范围：只扫源码，排除迁移/历史脚本/产物 */
const SCAN_DIRS = [
  'apps/server/src',
  'apps/admin/src',
  'apps/web/src',
  'packages/core/src',
  'packages/editor/src',
  'packages/render/src',
  'packages/ui/src',
];

/** 禁用键的字面量形式（quoted），命中即失败 */
const FORBIDDEN_LITERALS = [
  // 2026-10-17 已统一的 12 个婚礼嘉宾歧义键 → husband_name / wife_name
  "'Gentleman'", '"Gentleman"',
  "'Gentlewoman'", '"Gentlewoman"',
  "'gentleman'", '"gentleman"',
  "'gentlewoman'", '"gentlewoman"',
  "'guest_husband'", '"guest_husband"',
  "'guest_wife'", '"guest_wife"',
  "'ext_husband'", '"ext_husband"',
  "'ext_wife'", '"ext_wife"',
  "'d_h'", '"d_h"',
  "'d_w'", '"d_w"',
  "'Male'", '"Male"',
  "'Female'", '"Female"',
  // 拆分后废弃的合称常量 → groom_name + bride_name
  "'couple_names'", '"couple_names"',
  // 微信昵称误写
  "'nick_name'", '"nick_name"',
  // 金额误写（须 xxxCents Int 分）
  "'gift_amount'", '"gift_amount"',
  // 第二套称谓渲染键
  "'member_title'", '"member_title"',
  // 时间列 *_time（须 xxxAt）
  "'create_time'", '"create_time"',
  "'join_time'", '"join_time"',
  "'send_time'", '"send_time"',
  "'first_view_time'", '"first_view_time"',
  "'register_time'", '"register_time"',
  "'view_status'", '"view_status"',
  "'subscribe_status'", '"subscribe_status"',
  "'send_status'", '"send_status"',
];

const EXT_RE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
/** 已知历史债务白名单：迁移 SQL、治理期脚本与单测夹具允许出现旧键（回归覆盖用） */
const ALLOW_PATH_RE = /(^|\/)(migrations|prisma\/seed.*|scripts\/_key_audit\.cjs|scripts\/_e2e_key_unify\.cjs|scripts\/_backup_20261017)(\/|\\|$)|\.test\.tsx?$/;

let failures = 0;
const fail = (msg) => { failures += 1; console.error('  [FAIL] ' + msg); };
const pass = (msg) => console.log('  [ ok ] ' + msg);

function walk(dir, out) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name === 'dist' || e.name === '.git') continue;
      walk(p, out);
    } else if (EXT_RE.test(e.name)) {
      out.push(p);
    }
  }
  return out;
}

/* ── 断言 1：GUEST_FIELD_DEFS 不变量 ─────────────────────────── */
console.log('\n[1] GUEST_FIELD_DEFS 字段不变量');
const guestFieldsSrc = fs.readFileSync(
  path.join(ROOT, 'packages/core/src/guest-fields.ts'), 'utf8',
);
const keyRe = /\{\s*key:\s*'([a-z0-9_]+)'[^}]*?required:\s*(true|false)/gs;
const defs = [];
let m;
while ((m = keyRe.exec(guestFieldsSrc)) !== null) defs.push({ key: m[1], required: m[2] === 'true' });

if (defs.length === 0) {
  fail('未能从 guest-fields.ts 解析出字段定义（正则失配？）');
} else {
  if (defs[0].key !== 'guest_name') {
    fail(`首列必须是 guest_name，实际为 ${defs[0].key}`);
  } else if (!defs[0].required) {
    fail('guest_name 必须 required=true（非婚礼名单必填）');
  } else {
    pass(`首列 guest_name 且 required=true（共 ${defs.length} 键）`);
  }
  for (const k of ['wechat', 'qq']) {
    if (defs.some((d) => d.key === k)) pass(`标准键 ${k} 已登记`);
    else fail(`标准键 ${k} 未登记（社交圈扩展联系方式）`);
  }
  // 婚礼嘉宾键 husband_name / wife_name：**不在** GUEST_FIELD_DEFS（标准模板首列是 guest_name），
  // 而是经婚礼模板 columnDefs 使用、由 GUEST_FIELD_KEY_ALIASES 归一化承接。
  for (const k of ['husband_name', 'wife_name']) {
    if (defs.some((d) => d.key === k)) fail(`${k} 不应进入 GUEST_FIELD_DEFS（会破坏首列 guest_name 不变量）`);
    else if (guestFieldsSrc.includes(`'${k}'`)) pass(`婚礼嘉宾键 ${k} 经别名表/模板承接（未混入标准字段）`);
    else fail(`婚礼嘉宾键 ${k} 未在 guest-fields.ts 出现`);
  }
  // 12 个历史歧义键必须仍在只读兜底表内（防回归：读时兼容不能丢）。
  // 注意：别名表里旧键是**无引号标识符**形式（`Gentleman: 'husband_name'`）。
  const legacyKeys = ['Gentleman', 'Gentlewoman', 'gentleman', 'gentlewoman', 'guest_husband',
    'guest_wife', 'ext_husband', 'ext_wife', 'd_h', 'd_w', 'Male', 'Female'];
  const missing = legacyKeys.filter((k) => !guestFieldsSrc.includes(`${k}:`));
  if (missing.length === 0) pass('12 个历史歧义键读时兜底条目齐全');
  else fail(`历史歧义键读时兜底缺失：${missing.join(', ')}`);
}

/* ── 断言 2：词法硬闸门仍在位 ─────────────────────────────── */
console.log('\n[2] 词法硬闸门存在性');
const GATES = [
  ['KEY_RE', "const KEY_RE = /^[a-z][a-z0-9_]*$/;", 'packages/ui/src/TemplateFieldDesign.tsx'],
  ['TOKEN_RE', 'const TOKEN_RE = /\\{\\{\\s*([a-zA-Z_][a-zA-Z0-9_]*)\\s*\\}\\}/g;', 'packages/core/src/personalize.ts'],
];
for (const [name, literal, file] of GATES) {
  const p = path.join(ROOT, file);
  if (!fs.existsSync(p)) { fail(`${name} 所在文件缺失：${file}`); continue; }
  if (fs.readFileSync(p, 'utf8').includes(literal)) pass(`${name} 仍在 ${file}`);
  else fail(`${name} 与规范字面量不符或已被修改：${file}`);
}

/* ── 断言 3：禁用键字面量扫描 ─────────────────────────────── */
console.log('\n[3] 禁用键字面量扫描');
let scanned = 0;
let hits = 0;
for (const dir of SCAN_DIRS) {
  for (const file of walk(path.join(ROOT, dir), [])) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    if (ALLOW_PATH_RE.test(rel)) continue;
    scanned += 1;
    const text = fs.readFileSync(file, 'utf8');
    for (const lit of FORBIDDEN_LITERALS) {
      if (text.includes(lit)) {
        hits += 1;
        const line = text.slice(0, text.indexOf(lit)).split('\n').length;
        fail(`${rel}:${line} 出现禁用键 ${lit}`);
      }
    }
  }
}
if (hits === 0) pass(`扫描 ${scanned} 个源文件，无禁用键字面量`);

/* ── 结论 ─────────────────────────────────────────────── */
console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'}：${failures} 项断言失败\n`);
process.exit(failures === 0 ? 0 : 1);
