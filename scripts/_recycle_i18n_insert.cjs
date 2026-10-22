#!/usr/bin/env node
/**
 * 通用回收站 i18n 键插入（2026-10-23）——字节级插入，保持 CRLF 行尾不变。
 * 目标：
 *  - web zh-CN/en common.json：userCenter.recycle（新通用块）+ guest.batch.pairDelete + guest.deleteToRecycleConfirm
 *  - admin zh-CN/en web-common.json：userCenter.recycle（与 web 同键名）
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

const RECYCLE_ZH = [
  '"recycle": {',
  '  "title": "回收站",',
  '  "desc": "已删除的社交圈、宾客名单、配对记录、请柬作品都会在此保留，可恢复或彻底删除。",',
  '  "scope": "仅你本人（或你所代客的客户）可见此处内容，其他成员不会看到已删除的内容。",',
  '  "purgeWarn": "彻底删除将永久清除对应内容及其全部关联数据，不可恢复；已付费的配对记录彻底删除后，已付费用与剩余重渲染权限均无法追溯。",',
  '  "filterAll": "全部",',
  '  "type": {',
  '    "CIRCLE": "社交圈",',
  '    "GUEST_LIST": "宾客名单",',
  '    "PAIR_RECORD": "配对记录",',
  '    "PROJECT": "请柬作品"',
  '  },',
  '  "col": {',
  '    "type": "类型"',
  '  },',
  '  "sectionTitle": "已删除的内容",',
  '  "sectionDesc": "软删的内容先进入回收站，可随时恢复；彻底删除后不可恢复。",',
  '  "empty": "回收站是空的",',
  '  "emptyHint": "删除的社交圈、宾客名单、配对记录、请柬作品会先进入回收站，可随时恢复或彻底删除。",',
  '  "membersGone": "该社交圈已不在回收站中（可能已恢复或被彻底删除）",',
  '  "confirmRestore": "确认恢复「{{name}}」？恢复后将重新出现在对应列表中。",',
  '  "confirmPurge": "确认彻底删除「{{name}}」？此操作将永久清除该内容及全部关联数据，无法恢复。",',
  '  "restored": "已恢复",',
  '  "purged": "已彻底删除",',
  '  "paidHeadcount": "已购人次",',
  '  "projectDeleteConfirm": "确认删除该作品？删除后移入回收站，可随时恢复或彻底删除。",',
  '  "purgePairTitle": "彻底删除已付费的配对记录？",',
  '  "purgePairDesc": "彻底删除「{{name}}」将一次性清空该记录的全部批量生成内容（含已生成的请柬图片），此操作不可逆。",',
  '  "purgePairRisk": "⚠️ 已付费用与剩余的单条记录 5 次重渲染权限均无法追溯与恢复，请谨慎确认。",',
  '  "purgePairPaidInfo": "本条记录已购买 {{n}} 人次请柬币，已渲染 {{r}} 人次。",',
  '  "purgePairConfirm": "确认彻底删除"',
  '}',
].join('\r\n');

const RECYCLE_EN = [
  '"recycle": {',
  '  "title": "Recycle Bin",',
  '  "desc": "Deleted social circles, guest lists, pairing records, and invitation works are kept here and can be restored or permanently deleted.",',
  '  "scope": "Only you (or the client you act for) can see this content; other members will not see deleted items.",',
  '  "purgeWarn": "Permanently deleting will erase the content and all its related data irreversibly. For paid pairing records, the paid fees and remaining rerender quotas cannot be traced or recovered.",',
  '  "filterAll": "All",',
  '  "type": {',
  '    "CIRCLE": "Social Circle",',
  '    "GUEST_LIST": "Guest List",',
  '    "PAIR_RECORD": "Pairing Record",',
  '    "PROJECT": "Invitation Work"',
  '  },',
  '  "col": {',
  '    "type": "Type"',
  '  },',
  '  "sectionTitle": "Deleted Content",',
  '  "sectionDesc": "Deleted content goes to the recycle bin first and can be restored anytime; permanent deletion is irreversible.",',
  '  "empty": "The recycle bin is empty",',
  '  "emptyHint": "Deleted social circles, guest lists, pairing records, and invitation works go to the recycle bin first and can be restored or permanently deleted anytime.",',
  '  "membersGone": "This social circle is no longer in the recycle bin (it may have been restored or permanently deleted).",',
  '  "confirmRestore": "Restore \\"{{name}}\\"? It will reappear in the corresponding list.",',
  '  "confirmPurge": "Permanently delete \\"{{name}}\\"? This will erase the content and all related data irreversibly.",',
  '  "restored": "Restored",',
  '  "purged": "Permanently deleted",',
  '  "paidHeadcount": "Paid headcount",',
  '  "projectDeleteConfirm": "Delete this work? It will move to the recycle bin and can be restored or permanently deleted anytime.",',
  '  "purgePairTitle": "Permanently delete this paid pairing record?",',
  '  "purgePairDesc": "Permanently deleting \\"{{name}}\\" will clear all batch-generated content of this record (including generated invitation images). This action is irreversible.",',
  '  "purgePairRisk": "⚠️ The paid fees and the remaining 5 rerender quotas per record cannot be traced or recovered. Please confirm carefully.",',
  '  "purgePairPaidInfo": "This record has purchased {{n}} invitation credits and rendered {{r}} of them.",',
  '  "purgePairConfirm": "Confirm Permanent Deletion"',
  '}',
].join('\r\n');

const PAIR_DELETE_ZH = [
  '"pairDelete": {',
  '  "draftTitle": "彻底删除该配对记录？",',
  '  "draftDesc": "该记录尚未进入生成期，删除后将彻底清除、不可恢复。",',
  '  "recycleTitle": "删除该配对记录（移入回收站）？",',
  '  "recycleDesc": "删除后该记录移入回收站，可随时恢复；回收站内也可彻底删除。",',
  '  "purgeRisk": "⚠️ 回收站内的「彻底删除」将一次性清空该记录的全部批量生成内容，已付费用与剩余的重渲染权限均无法追溯与恢复。",',
  '  "paidInfo": "本条记录已购买 {{n}} 人次请柬币，已渲染 {{r}} 人次。",',
  '  "confirm": "确认删除",',
  '  "purgedOk": "配对记录已彻底删除",',
  '  "recycledOk": "配对记录已移入回收站，可前往「回收站」恢复或彻底删除"',
  '}',
].join('\r\n');

const PAIR_DELETE_EN = [
  '"pairDelete": {',
  '  "draftTitle": "Permanently delete this pairing record?",',
  '  "draftDesc": "This record has not entered the generation phase. Deleting it will erase it completely and irreversibly.",',
  '  "recycleTitle": "Delete this pairing record (move to recycle bin)?",',
  '  "recycleDesc": "After deletion, the record moves to the recycle bin and can be restored anytime; it can also be permanently deleted there.",',
  '  "purgeRisk": "⚠️ \\"Permanently delete\\" in the recycle bin will clear all batch-generated content of this record at once. Paid fees and remaining rerender quotas cannot be traced or recovered.",',
  '  "paidInfo": "This record has purchased {{n}} invitation credits and rendered {{r}} of them.",',
  '  "confirm": "Confirm Delete",',
  '  "purgedOk": "Pairing record permanently deleted",',
  '  "recycledOk": "Pairing record moved to the recycle bin. You can restore or permanently delete it in the Recycle Bin."',
  '}',
].join('\r\n');

/** 从 openIdx（'{' 位置）起括号配对，返回匹配 '}' 的下标 */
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

