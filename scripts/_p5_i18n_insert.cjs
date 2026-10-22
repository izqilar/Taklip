/**
 * P5 i18n 字节级插入：在 4 份 locale 的 userCenter.activity 节点新增键。
 * 规则：保留 CRLF（按 \r\n 切分、按 \r\n 回写）；锚点行补尾逗号；末键无尾逗号。
 * 校验：JSON.parse 可解析 + 无孤行 \n / \r。
 */
const fs = require('fs');
const path = require('path');

const ROOT = 'D:/MyWorkBuddy/2026-08-10-22-39-56';

// 每个文件：anchor 行（精确子串匹配，唯一）；actionInsert = 插入到 action 节点 removeGuest 之后；topInsert = 插入到 brideHint 之后
const files = [
  {
    file: 'apps/web/src/i18n/locales/zh-CN/common.json',
    actionAnchor: '        "removeGuest": "移除"',
    actionKeys: [
      ['inviteShare', '邀请分享'],
      ['batchRemove', '批量移除'],
    ],
    topAnchor: '"brideHint": "婚礼请柬的新娘名义，如：李娜"',
    topKeys: [
      ['seqNo', '序号'],
      ['selectAll', '全选'],
      ['confirmBatchRemove', '确定移除所选 {{count}} 位宾客？移除后其专属邀请链接将立即失效，此操作不可恢复。'],
      ['batchRemoved', '已移除 {{count}} 位宾客'],
      ['inviteShareTitle', '邀请您填写如下内容共建社交名单'],
      ['inviteDetailTitle', '活动详情'],
      ['qrAlt', '专属链接二维码'],
      ['inviteInvalid', '邀请链接无效或已失效'],
      ['invitePreviewHint', '请使用微信扫码或打开小程序，完成信息填写与提交。'],
      ['openH5', '在浏览器打开 H5'],
      ['copyLinkShort', '复制链接'],
      ['downloadQr', '下载二维码'],
      ['h5Title', '诚邀您共建社交名单'],
      ['h5FillPrompt', '请填写以下信息，便于我们为您安排席位与接待'],
    ],
  },
  {
    file: 'apps/web/src/i18n/locales/en/common.json',
    actionAnchor: '        "removeGuest": "Remove"',
    actionKeys: [
      ['inviteShare', 'Invite to share'],
      ['batchRemove', 'Batch remove'],
    ],
    topAnchor: '"brideHint": "Bride name shown on the wedding invitation, e.g. Jane"',
    topKeys: [
      ['seqNo', 'No.'],
      ['selectAll', 'Select all'],
      ['confirmBatchRemove', 'Remove {{count}} selected guest(s)? Their invite links will stop working immediately, and this cannot be undone.'],
      ['batchRemoved', 'Removed {{count}} guest(s)'],
      ['inviteShareTitle', 'Fill in the following to build the social list together'],
      ['inviteDetailTitle', 'Activity details'],
      ['qrAlt', 'Exclusive link QR code'],
      ['inviteInvalid', 'Invite link is invalid or expired'],
      ['invitePreviewHint', 'Scan the QR code with WeChat or open the mini-program to fill in and submit your information.'],
      ['openH5', 'Open H5 in browser'],
      ['copyLinkShort', 'Copy link'],
      ['downloadQr', 'Download QR'],
      ['h5Title', 'You are invited to build the social list'],
      ['h5FillPrompt', 'Please fill in the following so we can arrange your seat and reception'],
    ],
  },
  {
    file: 'apps/admin/src/i18n/locales/zh-CN/web-common.json',
    actionAnchor: '        "removeGuest": "移除"',
    actionKeys: [
      ['inviteShare', '邀请分享'],
      ['batchRemove', '批量移除'],
    ],
    topAnchor: '"brideHint": "婚礼请柬的新娘名义，如：李娜"',
    topKeys: [
      ['seqNo', '序号'],
      ['selectAll', '全选'],
      ['confirmBatchRemove', '确定移除所选 {{count}} 位宾客？移除后其专属邀请链接将立即失效，此操作不可恢复。'],
      ['batchRemoved', '已移除 {{count}} 位宾客'],
      ['inviteShareTitle', '邀请您填写如下内容共建社交名单'],
      ['inviteDetailTitle', '活动详情'],
      ['qrAlt', '专属链接二维码'],
      ['inviteInvalid', '邀请链接无效或已失效'],
      ['invitePreviewHint', '请使用微信扫码或打开小程序，完成信息填写与提交。'],
      ['openH5', '在浏览器打开 H5'],
      ['copyLinkShort', '复制链接'],
      ['downloadQr', '下载二维码'],
      ['h5Title', '诚邀您共建社交名单'],
      ['h5FillPrompt', '请填写以下信息，便于我们为您安排席位与接待'],
    ],
  },
  {
    file: 'apps/admin/src/i18n/locales/en/web-common.json',
    actionAnchor: '        "removeGuest": "Remove"',
    actionKeys: [
      ['inviteShare', 'Invite to share'],
      ['batchRemove', 'Batch remove'],
    ],
    topAnchor: '"brideHint": "Bride name shown on the wedding invitation, e.g. Jane"',
    topKeys: [
      ['seqNo', 'No.'],
      ['selectAll', 'Select all'],
      ['confirmBatchRemove', 'Remove {{count}} selected guest(s)? Their invite links will stop working immediately, and this cannot be undone.'],
      ['batchRemoved', 'Removed {{count}} guest(s)'],
      ['inviteShareTitle', 'Fill in the following to build the social list together'],
      ['inviteDetailTitle', 'Activity details'],
      ['qrAlt', 'Exclusive link QR code'],
      ['inviteInvalid', 'Invite link is invalid or expired'],
      ['invitePreviewHint', 'Scan the QR code with WeChat or open the mini-program to fill in and submit your information.'],
      ['openH5', 'Open H5 in browser'],
      ['copyLinkShort', 'Copy link'],
      ['downloadQr', 'Download QR'],
      ['h5Title', 'You are invited to build the social list'],
      ['h5FillPrompt', 'Please fill in the following so we can arrange your seat and reception'],
    ],
  },
];

