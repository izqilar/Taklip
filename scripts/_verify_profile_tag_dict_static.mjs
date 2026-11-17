/**
 * P0 用户画像标签字典 · 静态一致性检查
 * 验证：口径冻结文档、Prisma 模型 + 迁移、服务端 CRUD/版本/留痕/ADMIN、前端菜单/路由/门控、六语 i18n。
 */
import fs from 'node:fs';
const R = process.cwd();
const read = (p) => fs.readFileSync(`${R}/${p}`, 'utf8');
let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`✅ ${name}`); }
  else { fail++; console.log(`❌ ${name} ${detail}`); }
};

// 1. 文档
ok('口径冻结清单存在', fs.existsSync(`${R}/docs/用户画像-六维标签口径清单.md`));
ok('上位策略文档存在', fs.existsSync(`${R}/docs/用户画像-总台字典与口径先行策略.md`));
const doc = read('docs/用户画像-六维标签口径清单.md');
for (const d of ['personalStrength', 'emotionalNeed', 'serviceCapability', 'servicePreference', 'serviceFit', 'qualificationTrust']) {
  ok(`六维含 ${d}`, doc.includes(d));
}

// 2. Prisma 模型 + 迁移
const schema = read('apps/server/prisma/schema.prisma');
ok('ProfileTag 模型', /model ProfileTag \{/.test(schema));
ok('ProfileTagVersion 版本快照模型', /model ProfileTagVersion \{/.test(schema));
ok('主表 @@map profile_tag', schema.includes('@@map("profile_tag")'));
ok('版本表 @@map profile_tag_version', schema.includes('@@map("profile_tag_version")'));
ok('模型含 status 字段', /status\s+String\s+@default\("DRAFT"\)/.test(schema));
ok('模型含 version 字段', /version\s+Int\s+@default\(1\)/.test(schema));
const mig = read('apps/server/prisma/migrations/20261116000000_profile_tag_dict/migration.sql');
ok('迁移幂等 CREATE TABLE IF NOT EXISTS', mig.includes('CREATE TABLE IF NOT EXISTS "profile_tag"'));
ok('迁移含版本表', mig.includes('CREATE TABLE IF NOT EXISTS "profile_tag_version"'));

// 3. 服务端
const svc = read('apps/server/src/console/profile-tag.service.ts');
ok('Service 有 listActive 只读下发', /async listActive\(\)/.test(svc));
ok('Service 有 listAll', /async listAll\(\)/.test(svc));
ok('Service 有版本历史', /async versions\(/.test(svc));
ok('Service create', /async create\(/.test(svc));
ok('Service update 升版', /before\.version \+ 1/.test(svc));
ok('Service setStatus 不升版', /不升 version/.test(svc));
ok('Service 写审计', (svc.match(/this\.audit\.log\(/g) || []).length >= 3);
ok('Service 6 语校验', svc.includes("const LOCALES = ['zh-CN', 'en', 'kk-CN', 'ky-CN', 'ug', 'uz-CN']"));
ok('Service 口径三要素校验', svc.includes('适用对象｜判定条件｜排除条件'));
const ctrl = read('apps/server/src/console/profile-tag.controller.ts');
ok('Controller 前缀 api/console/profile-tags', ctrl.includes("@Controller('api/console/profile-tags')"));
ok('Controller active 只读端点', ctrl.includes("@Get('active')"));
ok('Controller 写端点 @Roles ADMIN', (ctrl.match(/@Roles\('ADMIN'\)/g) || []).length >= 5);
const mod = read('apps/server/src/console/console.module.ts');
ok('Module 注册 ProfileTagController', mod.includes('ProfileTagController'));
ok('Module 注册 ProfileTagService', mod.includes('providers: [ProfileTagService]'));
ok('Module 已导入 AuditModule', mod.includes('AuditModule'));
const dto = read('apps/server/src/console/dto/profile-tag.dto.ts');
ok('DTO Create/Update/Status 三件套', dto.includes('CreateProfileTagDto') && dto.includes('UpdateProfileTagDto') && dto.includes('SetProfileTagStatusDto'));

// 4. 前端
const page = read('apps/admin/src/pages/profileTagDict.tsx');
ok('字典页面存在', page.includes('export const ProfileTagDictAdmin'));
ok('页面调用 active 之外的全量端点', page.includes('console/profile-tags'));
ok('页面含版本历史', page.includes('console/profile-tags/${row.id}/versions'));
ok('页面含启停', page.includes('/status'));
ok('页面 6 语显示名', page.includes("const LOCALES = ['zh-CN', 'en', 'kk-CN', 'ky-CN', 'ug', 'uz-CN']"));
const app = read('apps/admin/src/App.tsx');
ok('App lazy import', app.includes("import('./pages/profileTagDict')"));
ok('App Route /admin/profile-tags', app.includes('path="/admin/profile-tags"'));
const res = read('apps/admin/src/config/resources.tsx');
ok('菜单资源 admin/profile-tags', res.includes("name: 'admin/profile-tags'"));
ok('菜单归入平台设置组 system', /name: 'admin\/profile-tags'[\s\S]{0,200}group: 'system'/.test(res));
const acp = read('apps/admin/src/providers/accessControlProvider.ts');
ok('ADMIN 门控白名单含 profile-tags', acp.includes("resource === 'admin/profile-tags'"));

// 5. i18n 六语
for (const loc of ['zh-CN', 'en', 'kk-CN', 'ky-CN', 'ug', 'uz-CN']) {
  const j = JSON.parse(read(`apps/admin/src/i18n/locales/${loc}/common.json`));
  ok(`i18n[${loc}] 菜单项`, !!j.menu?.admin?.['profile-tags'], j.menu?.admin?.['profile-tags']);
}
const zh = JSON.parse(read('apps/admin/src/i18n/locales/zh-CN/common.json'));
ok('zh-CN 页面文案段', !!zh.pages?.profileTagDict?.title);

console.log(`\n结果：${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
