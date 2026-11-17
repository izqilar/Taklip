/**
 * AI 润色「输出净化」—— 唯一真源（/api/ai/polish 回填前的最后一道闸）。
 *
 * 契约：回填到「申请说明」等长文本框的内容，必须**仅包含对用户原文的改写结果本身**，
 * 不得出现「**润色后的文本：**」这类标题/提示字样、解释性说明、前后缀说明，
 * 以及模型额外添加的格式标记；同时不得新增、删减、推断原文未提及的信息。
 *
 * 两层防线（缺一不可）：
 *   1) ai.service.ts 的 system prompt —— 让模型「不产生」这些内容（语义层，含信息范围约束）；
 *   2) 本文件 —— 把上游已经产生的包装结构确定性剥离（结构层，与模型/厂商无关）。
 *
 * 🔴 保守原则（务必保留）：
 *   - 只删除「可判定为包装或说明」的**独立行**或**成对包裹符**；
 *   - undecorate() 仅用于「整行判定」，判定为正文后一律输出**原始行**，
 *     绝不改写正文内部字符、绝不做全局 markdown 清洗（原文自带格式必须保留）；
 *   - 尾部说明仅在「与上文有空行分隔」或「命中强特征（注：/说明：）」时剥离，
 *     且以「剥离后仍有非空正文」为前提，避免误删用户原文。
 */
const CR = /\r\n?/g;

