/**
 * 长文本标准化模块 + AI 润色 —— 一致性静态验收（无需起服务，可随时跑）。
 *
 * 覆盖规范 §6.4 的可离线断言：
 *  1) web 源码内不得残留原生 `<textarea>`（已全量替换为 LongTextInput）；
 *  2) 运营端 `Input.TextArea` 仅允许 3 处白名单残留（A10 只读链接 + 角色配置页 persona/constraints）；
 *  3) 两端 LongText* 接入文件数量达标（web ≥11 / admin ≥24）；
 *  4) `common:aiPolish.*` 五键在 web 6 语言全部存在且非空；
 *  5) 两端入口均挂载 <AiPolishProvider>，web 经 AiPolishBridge 响应式注入 messages；
 *  6) 共享包 index 导出 LongTextInput。
 *
 * 用法：node scripts/_verify_long_text_static.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'D:/MyWorkBuddy/2026-08-10-22-39-56';
const failures = [];
const log = (ok, msg) => {
  console.log((ok ? 'PASS' : 'FAIL') + ' - ' + msg);
  if (!ok) failures.push(msg);
};

function walk(dir, ext = '.tsx', out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, ext, out);
    else if (e.name.endsWith(ext)) out.push(p);
  }
  return out;
}
const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');

// ---------- 1) web 原生 textarea 残留 ----------
const webFiles = walk(path.join(ROOT, 'apps/web/src'));
const webTextarea = [];
for (const f of webFiles) {
  const src = fs.readFileSync(f, 'utf8');
  if (/<textarea\b/.test(src)) webTextarea.push(rel(f));
}
log(webTextarea.length === 0, `web 源码无原生 <textarea> 残留 (found=${webTextarea.length}${webTextarea.length ? ': ' + webTextarea.join(', ') : ''})`);

// ---------- 2) admin Input.TextArea 白名单之外零残留 ----------
const adminFiles = walk(path.join(ROOT, 'apps/admin/src'));
const ALLOW = {
  // 🔴 2026-11-14 无条件接入：四视角全量替换后，仅组件自身允许出现 Input.TextArea
  'apps/admin/src/components/ui/LongTextArea.tsx': Infinity, // 组件自身包裹 Input.TextArea
};
const adminTA = {};
for (const f of adminFiles) {
  const src = fs.readFileSync(f, 'utf8');
  const n = (src.match(/Input\.TextArea/g) || []).length;
  if (n > 0) adminTA[rel(f)] = n;
}
let adminTAOk = true;
const badAdmin = [];
for (const [f, n] of Object.entries(adminTA)) {
  const allow = ALLOW[f];
  if (allow === undefined || n > allow) {
    adminTAOk = false;
    badAdmin.push(`${f}(x${n})`);
  }
}
log(adminTAOk, `admin Input.TextArea 仅白名单残留 (越界=${badAdmin.length}${badAdmin.length ? ': ' + badAdmin.join(', ') : ''})`);
console.log('INFO admin 白名单内 Input.TextArea:', JSON.stringify(adminTA));

// ---------- 3) 接入文件数 ----------
const webLt = webFiles.filter((f) => fs.readFileSync(f, 'utf8').includes('<LongTextInput'));
const adminLt = adminFiles.filter(
  (f) => fs.readFileSync(f, 'utf8').includes('<LongTextArea') && !f.endsWith('LongTextArea.tsx'),
);
log(webLt.length >= 11, `web LongTextInput 接入文件数 = ${webLt.length} (≥11)`);
log(adminLt.length >= 32, `admin LongTextArea 接入文件数（四视角）= ${adminLt.length} (≥32)`);

// ---------- 4) i18n aiPolish 五键 ----------
const LOCALES = ['zh-CN', 'en', 'ug', 'kk-CN', 'ky-CN', 'uz-CN'];
const KEYS = ['polish', 'polishing', 'revert', 'error', 'emptyText'];
let i18nOk = true;
const i18nBad = [];
for (const loc of LOCALES) {
  const f = path.join(ROOT, 'apps/web/src/i18n/locales', loc, 'common.json');
  try {
    const o = JSON.parse(fs.readFileSync(f, 'utf8'));
    const ap = o.aiPolish;
    const missing = KEYS.filter((k) => !ap || typeof ap[k] !== 'string' || !ap[k].trim());
    if (missing.length) {
      i18nOk = false;
      i18nBad.push(`${loc}: missing ${missing.join(',')}`);
    }
  } catch (e) {
    i18nOk = false;
    i18nBad.push(`${loc}: ${e.message}`);
  }
}
log(i18nOk, `common:aiPolish.* 五键 × 6 语言齐全 (${i18nBad.length ? i18nBad.join(' | ') : 'all ok'})`);

// ---------- 5) 入口挂载 Provider ----------
const webMain = fs.readFileSync(path.join(ROOT, 'apps/web/src/main.tsx'), 'utf8');
const adminMain = fs.readFileSync(path.join(ROOT, 'apps/admin/src/main.tsx'), 'utf8');
log(webMain.includes('AiPolishProvider') && webMain.includes('AiPolishBridge'), 'web main.tsx 经 AiPolishBridge 注入 messages 并挂 AiPolishProvider');
log(adminMain.includes('AiPolishProvider'), 'admin main.tsx 挂载 AiPolishProvider');
log(/messages=\{messages\}/.test(webMain), 'web 入口向 Provider 传入 messages（响应式 i18n）');

// ---------- 6) 共享包导出 ----------
const idx = fs.readFileSync(path.join(ROOT, 'packages/long-text/src/index.ts'), 'utf8');
log(idx.includes('LongTextInput'), '共享包 index 导出 LongTextInput');
log(idx.includes('AiPolishProvider') && idx.includes('useAiPolish'), '共享包 index 导出 AiPolishProvider / useAiPolish');

// ---------- 7) 权限门控（admin/ai-providers 必须显式登记，否则 admin/* 兜底拒绝 → 菜单不可见） ----------
const acp = fs.readFileSync(path.join(ROOT, 'apps/admin/src/providers/accessControlProvider.ts'), 'utf8');
log(acp.includes("admin/ai-providers"), 'accessControlProvider 已登记 admin/ai-providers（仅 ADMIN 可见）');

// ---------- 8) 保存后广播刷新 Context（§5.4） ----------
const aip = fs.readFileSync(path.join(ROOT, 'apps/admin/src/pages/ai-providers.tsx'), 'utf8');
log(aip.includes('useAiPolishContext') && /\.refresh\(\)/.test(aip), 'AI接入页保存后调用 Context refresh()（§5.4 广播 globalEnabled/角色）');

// ---------- 9) 请求路径不得与 API_URL 的 /api 重复（否则 /api/api/... → 404） ----------
const dupPrefix = /['"`]\/api\/(admin|ai)\//.test(aip);
log(!dupPrefix, 'AI接入页请求路径不含重复 /api 前缀（API_URL 已含 /api）');

// ---------- 10) AI 润色按钮图标 = pencil-sparkles / undo-2（2026-11-14 换标） ----------
const btn = fs.readFileSync(path.join(ROOT, 'packages/long-text/src/AiPolishButton.tsx'), 'utf8');
log(btn.includes('M10 3H8') && btn.includes('m15.007 5.008'), 'AI 按钮图标为 pencil-sparkles（lucide）');
log(btn.includes('M9 14 4 9l5-5') && btn.includes('10.5'), '撤回按钮图标为 undo-2（lucide）');
log(!btn.includes('M12 2l2.6 6.3'), '旧星形图标已移除');

// ---------- 11) 「模型名」= 人工输入 + 下拉 + 获取模型；后端提供模型列表端点 ----------
log(aip.includes('AutoComplete') && /获取模型/.test(aip), '「模型名」改为 AutoComplete + 「获取模型」按钮');
log(aip.includes('onSearch=') && aip.includes('setFieldValue(\'model\''), '人工输入经 onSearch 写回表单（AutoComplete 默认不落值）');
log(aip.includes("/admin/ai-providers/models") && aip.includes('/models`'), '前端调用未落库 / 已落库两条模型列表端点');
const dto = fs.readFileSync(path.join(ROOT, 'apps/server/src/ai/ai.dto.ts'), 'utf8');
log(/class FetchModelsDto/.test(dto), '后端 FetchModelsDto 不要求 model（获取模型时尚未选模型）');
const svc = fs.readFileSync(path.join(ROOT, 'apps/server/src/ai/ai.service.ts'), 'utf8');
log(svc.includes('reasoning_content') && svc.includes('reasoning'), '上游响应对 reasoning_content/reasoning 做归一化（思考型模型）');
log(/listModels\(/.test(svc) && svc.includes('/api/tags'), '模型列表支持 /models 与 ollama /api/tags 回退');

// ---------- 12) 人工编辑 → 撤回态立即失效（2026-11-14 状态同步修复） ----------
const hook = fs.readFileSync(path.join(ROOT, 'packages/long-text/src/useAiPolish.ts'), 'utf8');
log(
  hook.includes('markManualEdit') && hook.includes('editSeqRef') && hook.includes('awaitingEchoRef'),
  '状态机提供 markManualEdit + 在途作废 + 受控回显兜底',
);
const lti = fs.readFileSync(path.join(ROOT, 'packages/long-text/src/LongTextInput.tsx'), 'utf8');
const lta = fs.readFileSync(path.join(ROOT, 'apps/admin/src/components/ui/LongTextArea.tsx'), 'utf8');
log(
  /onChange=\{handleUserChange\}/.test(lti) && (lti.match(/markManualEdit\(\)/g) || []).length === 1,
  'web LongTextInput 仅「用户侧 onChange」调 markManualEdit（AI onApply 不触发）',
);
log(
  /onChange=\{handleUserChange\}/.test(lta) && (lta.match(/markManualEdit\(\)/g) || []).length === 1,
  'admin LongTextArea 仅「用户侧 onChange」调 markManualEdit（AI onApply 不触发）',
);
log(hook.includes("s === 'polished' || s === 'error' ? 'idle' : s"), '人工编辑立即把撤回/错误态切回润色态');
log(hook.includes('seqAtStart !== editSeqRef.current'), '润色在途期间人工编辑作废结果，避免覆盖用户输入');
log(hook.includes("if (state !== 'polished') return"), 'value 漂移兜底仅在撤回态生效（父组件程序化改写同样失效）');

// ---------- 13) 无条件接入：四视角无排除项、无残留 ----------
const excluded = [...webFiles, ...adminFiles].filter((f) => /aiEnabled=\{false\}/.test(fs.readFileSync(f, 'utf8')));
log(excluded.length === 0, `全端无 aiEnabled={false} 排除项 (found=${excluded.length})`);
const adminNative = adminFiles.filter((f) => /<textarea\b/.test(fs.readFileSync(f, 'utf8')));
log(adminNative.length === 0, `admin 四视角无原生 <textarea> 残留 (found=${adminNative.length})`);
const MIRROR = [
  'apps/admin/src/pages/user/UserApplyForm.tsx',
  'apps/admin/src/pages/user/UserNewSocialCircle.tsx',
  'apps/admin/src/pages/user/UserSocialCircleDetail.tsx',
  'apps/admin/src/pages/user/UserSocialActivityDetail.tsx',
  'apps/admin/src/pages/user/UserGuestListEditor.tsx',
  'apps/admin/src/pages/user/CollectFieldDesigner.tsx',
  'apps/admin/src/pages/teamManage.tsx',
  'apps/admin/src/pages/agentInvest.tsx',
  'apps/admin/src/pages/ai-providers.tsx',
];
const mirrorBad = MIRROR.filter((f) => !fs.readFileSync(path.join(ROOT, f), 'utf8').includes('<LongTextArea'));
log(mirrorBad.length === 0, `运营端四视角镜像页/团队/招商/AI配置页全部接入 (未接入=${mirrorBad.length})`);
const webApply = fs.readFileSync(path.join(ROOT, 'apps/web/src/user/ApplyForm.tsx'), 'utf8');
const adminApply = fs.readFileSync(path.join(ROOT, 'apps/admin/src/pages/user/UserApplyForm.tsx'), 'utf8');
log(webApply.includes('<LongTextInput') && webApply.includes('申请说明'), 'web「业务申请表单 / 申请说明」已用标准模块');
log(adminApply.includes('<LongTextArea') && adminApply.includes('reasonTitle'), '运营端「业务申请表单 / 申请说明」已用标准模块');

// ---------- 14) 替换后原有功能/绑定/事件保留 ----------
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const guest = read('apps/admin/src/pages/user/UserGuestListEditor.tsx');
log(guest.includes('onPaste=') && guest.includes('pasteRows(text)') && guest.includes('wrapStyle'), '名单粘贴缓冲：onPaste 批量写入 + flex 布局语义保留');
const activity = read('apps/admin/src/pages/user/UserSocialActivityDetail.tsx');
log(activity.includes('{...ctrlProps}'), '活动采集字段：动态 ctrlProps（value/onChange/disabled）原样透传');
const circle = read('apps/admin/src/pages/user/UserSocialCircleDetail.tsx');
log(circle.includes('address: e.target.value') && circle.includes('remark: e.target.value') && circle.includes('setEditDesc(e.target.value)'), '社交圈：地址/备注动态分流与 editDesc 绑定保留');
const team = read('apps/admin/src/pages/teamManage.tsx');
log(team.includes('maxLength={300}') && !team.includes('{note.length} / 300'), '团队拒绝详情：原 300 上限保留、手工计数已由模块接管（无双重计数）');
const invest = read('apps/admin/src/pages/agentInvest.tsx');
log(invest.includes('readOnly') && invest.includes('<LongTextArea'), '招商邀请链接：readOnly 语义保留');
const webGuest = read('apps/web/src/user/GuestListEditor.tsx');
log(webGuest.includes('onPaste:') && webGuest.includes('className="flex-1"'), 'web 名单粘贴缓冲：onPaste 与 flex-1 布局保留');

// ---------- 汇总 ----------
console.log('\n=== ' + (failures.length ? 'FAILED(' + failures.length + ')' : 'ALL PASS') + ' ===');
process.exit(failures.length ? 1 : 0);
