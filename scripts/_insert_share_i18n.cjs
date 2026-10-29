/**
 * 字节级插入社交圈共享 i18n 键（web + admin 的 common.json，6 语言）。
 * 仅插入 `"circle": {` 之后的 `"share": {...}` 块，不重写全文件、不改已有 CRLF，保持 diff 最小。
 * 幂等：若已存在 circle.share 则跳过。
 */
const fs = require('fs');
const path = require('path');

const shareObj = {
  title: '共享给服务商',
  subtitle: '将本社交圈名单共享给服务商，由服务商基于名单代制作专属请柬。共享来源将归属为你，服务商仅可读、不可编辑或克隆。',
  current: '当前共享',
  emptyCurrent: '尚未共享给任何服务商',
  revoke: '取消共享',
  newTitle: '新增共享',
  searchLabel: '检索服务商',
  searchHint: '支持 ID / 姓名 / 昵称 / 手机号；仅显示已通过入驻审核的服务商',
  searchPlaceholder: '输入服务商 ID / 姓名 / 昵称 / 手机号',
  searching: '搜索中...',
  searchEmpty: '未找到匹配的服务商',
  notApproved: '未通过审核',
  selectTarget: '请先选择要共享的服务商',
  emptyFields: '请至少勾选 1 个可共享字段',
  sharedOk: '已共享给服务商，对方将基于名单代制作专属请柬',
  revokedOk: '已取消共享',
  failed: '共享失败，请稍后重试',
  selected: '已选服务商',
  fieldsTitle: '共享字段（隐私保护）',
  selectAll: '全选',
  clearAll: '清空',
  noFields: '本社交圈暂无可共享字段（成员资料为空）',
  confirmShare: '确认共享',
  fieldCount: '已共享 {{count}} 个字段',
  toggleHint: '勾选后该成员对宾客可见（显示在宾客「已加入」名单中）',
  toggleAria: '共享成员 {{name}}',
  clientSectionTitle: '代客名单（Client）',
  clientBadge: '代客',
  clientHint: '以下为用户共享给你的社交圈名单，归属清晰可追溯；你仅可读、不可编辑或克隆，可据此代制作专属请柬。',
  clientCount: '共 {{count}} 份共享',
  clientEmpty: '暂无用户共享给你的代客名单',
  clientOwner: '归属：{{name}}',
  clientMembers: '{{count}} 位成员',
  readOnly: '只读',
};

const targets = [
  'apps/web/src/i18n/locales',
  'apps/admin/src/i18n/locales',
];
const langs = ['zh-CN', 'en', 'kk-CN', 'ky-CN', 'ug', 'uz-CN'];

let changed = 0;
let skipped = 0;
for (const base of targets) {
  for (const lang of langs) {
    const f = path.join(base, lang, 'common.json');
    if (!fs.existsSync(f)) {
      console.log('SKIP missing', f);
      continue;
    }
    const s = fs.readFileSync(f, 'utf8');
    const idxUser = s.indexOf('"userCenter"');
    if (idxUser < 0) {
      console.log('SKIP no userCenter', f);
      continue;
    }
    const anchor = '"circle": {';
    const idx = s.indexOf(anchor, idxUser);
    if (idx < 0) {
      console.log('SKIP no circle under userCenter', f);
      continue;
    }
    // 幂等：若已存在 circle.share 则跳过
    const region = s.slice(idx, idx + 4000);
    if (/"share":\s*\{/.test(region)) {
      skipped++;
      continue;
    }
    const objStr = JSON.stringify(shareObj, null, 2).replace(/\n/g, '\r\n');
    const insertion = anchor + '\r\n  "share": ' + objStr + ',\r\n  ';
    const newS = s.slice(0, idx) + insertion + s.slice(idx + anchor.length);
    fs.writeFileSync(f, newS, 'utf8');
    changed++;
    console.log('INSERTED', f);
  }
}
console.log(`done: changed=${changed} skipped=${skipped}`);