/** 在 userCenter.circle 块之后插入新的 recycle 块（缩进 4 空格，与 circle 同级） */
function insertUserCenterRecycle(s, block) {
  // 防御：新块独有键（避免误判已存在的 userCenter.circle.recycle 子块）
  if (s.includes('"filterAll"') || s.includes('"purgePairConfirm"')) {
    throw new Error('userCenter.recycle block already exists');
  }
  const ci = s.indexOf('"circle": {');
  if (ci < 0) throw new Error('userCenter.circle block not found');
  const end = matchBrace(s, ci);
  // 锚定 circle 块收尾 '}'：其后若还有同级键则自带 ','，无需补逗号
  return s.slice(0, end + 1) + ',\r\n    ' + block + s.slice(end + 1);
}

/** 在 guest.batch 块末尾插入 pairDelete（缩进 6 空格） */
function insertBatchPairDelete(s, block) {
  if (s.includes('"pairDelete"')) throw new Error('pairDelete already exists');
  const gi = s.indexOf('"guest": {');
  if (gi < 0) throw new Error('guest block not found');
  const bi = s.indexOf('"batch": {', gi);
  if (bi < 0) throw new Error('guest.batch block not found');
  const end = matchBrace(s, bi);
  // batch 块最后一个键之后插入：end 处是 '}'，其前是 '\r\n    '
  return s.slice(0, end) + ',\r\n      ' + block + s.slice(end);
}

