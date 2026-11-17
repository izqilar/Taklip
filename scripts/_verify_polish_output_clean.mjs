/**
 * 「润色输出纯净契约」验收：cleanPolishedText 单元用例 + 源码接线静态断言。
 *
 * 覆盖：
 *   1) 正向净化：标题/引导语、代码块、成对引号/加粗、「原文→润色后」分节、
 *      尾部解释与寒暄、引用块、markdown 标题符、多轮组合包装 → 仅剩改写后正文；
 *   2) 负向保护：干净正文、mock 标记、正文中含「说明：」「希望…」「如有疑问…」、
 *      自带 markdown/引号、维文等一律原样保留（不误删用户原文信息）；
 *   3) 源码接线：ai.service.ts 已接入净化与空值拒绝、prompt 含信息范围契约、
 *      useAiPolish.ts 已拒绝空结果回填。
 *
 * 用法：node scripts/_verify_polish_output_clean.mjs
 * 前置：apps/server 已 nest build（脚本读取 dist/ai/polish-output.util.js 编译产物）
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const DIST = path.join(ROOT, 'apps/server/dist/ai/polish-output.util.js');

if (!fs.existsSync(DIST)) {
  console.error(`❌ 缺少编译产物 ${DIST}\n   请先在 apps/server 执行：rm -rf dist tsconfig.tsbuildinfo tsconfig.build.tsbuildinfo && nest build`);
  process.exit(1);
}
const { cleanPolishedText } = require(DIST);
if (typeof cleanPolishedText !== 'function') {
  console.error('❌ dist 产物未导出 cleanPolishedText');
  process.exit(1);
}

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

const BODY = '本人拟申请成为服务商，具备相关从业经验。';
const EN = 'I would like to apply as a service provider.';

/* ───────────── 1) 正向：脏输出 → 仅正文 ───────────── */
console.log('\n── 1. 正向净化（剥离一切非正文内容）──');
const dirtyCases = [
  ['加粗中文标题', `**润色后的文本：**\n\n${BODY}`, BODY],
  ['纯中文标题', `润色后的文本：\n${BODY}`, BODY],
  ['引导语标题', `以下是润色后的版本：\n\n${BODY}`, BODY],
  ['润色结果 + 说明', `润色结果：\n${BODY}\n\n说明：已将口语调整为书面语。`, BODY],
  ['润色如下', `润色如下：\n${BODY}`, BODY],
  ['markdown 代码块', '```markdown\n' + BODY + '\n```', BODY],
  ['波浪线代码块', '~~~\n' + BODY + '\n~~~', BODY],
  ['双引号包裹', `"${BODY}"`, BODY],
  ['中文书名号包裹', `「${BODY}」`, BODY],
  ['整段加粗包裹', `**${BODY}**`, BODY],
  ['英文引导语', `Here is the polished version:\n\n${EN}`, EN],
  ['英文标题', `Polished text:\n${EN}`, EN],
  ['英文寒暄前缀', `Sure, here's the revised text:\n\n${EN}`, EN],
  ['原文→润色后 分节', `原文：我想申请成为服务商。\n润色后：${BODY}`, BODY],
  ['润色后同行正文', `润色后：${BODY}`, BODY],
  ['尾部寒暄', `${BODY}\n\n希望以上内容对您有帮助。`, BODY],
  ['尾部「如需修改」', `${BODY}\n\n如需进一步修改，请随时告知。`, BODY],
  ['尾部「以上为…」', `${BODY}\n\n以上为润色后的全部内容。`, BODY],
  ['整段引用块', `> ${BODY}`, BODY],
  ['单行 markdown 标题符', `## ${BODY}`, BODY],
  ['标题 + 代码块 + 寒暄 组合', `**润色后的文本：**\n\n\`\`\`text\n${BODY}\n\`\`\`\n\n希望以上内容对您有帮助。`, BODY],
  ['CRLF 规范化', `${BODY}\r\n第二段正文。`, `${BODY}\n第二段正文。`],
];
for (const [name, raw, expect] of dirtyCases) {
  const got = cleanPolishedText(raw);
  ok(name, got === expect, { got, expect });
}