/** 把一行两侧的装饰符去掉，仅用于「整行是不是标签」的判定，不参与输出 */
function undecorate(line: string): string {
  let s = line.trim();
  const pairs: [string, string][] = [
    ['【', '】'], ['[', ']'], ['(', ')'], ['「', '」'], ['『', '』'],
    ['**', '**'], ['__', '__'], ['`', '`'],
  ];
  for (let i = 0; i < 3; i += 1) {
    const before = s;
    s = s.replace(/^[\s>#*\-\u2022`_~]+/u, '').replace(/[\s>*_`~]+$/u, '').trim();
    for (const [l, r] of pairs) {
      if (s.length > l.length + r.length && s.startsWith(l) && s.endsWith(r)) {
        s = s.slice(l.length, s.length - r.length).trim();
      }
    }
    if (s === before) break;
  }
  return s;
}

/**
 * 纯标题 / 引导行：仅当「整行去装饰后」完全匹配才剥离。
 * 采用 anchored 全匹配而非包含匹配，因此正文里的任何一句都不会被误删。
 */
const LEADING_LABEL_RE: RegExp[] = [
  // 「润色后的文本：」「**改写结果：**」「以下是润色后的版本：」「润色如下：」「润色稿」
  /^(?:好的[，,]?|当然[，,]?|以下(?:是)?|下面(?:是)?)?(?:润色|改写|优化|修改|调整|整理|重写|精修)(?:后)?(?:的)?(?:文本|内容|版本|结果|稿|段落)?(?:如下|见下)?[：:]?$/u,
  /^(?:润色|改写|优化|修改|重写)?(?:结果|输出|成品|最终版本)[：:]?$/u,
  // 「Polished text:」「Here is the polished version:」「Sure, here's the revised text:」
  /^(?:sure|ok|okay|certainly)?[,\s]*(?:here(?:'s| is) (?:the )?)?(?:polished|revised|rewritten|improved|edited)(?: text| version| content| copy)?[:\-]?$/iu,
  /^(?:the )?(?:polished|revised|rewritten|edited) (?:text|version|content)[:\-]?$/iu,
  /^(?:result|output|final version)[:\-]?$/iu,
  /^(?:结果|输出|成品|最终版本)[：:]?$/u,
];

/** 「原文：… / 润色后：…」分节标记：冒号后可能直接是正文，也可能另起一行 */
const SECTION_LINE_RE =
  /^(?:润色后|改写后|优化后|修改后|调整后|重写后|精修后|润色结果|改写结果|polished\s+text|revised\s+text|rewritten\s+text|polished\s+version)[：:]\s*(.*)$/iu;

/** 尾部解释 / 寒暄：只作用于最后一个非空行，且必须命中明确元话语模板 */
const TRAILING_NOTE_RE: RegExp[] = [
  /^(?:注|备注|说明|提示|附注|按语|编者按)[：:][^\n]*$/u,
  /^希望(?:以上|上述|这|该)?(?:内容|文本|润色|修改|回答|版本)?(?:对|能|给)?(?:您|你)?(?:有|有所)?(?:帮助|用处|参考|满意)[^\n]{0,16}[。.!！]?$/u,
  /^(?:如需|如有|如果需要|若需|若需要)[^\n]{0,12}(?:修改|调整|优化|润色|重写|补充|完善)[^\n]{0,24}(?:请|可|随时|告知|告诉我|联系|提出)[^\n]{0,12}[。.!！]?$/u,
  /^以上(?:就是|为|是)?(?:润色|改写|修改)?(?:后的)?(?:全部)?(?:文本|内容|结果)?[。.!！]?$/u,
  /^(?:以上|上述)[^\n]{0,8}(?:仅供参考|供您参考)[。.!！]?$/u,
  /^(?:let me know|i hope (?:this|that)|hope (?:this|that) helps|feel free to|if you (?:need|want))[^\n]{0,100}$/iu,
  /^note[：:][^\n]*$/iu,
];

/** 整段包裹剥离：代码块 / 成对引号 / 整段加粗 */
function stripWrappers(text: string): string {
  const s = text.trim();
  const fence = /^(?:```|~~~)[^\n]*\n([\s\S]*?)(?:\n(?:```|~~~))\s*$/u.exec(s);
  if (fence) return (fence[1] ?? '').trim();

  const quotePairs: [string, string][] = [
    ['"', '"'], ["'", "'"], ['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['«', '»'],
  ];
  for (const [l, r] of quotePairs) {
    if (s.length > l.length + r.length && s.startsWith(l) && s.endsWith(r)) {
      const inner = s.slice(l.length, s.length - r.length);
      if (!inner.includes(l)) return inner.trim();
    }
  }
  for (const mark of ['**', '__', '*', '_']) {
    if (s.length > mark.length * 2 && s.startsWith(mark) && s.endsWith(mark)) {
      const inner = s.slice(mark.length, s.length - mark.length);
      if (!inner.includes(mark)) return inner.trim();
    }
  }
  return s;
}

/** 「原文：xxx / 润色后：正文」结构：丢弃分节标记之前的所有内容 */
function extractFromSection(lines: string[]): string[] {
  for (let i = 0; i < lines.length; i += 1) {
    const m = SECTION_LINE_RE.exec(undecorate(lines[i] ?? ''));
    if (!m) continue;
    const rest = (m[1] ?? '').trim();
    return [...(rest ? [rest] : []), ...lines.slice(i + 1)];
  }
  return lines;
}

/** 开头的纯标签行（可连续多轮；判定用去装饰副本，输出保留原行） */
function stripLeadingLabels(lines: string[]): string[] {
  const out = lines.slice();
  for (let n = 0; n < 4; n += 1) {
    let i = 0;
    while (i < out.length && (out[i] ?? '').trim() === '') i += 1;
    if (i >= out.length) break;
    const u = undecorate(out[i] ?? '');
    if (!LEADING_LABEL_RE.some((re) => re.test(u))) break;
    out.splice(0, i + 1);
  }
  while (out.length && (out[0] ?? '').trim() === '') out.shift();
  return out;
}

/** 末尾的解释/寒暄（独立段或强特征），最多 3 行；剥离后仍须有正文 */
function stripTrailingNotes(lines: string[]): string[] {
  const out = lines.slice();
  for (let n = 0; n < 3; n += 1) {
    let i = out.length - 1;
    while (i >= 0 && (out[i] ?? '').trim() === '') i -= 1;
    if (i < 1) break;
    const u = undecorate(out[i] ?? '');
    const strong = /^(?:注|备注|说明|提示|附注)[：:]/u.test(u) || /^note[：:]/iu.test(u);
    const separated = (out[i - 1] ?? '').trim() === '';
    if (!separated && !strong) break;
    if (!TRAILING_NOTE_RE.some((re) => re.test(u))) break;
    if (!out.slice(0, i).join('\n').trim()) break;
    out.splice(i);
  }
  while (out.length && (out[out.length - 1] ?? '').trim() === '') out.pop();
  return out;
}

/** 只有「整段每一行都是 > 引用」时才去掉引用符，避免删掉正文里的 > */
function stripUniformQuoteBlock(lines: string[]): string[] {
  const nonEmpty = lines.filter((l) => l.trim() !== '');
  if (!nonEmpty.length || !nonEmpty.every((l) => /^\s*>\s?/u.test(l))) return lines;
  return lines.map((l) => (l.trim() === '' ? l : l.replace(/^\s*>\s?/u, '')));
}

/**
 * 把上游 content 净化为「仅含改写后正文」的字符串。
 * 返回空串表示上游没有可用正文，调用方必须拒绝采纳（禁止用空串覆盖用户原文）。
 */
export function cleanPolishedText(raw: string): string {
  let text = String(raw ?? '').replace(CR, '\n').trim();
  if (!text) return '';

  for (let round = 0; round < 4; round += 1) {
    const before = text;
    let lines = stripWrappers(text).split('\n');
    lines = extractFromSection(lines);
    lines = stripLeadingLabels(lines);
    lines = stripTrailingNotes(lines);
    lines = stripUniformQuoteBlock(lines);
    text = lines.join('\n').replace(/^\n+/u, '').replace(/\n+$/u, '').trim();
    // 单行仍被 markdown 标题符包裹（## 正文）时去掉该额外标记
    if (!text.includes('\n')) text = text.replace(/^\s*#{1,6}\s+/u, '').trim();
    if (text === before) break;
  }
  return text;
}