/** 在 guest 块末尾（batch 之后）插入 deleteToRecycleConfirm（缩进 4 空格） */
function insertGuestKey(s, key, value) {
  if (s.includes(`"${key}"`)) throw new Error(key + ' already exists');
  const gi = s.indexOf('"guest": {');
  const bi = s.indexOf('"batch": {', gi);
  const end = matchBrace(s, bi);
  return s.slice(0, end) + ',\r\n    ' + `"${key}": "${value}"` + s.slice(end);
}

function process(file, { recycle, pairDelete, deleteToRecycle }) {
  const p = path.join(ROOT, file);
  const before = fs.readFileSync(p, 'utf8');
  // 幂等：已插入过则跳过
  const done =
    (!recycle || (before.includes('"filterAll"') && before.includes('"purgePairConfirm"'))) &&
    (!pairDelete || before.includes('"pairDelete"')) &&
    (!deleteToRecycle || before.includes(`"${'deleteToRecycleConfirm'}"`));
  if (done) {
    console.log(`⏭ ${file} (already processed, skipped)`);
    return;
  }
  const crlfBefore = (before.match(/\r\n/g) || []).length;
  let s = before;
  if (recycle) s = insertUserCenterRecycle(s, recycle);
  if (pairDelete) s = insertBatchPairDelete(s, pairDelete);
  if (deleteToRecycle) {
    s = insertGuestKey(s, 'deleteToRecycleConfirm', deleteToRecycle);
  }
  // 校验：可解析 + 行尾未引入裸 LF
  JSON.parse(s);
  const bare = (s.match(/(?<!\r)\n/g) || []).length;
  if (bare !== 0) throw new Error(file + ': introduced bare LF (' + bare + ')');
  const crlfAfter = (s.match(/\r\n/g) || []).length;
  fs.writeFileSync(p, s);
  console.log(
    `✔ ${file}  (+${crlfAfter - crlfBefore} CRLF lines, len ${before.length}→${s.length})`,
  );
}

process('apps/web/src/i18n/locales/zh-CN/common.json', {
  recycle: RECYCLE_ZH,
  pairDelete: PAIR_DELETE_ZH,
  deleteToRecycle: '确认删除该名单？删除后移入回收站，可随时恢复或彻底删除。',
});
process('apps/web/src/i18n/locales/en/common.json', {
  recycle: RECYCLE_EN,
  pairDelete: PAIR_DELETE_EN,
  deleteToRecycle: 'Delete this guest list? It will move to the recycle bin and can be restored or permanently deleted anytime.',
});
process('apps/admin/src/i18n/locales/zh-CN/web-common.json', { recycle: RECYCLE_ZH });
process('apps/admin/src/i18n/locales/en/web-common.json', { recycle: RECYCLE_EN });
console.log('✅ i18n 插入完成');
