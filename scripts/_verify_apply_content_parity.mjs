#!/usr/bin/env node
/** 四视角覆盖静态校验：确认所有「我的申请」展开入口都收敛到同一份「申请内容」板块实现。 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};

const webApply = read('apps/web/src/user/Apply.tsx');
const adminRowDetail = read('apps/admin/src/components/user/applyDetail.tsx');
const applyTable = read('apps/admin/src/components/user/applyTable.tsx');
const userApply = read('apps/admin/src/pages/user/UserApply.tsx');
const spApply = read('apps/admin/src/pages/provider/SpQualificationApply.tsx');
const timeline = read('packages/qualification-ui/src/TransitionTimeline.tsx');
const panel = read('packages/qualification-ui/src/ApplyContentPanel.tsx');
const truth = read('packages/qualification/src/apply-content.ts');

/* ① web 用户视角 + web 服务商视角：同一个 Apply.tsx 页面组件 */
check('web Apply.tsx 接入 ApplyContentPanel', webApply.includes('<ApplyContentPanel'));
check('web Apply.tsx 字段来自共享真源', webApply.includes('buildApplyContentFields'));
check('web 板块位于状态面板之前', webApply.indexOf('<ApplyContentPanel') < webApply.indexOf('progressStatusTitle'));

/* ② 运营端用户视角 + 运营端服务商视角：共用 ApplyTable → RowDetail */
check('运营端 RowDetail 接入 ApplyContentPanel', adminRowDetail.includes('<ApplyContentPanel'));
check('运营端 RowDetail 字段来自共享真源', adminRowDetail.includes('buildApplyContentFields'));
check('运营端板块位于状态面板之前', adminRowDetail.indexOf('<ApplyContentPanel') < adminRowDetail.indexOf("progressStatusTitle"));
check('运营端 用户视角 使用 ApplyTable', userApply.includes('<ApplyTable'));
check('运营端 服务商视角 使用 ApplyTable', spApply.includes('<ApplyTable'));
check('ApplyTable 展开详情交给 RowDetail', applyTable.includes('<RowDetail'));

/* ③ 流转记录回归纯净 */
check('TransitionTimeline 不再渲染申请内容芯片', !timeline.includes('t.applyContent') && !timeline.includes('申请内容：'));
check('TransitionTimeline 保留审核意见渲染', timeline.includes('意见：{t.reason}'));
check('共享渲染组件为纯内联样式', panel.includes('CSSProperties') && !panel.includes('className='));
check('字段真源按类型/层次过滤', truth.includes('spec.kinds.includes(kind)') && truth.includes('spec.layers.includes(layer)'));

/* ④ 更名全仓库一致性 */
const scanTargets = [
  'apps/web/src/i18n/locales/zh-CN/common.json',
  'apps/admin/src/i18n/locales/zh-CN/web-common.json',
  'apps/web/src/user/ApplyForm.tsx',
  'apps/admin/src/pages/user/UserApply.tsx',
];
for (const p of scanTargets) check(`${p} 无「归所团队」`, !read(p).includes('归所团队'));
check('中文 locale 使用「归属团队」', read(scanTargets[0]).includes('"label": "归属团队"') && read(scanTargets[1]).includes('"label": "归属团队"'));
check('字段真源 target 兜底标签为「归属团队」', truth.includes("fallbackLabel: '归属团队'"));

console.log(`\nRESULT ${pass}/${pass + fail}`);
process.exitCode = fail ? 1 : 0;
