#!/usr/bin/env node
/**
 * 修正 deleteToRecycleConfirm 键位（2026-10-23）：
 * _recycle_i18n_insert.cjs 误将其插入 guest.batch 内（batch 块收尾前），
 * 前端引用路径为 common:guest.deleteToRecycleConfirm（guest 直属子键）。
 * 同时把 pairDelete 块（插入时子项为 2 空格缩进）重排为 6 空格缩进。
 * 字节级操作保 CRLF。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const KEY = 'deleteToRecycleConfirm';

function matchBrace(s, openIdx) {
  let depth = 0;
  for (let k = openIdx; k < s.length; k++) {
    if (s[k] === '{') depth++;
    else if (s[k] === '}') {
      depth--;
      if (depth === 0) return k;
    }
  }
  throw new Error('unbalanced braces from ' + openIdx);
}

function fix(file) {
  const p = path.join(ROOT, file);
  const before = fs.readFileSync(p, 'utf8');
  let s = before;

  const gi = s.indexOf('"guest": {');
  if (gi < 0) throw new Error(file + ': guest block not found');
  const bi = s.indexOf('"batch": {', gi);
  if (bi < 0) throw new Error(file + ': guest.batch block not found');
  const bend = matchBrace(s, bi); // batch 块收尾 '}' 下标

  // 步骤 1（幂等）：键若仍在 batch 内则移动到 guest 直属子键位
  const keyRe = new RegExp(',\\r\\n    "' + KEY + '": "((?:[^"\\\\]|\\\\.)*)"');
  const m = s.slice(bi, bend).match(keyRe);
  if (m) {
    const value = m[1];
    const segStart = bi + m.index;
    const segEnd = segStart + m[0].length;
    s = s.slice(0, segStart) + s.slice(segEnd);
    // 删除段落后 batch 收尾下标左移，必须重新定位
    const gi2 = s.indexOf('"guest": {');
    const bi2 = s.indexOf('"batch": {', gi2);
    const bend2 = matchBrace(s, bi2);
    // 插在 batch 收尾之后（guest 直属子键位）：
    //  - 若 batch 后还有同级键，rest 自带 ',' 作分隔；
    //  - 若 batch 是 guest 最后一项，rest 为 guest 收尾，无需逗号。
    // 两种情况都不应补尾随逗号（补了会在 '}' 前产生非法尾逗号）。
    s = s.slice(0, bend2 + 1) + ',\r\n    "' + KEY + '": "' + value + '"' + s.slice(bend2 + 1);
  }

  // 步骤 2（幂等）：重排 pairDelete 块缩进——子项/收尾统一 6 空格；
  // 前置分隔逗号行并回上一行行尾（'"...",\r\n      "pairDelete": {'）
  const pi = s.indexOf('"pairDelete": {');
  if (pi < 0) throw new Error(file + ': pairDelete block not found');
  const pend = matchBrace(s, pi);
  let block = s.slice(pi, pend + 1)
    .replace(/\r\n  ("(?:[^"\\]|\\.)*":)/g, '\r\n      $1') // 子项 2→6 空格
    .replace(/\r\n( *)\}$/, '\r\n      }'); // 收尾（0 或 2 空格）→6 空格
  const pre = s.slice(0, pi).replace(/"\r\n      ,\r\n      $/, '",\r\n      ');
  s = pre + block + s.slice(pend + 1);

  JSON.parse(s);
  const bare = (s.match(/(?<!\r)\n/g) || []).length;
  if (bare !== 0) throw new Error(file + ': introduced bare LF (' + bare + ')');
  const j = JSON.parse(s);
  if (!j.guest || !j.guest[KEY]) throw new Error(file + ': key not at guest level after fix');
  if (j.guest.batch && j.guest.batch[KEY]) throw new Error(file + ': key still inside batch after fix');
  fs.writeFileSync(p, s);
  console.log(`✔ ${file}  moved ${KEY} -> guest level`);
}

fix('apps/web/src/i18n/locales/zh-CN/common.json');
fix('apps/web/src/i18n/locales/en/common.json');
console.log('✅ 键位修正完成');
