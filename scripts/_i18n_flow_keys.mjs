/**
 * i18n flow.* 键插入工具（T31）—— 字节级插入，保留各文件既有 EOL 与缩进，不做整文件重写。
 *
 * 插入点：
 *   1. web common.json：userCenter.menu 下插入 "flowTickets"；
 *   2. web/admin common.json：顶层插入 "flow" 块（仅 zh-CN / en 全量；其余语种沿 fallbackLng 回退）。
 *
 * 运行：node scripts/_i18n_flow_keys.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';

const FLOW_ZH = {
  adminTitle: '流转中心',
  adminSub: '多层角色交互流转 · 编排留痕与统一入口',
  listTitle: '工单列表',
  detailTitle: '工单详情',
  emptyDetail: '左侧选择工单查看详情',
  loadFailed: '工单加载失败',
  actionOk: '操作成功',
  actionFailed: '操作失败',
  reasonPlaceholder: '请填写原因（将写入流转留痕）',
  reasonRequired: '该动作必须填写原因',
  confirm: '确认',
  cancel: '取消',
  userTitle: '流转中心',
  userSub: '交互流转 · 进度与留痕',
  empty: '暂无工单',
  status: {
    DRAFT: '草稿',
    PENDING: '待受理',
    IN_REVIEW: '处理中',
    SUPPLEMENT_REQUIRED: '待补充',
    SUPPLEMENTING: '补充中',
    APPROVED: '已通过',
    REJECTED: '已驳回',
    SIGNING: '签署中',
    SIGNED: '已签署',
    COMPLETED: '已完成',
    WITHDRAWN: '已撤回',
    VOIDED: '已作废',
    CLOSED: '已关闭',
  },
  action: {
    CREATE: '建单',
    EDIT: '编辑',
    SUBMIT: '提交',
    REASSIGN: '转派',
    CLAIM: '认领',
    REQUEST_SUPPLEMENT: '要求补充',
    SUBMIT_SUPPLEMENT: '提交补充',
    RE_REVIEW: '收讫复审',
    APPROVE: '审核通过',
    REJECT: '驳回',
    WITHDRAW: '撤回',
    START_SIGNING: '发起签署',
    SIGN: '签署',
    DECLINE_SIGN: '拒签',
    COMPLETE: '闭环完成',
    EXPIRE: '到期处理',
    VOID: '作废',
    CLOSE: '关闭',
    REOPEN: '重开',
  },
};

const FLOW_EN = {
  adminTitle: 'Workflow Center',
  adminSub: 'Multi-role orchestration · audit trail & unified entry',
  listTitle: 'Tickets',
  detailTitle: 'Ticket Detail',
  emptyDetail: 'Select a ticket to view details',
  loadFailed: 'Failed to load tickets',
  actionOk: 'Success',
  actionFailed: 'Action failed',
  reasonPlaceholder: 'Enter a reason (recorded in the timeline)',
  reasonRequired: 'A reason is required for this action',
  confirm: 'Confirm',
  cancel: 'Cancel',
  userTitle: 'Workflow Center',
  userSub: 'Orchestration · progress & timeline',
  empty: 'No tickets yet',
  status: {
    DRAFT: 'Draft',
    PENDING: 'Pending',
    IN_REVIEW: 'In Review',
    SUPPLEMENT_REQUIRED: 'Supplement Needed',
    SUPPLEMENTING: 'Supplementing',
    APPROVED: 'Approved',
    REJECTED: 'Rejected',
    SIGNING: 'Signing',
    SIGNED: 'Signed',
    COMPLETED: 'Completed',
    WITHDRAWN: 'Withdrawn',
    VOIDED: 'Voided',
    CLOSED: 'Closed',
  },
  action: {
    CREATE: 'Create',
    EDIT: 'Edit',
    SUBMIT: 'Submit',
    REASSIGN: 'Reassign',
    CLAIM: 'Claim',
    REQUEST_SUPPLEMENT: 'Request Supplement',
    SUBMIT_SUPPLEMENT: 'Submit Supplement',
    RE_REVIEW: 'Re-review',
    APPROVE: 'Approve',
    REJECT: 'Reject',
    WITHDRAW: 'Withdraw',
    START_SIGNING: 'Start Signing',
    SIGN: 'Sign',
    DECLINE_SIGN: 'Decline',
    COMPLETE: 'Complete',
    EXPIRE: 'Expire',
    VOID: 'Void',
    CLOSE: 'Close',
    REOPEN: 'Reopen',
  },
};

const MENU_LABEL = { 'zh-CN': '流转中心', en: 'Workflow Center' };

function eolOf(raw) {
  return raw.includes('\r\n') ? '\r\n' : '\n';
}

/** 顶层插入 "flow" 块：放在文件最后一个顶层键之后（匹配末尾 "\n}"） */
function insertFlowBlock(raw, flow, eol) {
  if (raw.includes('"flow"')) {
    console.log('  [skip] flow 块已存在');
    return raw;
  }
  const blockText =
    `  "flow": ` +
    JSON.stringify(flow, null, 2)
      .replace(/\r?\n/g, `${eol}  `)
      .slice(0); // 内层整体缩进 2，与顶层键对齐
  // 末尾结构：...<last line>${eol}}${eol?}
  const m = raw.match(/\}(?:\r?\n)?$/);
  if (!m) throw new Error('无法定位文件末尾');
  const head = raw.slice(0, m.index);
  // 去掉 head 末尾多余换行后拼接 ",eol + block + eol}"
  const trimmed = head.replace(/\r?\n+$/, '');
  return `${trimmed},${eol}${blockText}${eol}}${eol}`;
}

