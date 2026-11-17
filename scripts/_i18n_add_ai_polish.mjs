/**
 * 幂等向 web 6 语言 common.json 追加 common:aiPolish.* 五键。
 * 约束（沿用项目铁律）：
 *  - 保留原文件行尾（CRLF）与既有缩进，绝不整文件重写；
 *  - 插入后必须 JSON.parse 通过；
 *  - 已存在 aiPolish 则跳过（幂等）。
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'D:/MyWorkBuddy/2026-08-10-22-39-56/apps/web/src/i18n/locales';
const LOCALES = ['zh-CN', 'en', 'ug', 'kk-CN', 'ky-CN', 'uz-CN'];

const BLOCK = {
  'zh-CN': {
    polish: 'AI 润色',
    polishing: '润色中…',
    revert: '撤回润色',
    error: '润色失败',
    emptyText: '请先输入内容',
  },
  en: {
    polish: 'AI Polish',
    polishing: 'Polishing…',
    revert: 'Undo polish',
    error: 'Polishing failed',
    emptyText: 'Please enter some text first',
  },
  ug: {
    polish: 'AI بىلەن سۈزۈكلەشتۈرۈش',
    polishing: 'سۈزۈكلەشتۈرۈلۈۋاتىدۇ…',
    revert: 'سۈزۈكلەشتۈرۈشنى ۋاز كېچىش',
    error: 'سۈزۈكلەشتۈرۈش مەغلۇپ بولدى',
    emptyText: 'ئاۋۋال مەزمۇن كىرگۈزۈڭ',
  },
  'kk-CN': {
    polish: 'AI арқылы өңдеу',
    polishing: 'Өңделуде…',
    revert: 'Өңдеуді қайтару',
    error: 'Өңдеу сәтсіз аяқталды',
    emptyText: 'Алдымен мазмұн енгізіңіз',
  },
  'ky-CN': {
    polish: 'AI менен иштетүү',
    polishing: 'Иштетилүүдө…',
    revert: 'Иштетүүнү кайтаруу',
    error: 'Иштетүү ийгиликсиз болду',
    emptyText: 'Алгач мазмун киргизиңиз',
  },
  'uz-CN': {
    polish: 'AI билан сайқаллаш',
    polishing: 'Сайқалланмоқда…',
    revert: 'Сайқаллашни бекор қилиш',
    error: 'Сайқаллаш муваффақиятсиз бўлди',
    emptyText: 'Аввал матн киритинг',
  },
};

let added = 0;
let skipped = 0;
for (const loc of LOCALES) {
  const file = path.join(ROOT, loc, 'common.json');
  let raw = fs.readFileSync(file, 'utf8');
  const bom = raw.charCodeAt(0) === 0xfeff;
  if (bom) raw = raw.slice(1);

  const obj = JSON.parse(raw); // 先验证原文件合法
  if (obj.aiPolish && typeof obj.aiPolish === 'object') {
    console.log(`SKIP (exists): ${loc}`);
    skipped++;
    continue;
  }

  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const vals = BLOCK[loc];
  const entries = Object.entries(vals);
  const keyLines = entries
    .map(([k, v], i) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)}${i < entries.length - 1 ? ',' : ''}`)
    .join(eol);
  const insert = `  "aiPolish": {${eol}${keyLines}${eol}  },`;

  const braceIdx = raw.indexOf('{');
  if (braceIdx < 0) throw new Error(`no opening brace: ${file}`);
  let rest = raw.slice(braceIdx + 1);
  // 去掉 '{' 后紧跟的一个行尾（可能夹空格），避免多出空行
  const leadMatch = rest.match(new RegExp(`^[ \\t]*${eol === '\r\n' ? '\\r\\n' : '\\n'}`));
  if (leadMatch) rest = rest.slice(leadMatch[0].length);

  const out = raw.slice(0, braceIdx + 1) + eol + insert + eol + rest;
  JSON.parse(out); // 验证结果合法
  fs.writeFileSync(file, (bom ? '\ufeff' : '') + out, 'utf8');
  console.log(`ADDED: ${loc} (eol=${eol === '\r\n' ? 'CRLF' : 'LF'})`);
  added++;
}

console.log(`\nDONE added=${added} skipped=${skipped}`);
