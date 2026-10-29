/**
 * 在 web common.json（zh-CN/en）的 userCenter.circle.share 块内，
 * 于 confirmShare 之后插入 closeBtn 键（缺陷 1 修复：确认共享后按钮文案变「关闭」）。
 * 字节级替换保 CRLF；幂等（已存在则跳过）。
 */
const fs = require('fs');
const path = require('path');

const files = [
  'apps/web/src/i18n/locales/zh-CN/common.json',
  'apps/web/src/i18n/locales/en/common.json',
];

for (const rel of files) {
  const p = path.join(__dirname, '..', rel);
  let buf = fs.readFileSync(p);
  const text = buf.toString('utf8');
  if (text.includes('"closeBtn"')) {
    console.log(rel, 'already has closeBtn, skip');
    continue;
  }
  // 锚点：share 块内的 confirmShare 行（该键在 share 块唯一）
  const m = text.match(/^([ \t]*)"confirmShare": "确认共享",(\r?\n)/m);
  if (!m) {
    console.error(rel, 'ANCHOR NOT FOUND');
    process.exitCode = 1;
    continue;
  }
  const indent = m[1];
  const eol = m[2];
  const insert = `${indent}"closeBtn": "关闭",${eol}`;
  const at = m.index + m[0].length;
  const out = text.slice(0, at) + insert + text.slice(at);
  fs.writeFileSync(p, out, 'utf8');
  // 校验 JSON 合法 + CRLF 未丢
  const after = fs.readFileSync(p, 'utf8');
  JSON.parse(after);
  const crlf = (after.match(/\r\n/g) || []).length;
  const loneLf = (after.match(/(?<!\r)\n/g) || []).length;
  console.log(rel, 'inserted closeBtn; crlf=', crlf, 'loneLf=', loneLf);
}
