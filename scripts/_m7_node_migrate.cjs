// M7：Project.draft_schema / schema 的 pages[].elements[].binding.key 重命名（node 逐行读写）
// 附带：修正快照 cmv5b4zu20015eb5da6xjxia1 的存量错配 mapping（guest_wife 误指 gentleman）
const { PrismaClient } = require('../apps/server/prisma/prisma-client');
const p = new PrismaClient();

const KEY_MAP = {
  Gentleman: 'husband_name', Gentlewoman: 'wife_name',
  gentleman: 'husband_name', gentlewoman: 'wife_name',
  guest_husband: 'husband_name', guest_wife: 'wife_name',
  ext_husband: 'husband_name', ext_wife: 'wife_name',
  d_h: 'husband_name', d_w: 'wife_name',
  Male: 'husband_name', Female: 'wife_name',
  groom_bride: 'couple_names',
};

let totalRenamed = 0;
const changedProjects = [];

function renameInSchema(node) {
  if (!node || typeof node !== 'object') return node;
  let changed = 0;
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (n.binding && typeof n.binding === 'object' && typeof n.binding.key === 'string') {
      const nk = KEY_MAP[n.binding.key];
      if (nk && nk !== n.binding.key) { n.binding.key = nk; changed++; }
    }
    for (const k of Object.keys(n)) walk(n[k]);
  };
  walk(node);
  return changed;
}

(async () => {
  try {
    const rows = await p.project.findMany({ select: { id: true, title: true, schema: true, draftSchema: true } });
    console.log(`Project total = ${rows.length}`);

    for (const r of rows) {
      for (const [field, val] of [['schema', r.schema], ['draftSchema', r.draftSchema]]) {
        if (!val || typeof val !== 'object') continue;
        // 深拷贝避免改到 Prisma 缓存对象
        const clone = JSON.parse(JSON.stringify(val));
        const n = renameInSchema(clone);
        if (n > 0) {
          await p.project.update({ where: { id: r.id }, data: { [field]: clone } });
          totalRenamed += n;
          changedProjects.push(`${r.id} [${r.title}] ${field}: ${n} 个 binding.key`);
          console.log(`  ✓ ${r.id} [${r.title}] ${field}: ${n} 个 binding.key 已重命名`);
        }
      }
    }
    console.log(`\nM7 完成：共重命名 ${totalRenamed} 个 binding.key，涉及 ${changedProjects.length} 处字段`);

    // 附带修正：快照错配 mapping
    const snap = await p.renderSnapshot.findUnique({ where: { projectId: 'cmv5b4zu20015eb5da6xjxia1' } });
    if (snap) {
      const m = snap.variableMapping;
      console.log('\n修正前 snapshot mapping:', JSON.stringify(m));
      if (m && m.wife_name && m.wife_name !== 'wife_name') {
        await p.renderSnapshot.update({
          where: { projectId: 'cmv5b4zu20015eb5da6xjxia1' },
          data: { variableMapping: { husband_name: 'husband_name', wife_name: 'wife_name' } },
        });
        console.log('修正后 snapshot mapping:', JSON.stringify({ husband_name: 'husband_name', wife_name: 'wife_name' }));
      } else {
        console.log('无需修正');
      }
    }

    await p.$disconnect();
  } catch (e) {
    console.error('FATAL', e.message);
    process.exitCode = 1;
  }
})();
