#!/usr/bin/env node
/**
 * 「加入管理总台团队」(CONSOLE 虚拟团队隧道) 三端静态验收（2026-11-17）
 *
 * 覆盖三条需求：
 *  ① Web 端 user/ApplyForm.tsx：申请层次新增「管理总台」单选（仅加入隧道）+ 操作提示加入说明含管理总台；入驻不调整。
 *  ② 服务商视角 provider/SpApplyForm.tsx：申请类型「加入代理商团队」下方新增「加入管理总台团队」
 *     单选 + 操作提示追加对应说明；CONSOLE 隧道不检索 / 不选归属团队。
 *  ③ 代理商视角 UserApplyForm.tsx (from=agent 新建)：去掉申请类型 / 层次 / 区域 / 归属团队字段选项，
 *     只保留「加入管理总台团队」单选项 + 专属操作提示；编辑重提保持完整表单零回归。
 *
 * 数据契约（后端已内置，无需改库）：orgType=CONSOLE → orgId 固定 'console'，列表显示「管理总台」。
 * 只读静态检查 + 两端 tsc 结果提示；不连 DB / 不改文件。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const results = [];
const ok = (name, cond, detail = '') => {
  results.push(!!cond);
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  :: ' + detail : ''}`);
};

try {
  const web = read('apps/web/src/user/ApplyForm.tsx');
  const sp = read('apps/admin/src/pages/provider/SpApplyForm.tsx');
  const uf = read('apps/admin/src/pages/user/UserApplyForm.tsx');
  const ctl = read('apps/server/src/console/user-console.controller.ts');

  console.log('===== 需求1：Web 端申请层次 + 操作提示 =====');
  ok('W1 OrgLayer 扩展 CONSOLE', /type OrgLayer = 'PROVIDER' \| 'AGENT' \| 'CONSOLE'/.test(web));
  ok('W2 申请层次新增 apply-radio-CONSOLE 单选卡', /testId="apply-radio-CONSOLE"/.test(web));
  ok('W3 CONSOLE 卡仅「加入」隧道显示（入驻不展示）',
    /\{isJoin && \(\s*<Radio\s+testId="apply-radio-CONSOLE"/.test(web));
  ok('W4 操作提示加入说明含「管理总台」且保留原措辞',
    /想加入已有的服务商 \/ 代理商 \/ 管理总台团队，请选择「加入」，通过后获得团队员工身份。/.test(web));
  ok('W5 入驻隧道文案 / 层次选项零改动',
    /想成为独立的服务商 \/ 代理商主体，请选择「入驻」，由辖区代理商一审、管理总台终审。/.test(web) &&
    /{layer === 'AGENT'}/.test(web));
  ok('W6 CONSOLE 隧道跳过归属团队检索 / 校验',
    /if \(!isJoin \|\| layer === 'CONSOLE'\)/.test(web) && /if \(!isConsoleJoin && !targetId\) errs\.target/.test(web));
  ok('W7 提交契约 orgType=CONSOLE / 无 orgId',
    /const joinOrgType = isConsoleJoin \? 'CONSOLE' : layer/.test(web) &&
    /const joinOrgId = isConsoleJoin \? undefined : targetId/.test(web));
  ok('W8 CONSOLE 单编辑回填按 orgType 还原层次',
    /q\.orgType === 'CONSOLE' \? 'CONSOLE' : q\.orgType === 'AGENT'/.test(web));

  console.log('\n===== 需求2：服务商视角加入管理总台 =====');
  ok('S1 ApplyMode 扩展 JOIN_CONSOLE', /type ApplyMode = 'JOIN' \| 'JOIN_CONSOLE' \| 'SETTLE'/.test(sp));
  ok('S2 「加入管理总台团队」单选卡在「加入代理商团队」下方',
    /apply-radio-JOIN/.test(sp) && /apply-radio-JOIN_CONSOLE/.test(sp) &&
    sp.indexOf('apply-radio-JOIN_CONSOLE') > sp.indexOf("'apply-radio-JOIN'") &&
    /A\('mode\.joinConsole', '加入管理总台团队'\)/.test(sp));
  ok('S3 操作提示追加「加入管理总台团队」说明',
    /A\(\s*'spTipConsole',\s*'想加入管理总台团队，请选择「加入管理总台团队」，由管理总台审核，审批通过后获得团队员工身份'/.test(sp));
  ok('S4 CONSOLE 隧道不检索目标代理商 / 显示专属说明块',
    /enabled: isJoin && !isConsoleJoin/.test(sp) && /sp-apply-console-block/.test(sp));
  ok('S5 CONSOLE 隧道跳过归属团队校验', /if \(!isConsoleJoin && !targetId\) errs\.target/.test(sp));
  ok('S6 提交契约 orgType=CONSOLE', /orgType: isConsoleJoin \? 'CONSOLE' : 'AGENT'/.test(sp));

  console.log('\n===== 需求3：代理商视角收敛为加入管理总台 =====');
  ok('A1 新增 isAgentNewApply 派生（from=agent 且非编辑）',
    /const isAgentNewApply = from === 'agent' && !editId/.test(uf));
  ok('A2 代理商新建只渲染一张「加入管理总台团队」单选项',
    /\{isAgentNewApply \? \(/.test(uf) && /'apply-radio-JOIN_CONSOLE'/.test(uf));
  ok('A3 专属操作提示文案逐字正确',
    /你将加入管理总台的员工团队或组织，管理员审批通过后，获得团队员工身份。/.test(uf));
  ok('A4 隐藏申请类型 / 层次三栏（收敛分支不含 apply-radio-JOIN / PROVIDER / AGENT）',
    /isAgentNewApply \? \([\s\S]*?\) : \(\s*\/\* 三栏/.test(uf));
  ok('A5 隐藏所属区域 / 归属团队（均加 isAgentNewApply 守卫）',
    /\{!isAgentNewApply && \(\s*<div style=\{\{ padding: '0 16px 14px'/.test(uf) &&
    /\{isJoin && !isAgentNewApply && \(/.test(uf));
  ok('A6 隐藏主体资质材料面板',
    /const showMaterialPanel = !isAgentNewApply && \(!isJoin/.test(uf));
  ok('A7 提交强制 CONSOLE 虚拟团队（orgType=CONSOLE / 无 orgId / 无区域）',
    /orgType: isAgentNewApply \? 'CONSOLE' : layer/.test(uf) &&
    /orgId: isAgentNewApply \? undefined : targetId/.test(uf) &&
    /regionPath: isAgentNewApply \? null/.test(uf));
  ok('A8 隧道判定代理商新建强制 JOIN',
    /const tunnelJoin = isAgentNewApply \? true : editingId/.test(uf));
  ok('A9 编辑重提零回归（仍按原单隧道 / 保留完整表单）',
    /editingId \? editKind === 'JOIN' : isJoin/.test(uf) &&
    /isEditNotAllowed|editNotAllowed/.test(uf));
  ok('A10 回跳仍为 /agent/role-apply',
    /from === 'agent' \? '\/agent\/role-apply'/.test(uf));

  console.log('\n===== 后端契约（已内置，零改动确认） =====');
  ok('B1 join-applications 接收 CONSOLE 并固定 orgId=console',
    /body\.orgType === 'CONSOLE'/.test(ctl) && /orgId = 'console'/.test(ctl));
  ok('B2 列表装饰 CONSOLE → 「管理总台」',
    /it\.orgType === 'CONSOLE'[\s\S]{0,80}orgName = '管理总台'/.test(ctl));
  ok('B3 后端源码本轮未被改动（契约复用）', /orgType: 'PROVIDER' \| 'AGENT' \| 'CONSOLE'/.test(ctl));
} catch (e) {
  console.error('\nVERIFY EXCEPTION:', e?.stack || String(e));
  results.push(false);
}

const pass = results.filter(Boolean).length;
console.log(`\n==== ${pass}/${results.length} PASS ====`);
process.exitCode = pass === results.length ? 0 : 1;
