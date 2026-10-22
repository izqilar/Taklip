/**
 * _from_circle_i18n_add.cjs（2026-10-23）
 * 为「从社交圈创建名单」弹窗补两个 i18n 键：cancel（取消按钮）、removeField（标签 × 的 aria-label）。
 * 字节级插入保 CRLF（i18n JSON 为 CRLF，整文件重写会转 LF 导致 diff 暴涨）。
 * 幂等：JSON 解析后若 guest.fromCircle 已含两键则跳过。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

const PAIRS = [
  {
    file: 'apps/web/src/i18n/locales/zh-CN/common.json',
    values: { cancel: '取消', removeField: '移除字段 {{field}}' },
  },
  {
    file: 'apps/web/src/i18n/locales/en/common.json',
    values: { cancel: 'Cancel', removeField: 'Remove field {{field}}' },
  },
];

function matchBrace(s, openIdx) {
  let depth = 0;
  for (let k = openIdx; k < s.length; k++) {
    if (s[k] === '{') depth++;
    else if (s[k] === '}') {
      depth--;
      if (depth === 0) return k;
    }
  }
  throw new Error('unbalanced braces');
}

function process({ file, values }) {
  const p = path.join(ROOT, file);
  const s = fs.readFileSync(p, 'utf8');

  // 幂等检查
  const parsed = JSON.parse(s);
  const fc = parsed.guest && parsed.guest.fromCircle;
  if (!fc) throw new Error(file + ': guest.fromCircle not found');
  const need = Object.keys(values).filter((k) => !fc[k]);
  if (need.length === 0) {
    console.log('✔ (skip, already present)', file);
    return;
  }

  const gi = s.indexOf('"guest": {');
  if (gi < 0) throw new Error(file + ': guest block not found');
  const fi = s.indexOf('"fromCircle": {', gi);
  if (fi < 0) throw new Error(file + ': fromCircle block not found');
  const fend = matchBrace(s, fi);
  const block = s.slice(fi, fend);

  // 以 "create" 键行作锚点（其为 fromCircle 末键），取该行缩进
  const anchorRe = /(\r\n)([ ]+)"create": "(?:[^"\\]|\\.)*"/;
  const am = block.match(anchorRe);
  if (!am) throw new Error(file + ': create key anchor not found');
  const indent = am[2];

  const insert =
    need
      .map((k) => ',' + am[1] + indent + '"' + k + '": "' + values[k] + '"')
      .join('') + '';

  const atInBlock = am.index + am[0].length;
  const out =
    s.slice(0, fi) +
    block.slice(0, atInBlock) +
    insert +
    block.slice(atInBlock) +
    s.slice(fend);

  // 校验
  const j2 = JSON.parse(out);
  const bare = (out.match(/(?<!\r)\n/g) || []).length;
  if (bare > 0) throw new Error(file + ': bare LF introduced (' + bare + ')');
  for (const k of Object.keys(values)) {
    if (!j2.guest.fromCircle[k]) throw new Error(file + ': key missing after write: ' + k);
  }
  fs.writeFileSync(p, out, 'utf8');
  console.log('✔ inserted', need.join('/'), '->', file);
}

for (const pair of PAIRS) process(pair);
console.log('done');
