#!/usr/bin/env node
/**
 * 「入驻 × 代理商」业务申请表单「主体资质材料」板块验收
 * 基准附件：业务申请表单（代理商）.png / 截图_20261112011535.png
 *
 * 校验三层：
 *  ① 显示范围与字段顺序（入驻 + 加入×服务商/代理商 双隧道共用同一板块 JSX）
 *  ② 视觉与控件类型（行内标签、三行网格、date/checkbox/select、16:10 证件框 + hover 三按钮）
 *  ③ 单一数据源契约（只提交 identity、回填 readIdentityMaterial、同一 User 表、未建新表）
 *  ④ 2026-11-12 第三轮：真实登录态全字段回填 / 双板块有效期控件 / 四落点共享证件框
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const web = read('apps/web/src/user/ApplyForm.tsx');
// 2026-11-13：运营端业务申请表单已拆到独立页，详情页只留「我的身份 / 我的申请」
const admin = read('apps/admin/src/pages/user/UserApplyForm.tsx');
const shared = read('packages/qualification/src/identity-material.ts');
const schema = read('apps/server/prisma/schema.prisma');
const migration = read('apps/server/prisma/migrations/20261112000000_identity_cert_validity/migration.sql');
const certBox = read('packages/qualification-ui/src/CertPhotoBox.tsx');
const certArea = read('apps/web/src/user/profileFields.tsx');
const webAccount = read('apps/web/src/user/Account.tsx');
const adminAccount = read('apps/admin/src/pages/account/ProfilePage.tsx');
const authService = read('apps/server/src/auth/auth.service.ts');

const results = [];
const check = (name, ok, detail = '') => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
};
const count = (src, needle) => (src.match(new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) ?? []).length;

/* 取板块源码片段：从 data-testid 到「其他资质附件」提示行，避免匹配到别处同名字符串 */
const slicePanel = (src) => {
  const s = src.indexOf('data-testid="panel-identity-material"');
  const e = src.indexOf('每行一个附件链接', s);
  return s >= 0 ? src.slice(s, e > s ? e + 200 : s + 9000) : '';
};
const wp = slicePanel(web);
const ap = slicePanel(admin);