/* ───────────── 2) 空结果：调用方必须拒绝采纳 ───────────── */
console.log('\n── 2. 净化后为空（禁止用空串覆盖原文）──');
const emptyCases = [
  ['空串', ''],
  ['纯空白', '   \n\n  '],
  ['只有加粗标题', '**润色后的文本：**'],
  ['只有纯标题', '润色结果：'],
];
for (const [name, raw] of emptyCases) {
  ok(`${name} → 返回空串`, cleanPolishedText(raw) === '', cleanPolishedText(raw));
}

/* ───────────── 3) 负向：正文不受损 ───────────── */
console.log('\n── 3. 负向保护（不误删/不改写正文）──');
const keepCases = [
  ['干净正文原样', BODY],
  ['mock 标记保留', `【AI润色】${BODY}`],
  ['正文首行「说明：」', '说明：本段为正文第一行。\n后续内容仍属正文。'],
  ['正文末段「希望能批准」', `${BODY}\n\n希望能批准我的申请。`],
  ['正文末段「如有疑问」', `${BODY}\n\n如有疑问，请与我联系。`],
  ['正文自带加粗', `**重要**：${BODY}`],
  ['正文自带引号', '他说："希望能批准"。'],
  ['正文含「润色后的文本」实义句', '润色后的文本本身需要保留原意。\n第二段。'],
  ['正文含 > 但非全段引用', `第一段正文\n第二段含 > 符号`],
  ['单行「注：」公文', '注：本表一式两份。'],
  ['维文正文', 'ئىلتىماس قىلىش'],
  ['英文正文', EN],
];
for (const [name, raw] of keepCases) {
  const got = cleanPolishedText(raw);
  ok(name, got === raw.trim(), { got, expect: raw.trim() });
}

/* ───────────── 4) 源码接线静态断言 ───────────── */
console.log('\n── 4. 源码接线（唯一真源 / 两层防线）──');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const svc = read('apps/server/src/ai/ai.service.ts');
const util = read('apps/server/src/ai/polish-output.util.ts');
const hook = read('packages/long-text/src/useAiPolish.ts');

ok('ai.service.ts 引入并调用 cleanPolishedText', svc.includes("from './polish-output.util'") && /const text = cleanPolishedText\(res\.text\)/.test(svc));
ok('净化后为空 → 抛 AI_UPSTREAM_EMPTY_AFTER_CLEAN', svc.includes('AI_UPSTREAM_EMPTY_AFTER_CLEAN'));
ok('prompt 声明输出契约最高优先级且覆盖角色设定', svc.includes('最高优先级') && svc.includes('覆盖以上全部角色设定'));
ok('prompt 约束「不新增、不删减、不推断」信息范围', svc.includes('不新增、不删减、不推断'));
ok('prompt 明确禁止标题/引导语/格式标记', svc.includes('严禁输出任何标题') && svc.includes('额外格式标记'));
ok('prompt 保留既有 E2E 断言子串', svc.includes('你是文本润色助手') && svc.includes('不要添加任何解释'));
ok('净化真源采用「整行判定 + 原行输出」保守策略', util.includes('undecorate') && util.includes('判定') && util.includes('LEADING_LABEL_RE'));
ok('尾部说明需独立成段或强特征，且剥离后仍有正文', util.includes('separated') && util.includes('strong') && util.includes('out.slice(0, i).join'));
ok('useAiPolish 拒绝空结果回填（防止清空原文）', hook.includes('if (!out.trim())'));

console.log(`\n════════ 结果：PASS ${pass} / FAIL ${fail} ════════\n`);
process.exit(fail === 0 ? 0 : 1);
