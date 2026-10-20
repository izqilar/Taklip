/** API 级 E2E：批量生成期作品编辑链路（编辑放行 / 副本 / 闸门保留）（调试用，可删） */
import { execFileSync } from 'node:child_process';

const BASE = 'http://localhost:3000/api';
const db = (sql) =>
  execFileSync('docker', ['exec', 'h5design-postgres', 'psql', '-U', 'h5design', '-d', 'h5design_platform', '-t', '-A', '-c', sql], { encoding: 'utf8' }).trim();

const login = async (type, account, password) => {
  const r = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type, account, password }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`login failed: ${JSON.stringify(j).slice(0, 200)}`);
  return j.accessToken ?? j.data?.accessToken;
};
const call = async (method, path, token, body) => {
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};

const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`); };

// ── 场景 1：web 端（USER alice）──
{
  const token = await login('phone', '13900001001', 'Test123456');
  // 列表 frozen 标记
  const list = await call('GET', '/projects', token);
  const frozenCount = (list.body ?? []).filter((p) => p.frozen).length;
  check('web 列表返回 frozen 标记', Array.isArray(list.body) && frozenCount > 0, `冻结作品 ${frozenCount} 件`);

  // 自建 fixture：新建作品 → 注入批量绑定（冻结）
  const created = await call('POST', '/projects', token, { title: 'e2e-frozen-src-web' });
  const srcId = created.body?.id ?? created.body?.data?.id;
  check(' fixture 创建', !!srcId, srcId);
  db(`INSERT INTO "BatchRenderProject" (id, owner_id, list_id, template_id, state) VALUES ('e2e_fz_web_${Date.now()}', '13900001001', 'e2e_frozen_list', '${srcId}', 'RENDERING');`);

  const detail = await call('GET', `/projects/${srcId}`, token);
  check('详情 frozen=true', detail.body?.frozen === true);

  // 冻结作品保存草稿 → 应放行（旧行为 409）
  const schema = { ...(detail.body.schema ?? {}), title: 'e2e-frozen-src-web-edited' };
  const save = await call('PUT', `/projects/${srcId}/draft`, token, { schema, snapshot: true });
  check('冻结作品保存草稿放行（200）', save.status === 200, `status=${save.status}`);
  const after = await call('GET', `/projects/${srcId}`, token);
  check('草稿已落库', after.body?.schema?.title === 'e2e-frozen-src-web-edited' && after.body?.hasDraft === true);

  // 创建副本
  const copy = await call('POST', `/projects/${srcId}/copy`, token);
  const copyId = copy.body?.id ?? copy.body?.data?.id;
  check('创建副本 200/201', (copy.status === 200 || copy.status === 201) && !!copyId, copyId);
  const copyDetail = await call('GET', `/projects/${copyId}`, token);
  check('副本未冻结', copyDetail.body?.frozen === false);
  check('副本状态 draft', copyDetail.body?.status === 'draft');
  check('副本无 publishCode', !copyDetail.body?.publishCode);
  check('副本标题带后缀', (copyDetail.body?.title ?? '').endsWith('副本'), copyDetail.body?.title);
  check('副本 schema 与源一致（草稿优先）', copyDetail.body?.schema?.title === 'e2e-frozen-src-web-edited');

  // 副本可正常保存
  const copySave = await call('PUT', `/projects/${copyId}/draft`, token, { schema: { ...schema, title: 'copy-editable' } });
  check('副本可保存', copySave.status === 200);

  // unpublish 闸门保留（冻结作品仍 409）
  const unpub = await call('DELETE', `/publish/${srcId}`, token);
  check('unpublish 闸门保留（409 PROJECT_FROZEN）', unpub.status === 409 && unpub.body?.code === 'PROJECT_FROZEN', `status=${unpub.status}`);

  // 清理：先解绑批量任务（delete 冻结闸门是保留设计，会挡住冻结作品），再走 API 删除
  db(`DELETE FROM "BatchRenderProject" WHERE template_id='${srcId}' AND list_id='e2e_frozen_list'; DELETE FROM "ProjectVersion" WHERE "projectId" IN ('${srcId}','${copyId}');`);
  await call('DELETE', `/projects/${srcId}`, token).catch(() => {});
  if (copyId) await call('DELETE', `/projects/${copyId}`, token).catch(() => {});
  console.log('  fixture 已清理');
}

// ── 场景 2：运营端（SP 13800000001，subject 口径）──
{
  const token = await login('phone', '13800000001', 'dev123456');
  // 自建 fixture
  const created = await call('POST', '/provider/works', token, { title: 'e2e-frozen-src-sp' });
  const srcId = created.body?.id ?? created.body?.data?.id;
  check('SP fixture 创建', !!srcId, srcId);
  db(`INSERT INTO "BatchRenderProject" (id, owner_id, list_id, template_id, state) VALUES ('e2e_fz_sp_${Date.now()}', 'dev_provider_001', 'e2e_frozen_list', '${srcId}', 'RENDERING');`);

  const detail = await call('GET', `/provider/works/${srcId}`, token);
  check('SP 详情 frozen=true', detail.body?.frozen === true);

  const save = await call('PUT', `/provider/works/${srcId}/draft`, token, { schema: { title: 'e2e-frozen-src-sp-edited', pages: [] } });
  check('SP 冻结作品保存草稿放行（200）', save.status === 200, `status=${save.status}`);

  const copy = await call('POST', `/provider/works/${srcId}/copy`, token);
  const copyId = copy.body?.id ?? copy.body?.data?.id;
  check('SP 创建副本 200/201', (copy.status === 200 || copy.status === 201) && !!copyId, copyId);
  const copyDetail = await call('GET', `/provider/works/${copyId}`, token);
  check('SP 副本未冻结', copyDetail.body?.frozen === false);
  check('SP 副本标题带后缀', (copyDetail.body?.title ?? '').endsWith('副本'), copyDetail.body?.title);

  // 列表 frozen 标记（provider catalog）
  const catalog = await call('GET', '/provider/catalog?kind=work', token);
  const row = (catalog.body?.items ?? []).find((r) => r.id === srcId);
  check('provider/catalog 行 frozen=true', row?.frozen === true);

  // 清理：先解绑再删（delete 冻结闸门保留，见上）
  db(`DELETE FROM "BatchRenderProject" WHERE template_id='${srcId}' AND list_id='e2e_frozen_list'; DELETE FROM "ProjectVersion" WHERE "projectId" IN ('${srcId}','${copyId}');`);
  await call('DELETE', `/provider/works/${srcId}`, token).catch(() => {});
  if (copyId) await call('DELETE', `/provider/works/${copyId}`, token).catch(() => {});
  console.log('  fixture 已清理');
}

// ── 场景 3：ADMIN 视察视角复制（subject 归属）──
{
  const admin = await login('phone', '13800000002', 'dev123456');
  // 取 alice 的一个冻结作品，用 ADMIN+subject 复制 → 副本应归属 alice
  const frozenId = db(`SELECT p.id FROM "Project" p JOIN "User" u ON u.id=p."userId" WHERE u.phone='13900001001' AND EXISTS(SELECT 1 FROM "BatchRenderProject" b WHERE b.template_id=p.id AND b.state<>'DRAFT') ORDER BY p."updatedAt" DESC LIMIT 1;`);
  if (!frozenId) { check('ADMIN 视察复制（无冻结 fixture，跳过）', true); }
  else {
    const copy = await call('POST', `/provider/works/${frozenId}/copy?subject=${db(`SELECT id FROM "User" WHERE phone='13900001001';`)}`, admin);
    const copyId = copy.body?.id ?? copy.body?.data?.id;
    check('ADMIN+subject 创建副本 200/201', (copy.status === 200 || copy.status === 201) && !!copyId, copyId);
    if (copyId) {
      const owner = db(`SELECT "userId" FROM "Project" WHERE id='${copyId}';`);
      const aliceId = db(`SELECT id FROM "User" WHERE phone='13900001001';`);
      check('副本归属被视察用户（非 ADMIN）', owner === aliceId, `owner=${owner}`);
      const c = await call('DELETE', `/projects/${copyId}`, admin).catch(() => ({}));
      // ADMIN 删他人作品需 subject；web 域 delete 仅本人 → 用 provider 域删
      if (c.status !== 200) await call('DELETE', `/provider/works/${copyId}?subject=${aliceId}`, admin).catch(() => {});
      console.log('  ADMIN 视察副本已清理');
    }
  }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n总计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length}`);
process.exit(failed.length ? 1 : 0);