/** 在 "userCenter" → "menu" 下插入 flowTickets */
function insertMenuKey(raw, label, eol) {
  if (raw.includes('"flowTickets"')) {
    console.log('  [skip] flowTickets 已存在');
    return raw;
  }
  const ucIdx = raw.indexOf('"userCenter"');
  if (ucIdx < 0) throw new Error('未找到 userCenter');
  const menuIdx = raw.indexOf('"menu"', ucIdx);
  if (menuIdx < 0) throw new Error('未找到 userCenter.menu');
  const braceIdx = raw.indexOf('{', menuIdx);
  if (braceIdx < 0) throw new Error('menu 块起始未找到');
  const insertAt = braceIdx + 1;
  const line = `${eol}    "flowTickets": ${JSON.stringify(label)},`;
  return raw.slice(0, insertAt) + line + raw.slice(insertAt);
}

let changed = 0;

/* web 六语种：menu 键全量；flow 块仅 zh/en（其余沿 fallbackLng=en 回退） */
for (const loc of ['zh-CN', 'en', 'ug', 'kk-CN', 'ky-CN', 'uz-CN']) {
  const p = new URL(`../apps/web/src/i18n/locales/${loc}/common.json`, import.meta.url);
  const raw = readFileSync(p, 'utf8');
  const eol = eolOf(raw);
  let out = raw;
  if (MENU_LABEL[loc]) out = insertMenuKey(out, MENU_LABEL[loc], eol);
  const flow = loc === 'zh-CN' ? FLOW_ZH : loc === 'en' ? FLOW_EN : null;
  if (flow) out = insertFlowBlock(out, flow, eol);
  if (out !== raw) {
    writeFileSync(p, out);
    changed += 1;
    console.log(`  [web] ${loc}/common.json 已更新`);
  }
}

/* admin 六语种：flow 块仅 zh/en（其余沿 fallbackLng=zh-CN 回退） */
for (const loc of ['zh-CN', 'en', 'ug', 'kk-CN', 'ky-CN', 'uz-CN']) {
  const p = new URL(`../apps/admin/src/i18n/locales/${loc}/common.json`, import.meta.url);
  const raw = readFileSync(p, 'utf8');
  const eol = eolOf(raw);
  const flow = loc === 'zh-CN' ? FLOW_ZH : loc === 'en' ? FLOW_EN : null;
  if (!flow) continue;
  let out = insertFlowBlock(raw, flow, eol);
  if (out !== raw) {
    writeFileSync(p, out);
    changed += 1;
    console.log(`  [admin] ${loc}/common.json 已更新`);
  }
}

console.log(`\n完成：更新 ${changed} 个文件`);
