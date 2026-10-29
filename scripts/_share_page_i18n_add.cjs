/**
 * _share_page_i18n_add.cjs — 「社交圈名单共享」详情页 i18n 键字节级插入（幂等）
 *
 * 背景：i18n locales 下的 json 为 CRLF 文件，整文件 Write 会转 LF 致 diff 暴涨，
 *      故按字节插入；仅动 zh-CN / en 两个语言包（其余语言包缺键时回落 defaultValue）。
 * 锚点：circle.share 块收尾（"readOnly" 键 + 收尾大括号）——该组合在本文件中唯一。
 * 坑位规避（MEMORY.md）：
 *  - 存在性判断必须用新块独有键（sharePage），勿用 "share"（会误判 userCenter.share 子块）；
 *  - 锚 circle.share 块收尾插新块不补尾随逗号（rest 行自带或不需要）。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const FILES = [
  {
    file: path.join(ROOT, 'apps/web/src/i18n/locales/zh-CN/common.json'),
    keys: [
      ['title', '社交圈名单共享'],
      ['back', '返回'],
      ['subtitle', '将本社交圈名单共享给服务商，由服务商基于名单代制作专属请柬。共享来源将归属为你，服务商仅可读、不可编辑或克隆。'],
      ['searchTitle', '检索服务商'],
      ['searchPlaceholder', '输入服务商 ID / 姓名 / 昵称 / 手机号'],
      ['searchHint', '支持 ID / 姓名 / 昵称 / 手机号；仅显示已通过入驻审核的服务商'],
      ['fieldSelect', '请选择可共享字段'],
      ['fieldSelected', '已选 {{picked}} / {{total}} 项'],
      ['fieldAll', '全选'],
      ['fieldClear', '清空'],
      ['noFields', '本社交圈暂无可共享字段（成员资料为空）'],
      ['addShare', '添加共享'],
      ['listTitle', '共享列表'],
      ['colNo', '序号'],
      ['colCircle', '社交圈名称'],
      ['colTarget', '接收方'],
      ['colSharedAt', '共享时间'],
      ['colActions', '操作'],
      ['revoke', '取消共享'],
      ['empty', '还没有共享记录，共享后服务商可基于名单代制作专属请柬'],
      ['selectTarget', '请先选择要共享的服务商'],
      ['emptyFields', '请至少勾选 1 个可共享字段'],
      ['sharedOk', '已添加共享，服务商将基于名单代制作专属请柬'],
      ['revokedOk', '已取消共享'],
      ['failed', '操作失败，请稍后重试'],
      ['searching', '搜索中...'],
      ['searchEmpty', '未找到匹配的服务商'],
      ['notApproved', '未通过审核'],
      ['selected', '已选服务商'],
      ['loadFailed', '加载共享列表失败'],
      ['circleHint', '当前社交圈：{{name}}'],
    ],
  },
  {
    file: path.join(ROOT, 'apps/web/src/i18n/locales/en/common.json'),
    keys: [
      ['title', 'Circle List Sharing'],
      ['back', 'Back'],
      ['subtitle', "Share this circle's member list with a provider, who will craft custom invitations from it. You remain the source of record; the provider gets read-only access with no edit or clone."],
      ['searchTitle', 'Find a provider'],
      ['searchPlaceholder', 'Provider ID / name / nickname / phone'],
      ['searchHint', 'ID / name / nickname / phone supported; only approved providers are listed'],
      ['fieldSelect', 'Select fields to share'],
      ['fieldSelected', '{{picked}} / {{total}} selected'],
      ['fieldAll', 'Select all'],
      ['fieldClear', 'Clear'],
      ['noFields', 'No shareable fields in this circle yet (member profiles are empty)'],
      ['addShare', 'Add share'],
      ['listTitle', 'Shared list'],
      ['colNo', 'No.'],
      ['colCircle', 'Circle'],
      ['colTarget', 'Recipient'],
      ['colSharedAt', 'Shared at'],
      ['colActions', 'Actions'],
      ['revoke', 'Revoke'],
      ['empty', 'No shares yet. Once shared, the provider can craft custom invitations from the list.'],
      ['selectTarget', 'Select a provider first'],
      ['emptyFields', 'Select at least 1 field'],
      ['sharedOk', 'Share added; the provider can now craft custom invitations from the list'],
      ['revokedOk', 'Share revoked'],
      ['failed', 'Operation failed, please try again'],
      ['searching', 'Searching...'],
      ['searchEmpty', 'No matching provider found'],
      ['notApproved', 'Not approved'],
      ['selected', 'Selected provider'],
      ['loadFailed', 'Failed to load shares'],
      ['circleHint', 'Current circle: {{name}}'],
    ],
  },
];

function blockLines(keys) {
  return keys.map(([k, v], i) => `  "${k}": "${v.replace(/"/g, '\\"')}"${i === keys.length - 1 ? '' : ','}`).join('\r\n');
}

for (const { file, keys } of FILES) {
  const buf = fs.readFileSync(file);
  const text = buf.toString('utf8');
  if (text.includes('"sharePage"')) {
    console.log(`SKIP (already has sharePage): ${path.basename(path.dirname(path.dirname(file)))}/${path.basename(file)}`);
    continue;
  }
  // 锚点：circle.share 块收尾（clientMembers + readOnly + 收尾大括号，CRLF）
  const anchor = `"clientMembers": "{{count}} 位成员",\r\n  "readOnly": "只读"\r\n},`;
  const at = text.indexOf(anchor);
  if (at < 0) {
    console.error(`ANCHOR NOT FOUND: ${file}`);
    process.exitCode = 1;
    continue;
  }
  const insertAt = at + anchor.length;
  const block = `\r\n  "sharePage": {\r\n${blockLines(keys)}\r\n},`;
  const next = text.slice(0, insertAt) + block + text.slice(insertAt);
  fs.writeFileSync(file, Buffer.from(next, 'utf8'));
  // 校验 JSON 合法
  JSON.parse(fs.readFileSync(file, 'utf8'));
  console.log(`OK (sharePage inserted): ${path.basename(path.dirname(path.dirname(file)))}/${path.basename(file)}`);
}