/* ── ① 显示范围 ── */
const PANEL_GUARD = /\{showMaterialPanel && \(/;
const PANEL_SCOPE = /const showMaterialPanel = !isJoin \|\| layer === 'PROVIDER' \|\| layer === 'AGENT'/;
check('A1 web 板块覆盖 加入×服务商/代理商 与 入驻（同一段 JSX）', PANEL_GUARD.test(web) && PANEL_SCOPE.test(web) && wp.length > 0 && count(web, 'data-testid="panel-identity-material"') === 1);
check('A2 运营端板块覆盖 加入×服务商/代理商 与 入驻（同一段 JSX）', PANEL_GUARD.test(admin) && PANEL_SCOPE.test(admin) && ap.length > 0 && count(admin, 'data-testid="panel-identity-material"') === 1);
check('A3 web 服务类型仅服务商显示（代理商附件无此区块）', /!isJoin && layer === 'PROVIDER'/.test(web));
check('A4 运营端服务类型仅服务商显示', /!isJoin && layer === 'PROVIDER'/.test(admin));
check('A5 web 代理商辖区须选到区县', /layer === 'AGENT' && !districtId/.test(web));
// 2026-11-13 第九轮：运营端表单新增编辑重提，隧道改由 tunnelJoin 判定、区域沿用 fallbackRegion。
// 二者对新建路径语义等价（tunnelJoin===isJoin、fallbackRegion 恒为 null），补断言兜底来源防止放宽。
check('A6 运营端代理商辖区必填（新建/重提统一，且沿用原区域兜底）',
  /!tunnelJoin && layer === 'AGENT' && !region/.test(admin)
  && /const region = selectedRegion \?\? fallbackRegion/.test(admin));

/* ── ① 字段顺序（附件：姓名/性别/民族 → 证件号码/住址 → 有效期/长期 → 双框 → 附件）── */
const ORDER = ['realName', 'gender', 'nation', 'idCard"', 'idCardAddress', 'idCardExpire', 'idCardLongTerm'];
const ordered = (src) => {
  let last = -1;
  for (const k of ORDER) {
    const i = src.indexOf(`material-${k}`);
    if (i < 0 || i <= last) return false;
    last = i;
  }
  return true;
};
check('A7 web 字段顺序与附件一致', ordered(wp), `${ORDER.length} 字段`);
check('A8 运营端字段顺序与附件一致', ordered(ap), `${ORDER.length} 字段`);
check('A9 web 板块含 7 个身份字段 + 双框 + 附件区', count(wp, 'data-testid="material-') === 7 && /idCardFront/.test(wp) && /attachmentsLabel/.test(wp));
check('A10 运营端板块含 7 个身份字段 + 双框 + 附件区', count(ap, 'data-testid="material-') === 7 && /idCardFront/.test(ap) && /attachmentsLabel/.test(ap));

/* ── ② 视觉与控件类型 ── */
// 背景色 / 双框尺寸定义在「组件定义」处（板块切片之前），故对整文件校验；
// web 上传区文案由共享 CertUpload.tsx 提供，运营端为自身内联文案。
const certUpload = read('apps/web/src/user/CertUpload.tsx');
check('B1 web 浅米底 #faf7f1', /bg-\[#faf7f1\]/.test(web));
check('B2 运营端浅米底 #faf7f1', /background: '#faf7f1'/.test(admin));
check('B3 web 青绿回填提示 #14676b', /#14676b/.test(wp));
check('B4 运营端青绿回填提示 #14676b', /#14676b/.test(ap));
check('B5 自动回填提示文案一致', /已根据账户资料自动回填已有信息/.test(wp) && /已根据账户资料自动回填已有信息/.test(ap));
check('B6 web 行内标签 + 5/2/5 网格（12 栅格）', /grid grid-cols-12/.test(wp) && /md:col-span-5/.test(wp) && /md:col-span-2/.test(wp));
check('B7 运营端行内标签 + 5/2/5 网格', /gridTemplateColumns: '5fr 2fr 5fr'/.test(ap));
check('B8 web 性别/民族为原生下拉 select', /<select/.test(wp) && /material-gender/.test(wp) && /material-nation/.test(wp));
check('B9 运营端性别/民族为 Select 且撑满网格', count(ap, "style={{ width: '100%' }}") >= 2 && /material-gender/.test(ap) && /material-nation/.test(ap));
check('B10 双端证件有效期为 date 控件', /type="date"/.test(wp) && /type="date"/.test(ap));
check('B11 双端「证件长期有效」为 checkbox', /type="checkbox"/.test(wp) && /material-idCardLongTerm/.test(ap));
// 2026-11-12 第三轮：用户要求「主体资质材料」与「身份认证资料」的证件图统一 16:10，
// 旧版「近正方形 200 / 248」断言作废；四个落点一律委托共享 CertPhotoBox。
check('B12 双端表单证件框改为共享 16:10 组件（取代近正方形）',
  /CERT_PHOTO_RATIO = '16 \/ 10'/.test(certBox) &&
  /aspectRatio: CERT_PHOTO_RATIO/.test(certBox) &&
  /<CertPhotoBox/.test(web) && /<CertPhotoBox/.test(admin) &&
  !/h-\[200px\]/.test(web) && !/height: 200/.test(admin));
check('B13 共享框 hover 三按钮 + 账户详情两落点均委托（data-testid 契约不漂移）',
  /data-testid=\{`cert-actions-\$\{side\}`\}/.test(certBox) &&
  /data-testid=\{actionId\(a\.key\)\}/.test(certBox) &&
  ["'preview'", "'replace'", "'remove'"].every((k) => certBox.includes(`key: ${k}`)) &&
  /<CertPhotoBox/.test(certArea) && /readOnly=\{readOnly\}/.test(certArea) &&
  /<CertPhotoBox/.test(adminAccount) && /readOnly=\{!editing \|\| !!readOnly\}/.test(adminAccount));
check('B14 双框文案 = 身份证 · 人像面 / 国徽面', /身份证 · 人像面/.test(wp) && /身份证 · 国徽面/.test(wp) && /身份证 · 人像面/.test(ap) && /身份证 · 国徽面/.test(ap));
check('B15 附件区提示文案与附件一致', /点击或拖拽身份证 \/ 证件照片到此处上传/.test(certUpload) && /支持 JPG \/ PNG \/ PDF/.test(certUpload) && /支持 JPG \/ PNG \/ PDF/.test(admin));
check('B16 「其他资质附件」标签', /其他资质附件/.test(wp) && /其他资质附件/.test(ap));
check('B17 「每行一个附件链接」提示', /每行一个附件链接/.test(web) && /每行一个附件链接/.test(admin));

/* ── ③ 单一数据源契约 ── */
check('C1 web 提交只带 identity + attachments', count(web, 'identity: toIdentityMaterialInput(identity)') === 1);
check('C2 运营端提交只带 identity + attachments', count(admin, 'identity: toIdentityMaterialInput(identity)') === 1);
check('C3 双端按层次派生 kind=agent', count(web, "layer === 'AGENT' ? 'agent' : 'provider'") >= 1 && count(admin, "layer === 'AGENT' ? 'agent' : 'provider'") >= 1);
// 2026-11-12 四期修复：登录态 user_info 是陈旧快照（/auth/me 只静默刷新 realName），
// 先用它填表单会让 mergeIdentityMaterial 的「只补空」把错值锁死；故改为与运营端同款
// 「只从 dashboard 权威 profile 回填 + 稳定 profileKey 重同步」。此处同步更新契约断言。
check('C4 web 身份资料只从 dashboard 权威 profile 回填（不再读登录态快照）',
  !/readIdentityMaterial\(user as any\)/.test(web) && !/useAuthStore/.test(web)
  && /readIdentityMaterial\(d\?\.profile\)/.test(web) && /profileKey/.test(web));
check('C5 web 登录态缺字段时 dashboard 兜底回填', /readIdentityMaterial\(d\?\.profile\)/.test(web));
check('C6 运营端从 dashboard profile 回填', /readIdentityMaterial\(profile\)/.test(admin));
// 2026-11-13 第九轮：运营端材料校验块守卫由 isJoin 改为 tunnelJoin（重提按原单隧道，纵深防御）。
check('C7 双端表单校验不区分层次（代理商同样必填）',
  /if \(!identity\.realName\.trim\(\)\)/.test(web)
  && /const tunnelJoin = editingId \? editKind === 'JOIN' : isJoin/.test(admin)
  && /if \(!tunnelJoin\) \{/.test(admin)
  && /if \(!identity\.realName\.trim\(\)\)/.test(admin));
check('C8 共享真源含 9 个身份字段', ['realName', 'gender', 'nation', 'idCard', 'idCardAddress', 'idCardExpire', 'idCardLongTerm', 'idCardFront', 'idCardBack'].every((k) => new RegExp(`\\b${k}\\b`).test(shared)));
check('C9 共享真源导出 readIdentityMaterial / toIdentityMaterialInput', /export function readIdentityMaterial/.test(shared) && /export function toIdentityMaterialInput/.test(shared));
check('C10 User 表含证件有效期 / 长期有效两列', /idCardExpire\s+String\?/.test(schema) && /idCardLongTerm\s+Boolean/.test(schema));
check('C11 未新建身份资料表', !/model\s+(IdentityMaterial|SubjectMaterial|QualificationMaterial)\b/.test(schema));
check('C12 迁移只在 User 表加列、未建表', /ALTER TABLE "User"/.test(migration) && !/CREATE TABLE/i.test(migration));
check('C13 服务端 createQualification 对 identity 无 kind 分支', /const \{ snapshot: mat, patch: identityPatch \} = this\.buildIdentitySync\(target, body\.identity, body\)/.test(read('apps/server/src/console/user-console.controller.ts')));

/* ── ④ 2026-11-12 第三轮：真实登录态全字段回填 / 双板块有效期 / 四落点共享证件框 ── */
const IDENTITY_9 = ['realName', 'gender', 'nation', 'idCard', 'idCardAddress', 'idCardExpire', 'idCardLongTerm', 'idCardFront', 'idCardBack'];
const vStart = authService.indexOf('async validateUser(');
const vEnd = authService.indexOf('private selectUser', vStart);
const validateUserBlock = authService.slice(vStart, vEnd > vStart ? vEnd : vStart + 5000);
check('D1 登录响应 validateUser 下发同一套 9 个身份字段（「只回填姓名」根因）',
  vStart > 0 && IDENTITY_9.every((k) => new RegExp(`${k}: true`).test(validateUserBlock)));
check('D2 双端回填逐字段补空 mergeIdentityMaterial（禁止整体覆盖）',
  /export function mergeIdentityMaterial/.test(shared) &&
  /mergeIdentityMaterial\(prev,/.test(web) && /mergeIdentityMaterial\(prev,/.test(admin) &&
  !/hasAny \? prev : next/.test(web));
check('D3 web 账户详情新增「有效期至 / 长期有效」正常态 + 编辑态',
  /'idCardExpire', 'regionId'/.test(webAccount) &&
  /account-cert-expire/.test(webAccount) && /account-cert-longterm/.test(webAccount) &&
  /payload\.idCardLongTerm = longTerm/.test(webAccount) &&
  /type="date"/.test(webAccount));
check('D4 运营端账户详情新增「有效期至 / 长期有效」正常态 + 编辑态',
  /idCardExpire\?: string \| null/.test(adminAccount) && /idCardLongTerm\?: boolean/.test(adminAccount) &&
  // 2026-11-14：身份认证资料已重构为共享标准模块，宿主只做 renderField(spec)，
  // 故编辑态字面量由 longTerm 改为 spec.checked / spec.disabled（真源 IdentityMaterialPanel.tsx）。
  /<Checkbox checked=\{spec\.checked\}/.test(adminAccount) &&
  /payload\.idCardLongTerm = longTerm/.test(adminAccount) && /disabled=\{spec\.disabled\}/.test(adminAccount));
check('D5 证件图四落点统一 16:10 + 账户详情查看态只读仅预览',
  /CERT_PHOTO_MAX_WIDTH = 248/.test(certBox) &&
  /maxWidth=\{variant === 'cell' \? 200 : undefined\}/.test(certArea) &&
  /readOnly=\{!editing\}/.test(webAccount) &&
  /<CertPhotoBox/.test(web) && /<CertPhotoBox/.test(admin));
check('D6 两条前端保存链路 + 三处服务端 DTO 覆盖证件有效期两字段',
  /idCardExpire\?: string;/.test(read('apps/web/src/api/client.ts')) &&
  /idCardLongTerm\?: boolean;/.test(read('apps/web/src/store/authStore.ts')) &&
  /idCardExpire\?: string;/.test(read('apps/server/src/auth/dto/auth.dto.ts')) &&
  /idCardLongTerm\?: boolean;/.test(read('apps/server/src/policy/dto/profile.dto.ts')) &&
  /idCardLongTerm\?: boolean;/.test(read('apps/server/src/admin/dto/admin.dto.ts')));

const passed = results.filter(Boolean).length;
console.log(`\n=== ${passed}/${results.length} PASS ===`);
process.exit(passed === results.length ? 0 : 1);