function jsonLine(key, val, comma) {
  // 转义双引号与反斜杠
  const safe = String(val).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `        "${key}": "${safe}"${comma ? ',' : ''}`;
}

function insertAfter(lines, anchor, keys, indent) {
  const idx = lines.findIndex((l) => l.includes(anchor));
  if (idx === -1) throw new Error(`anchor not found: ${anchor}`);
  // 锚点行补尾逗号（若该行为对象末键，无尾逗号则需补）
  const cur = lines[idx];
  if (!cur.trimEnd().endsWith(',')) {
    lines[idx] = cur.replace(/(\s*)$/, ',');
  }
  const insert = keys.map(([k, v], i) => jsonLine(k, v, i < keys.length - 1));
  lines.splice(idx + 1, 0, ...insert);
  return lines;
}

for (const spec of files) {
  const p = path.join(ROOT, spec.file);
  const buf = fs.readFileSync(p, 'utf8'); // utf8 正确解析中文；CRLF 为 ASCII 不受影响
  if (!buf.includes('\r\n')) throw new Error(`not CRLF: ${spec.file}`);
  let lines = buf.split('\r\n');
  // 去掉末尾空行导致的空字符串
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  lines = insertAfter(lines, spec.actionAnchor, spec.actionKeys);
  lines = insertAfter(lines, spec.topAnchor, spec.topKeys);
  const out = lines.join('\r\n') + '\r\n';
  // 校验
  const loneLF = (out.match(/(?<!\r)\n/g) || []).length;
  const loneCR = (out.match(/\r(?!\n)/g) || []).length;
  JSON.parse(out); // 抛错即 JSON 非法
  if (loneLF !== 0 || loneCR !== 0) throw new Error(`CRLF drift in ${spec.file}: LF=${loneLF} CR=${loneCR}`);
  fs.writeFileSync(p, out, 'utf8');
  console.log(`OK ${spec.file} (+${spec.actionKeys.length + spec.topKeys.length} keys)`);
}
console.log('ALL DONE');
