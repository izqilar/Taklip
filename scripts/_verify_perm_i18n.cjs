/** 验证 core 三层权限池的每个权限键都能命中 pages.team.perm.<key> 文案（冒号键需 nsSeparator:false）。键集合动态取自 core dist，新增原子（如 agent:*）自动纳入。 */
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const i18next = require(path.join(ROOT, 'apps/admin/node_modules/i18next'));
const zh = require(path.join(ROOT, 'apps/admin/src/i18n/locales/zh-CN/common.json'));
const en = require(path.join(ROOT, 'apps/admin/src/i18n/locales/en/common.json'));
const core = require(path.join(ROOT, 'packages/core/dist/index.js'));

const allKeys = [...new Set(['PROVIDER','AGENT','CONSOLE'].flatMap(o => core.staffPermPool(o)))].sort();

(async () => {
  await i18next.init({
    lng: 'zh-CN', fallbackLng: 'zh-CN',
    resources: { 'zh-CN': { translation: zh }, en: { translation: en } },
  });
  let pass = 0, fail = 0;
  const check = (cond, msg) => { if (cond) pass++; else { fail++; console.log('  ❌', msg); } };
  for (const lang of ['zh-CN','en']) {
    i18next.changeLanguage(lang);
    for (const key of allKeys) {
      const label = i18next.t(`pages.team.perm.${key}`, { nsSeparator: false });
      const tail = key.split(':').pop();
      check(label && label !== key && label !== tail && !label.startsWith('pages.team'), `[${lang}] ${key} -> ${label}`);
    }
  }
  console.log(`权限文案解析：${pass}/${pass+fail} 通过（zh-CN + en × ${allKeys.length} 项）`);
  process.exit(fail ? 1 : 0);
})();
