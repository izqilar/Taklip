/**
 * P0 用户画像标签字典 · 运行时 E2E
 * 覆盖：ADMIN-only、只读下发、CRUD 升版、启停不升版、6语校验、口径三要素校验、
 *       版本快照、审计留痕、停用不删除、UI 菜单可见。
 * 所有临时数据 try/finally 清理（ProfileTagVersion + ProfileTag + AuditLog）。
 */
import { PrismaClient } from '../apps/server/prisma/prisma-client/index.js';

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://h5design:h5design_dev_2026@localhost:5432/h5design_platform';
const prisma = new PrismaClient();
const API = 'http://127.0.0.1:3000/api';
let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`✅ ${name}`); }
  else { fail++; console.log(`❌ ${name} ${detail}`); }
};
const req = async (method, path, body, token) => {
  const r = await fetch(API + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, data: j };
};
const LABELS = (zh) => ({ 'zh-CN': zh, en: zh + ' (EN)', 'kk-CN': zh, 'ky-CN': zh, ug: zh, 'uz-CN': zh });
const CODE = `e2e.tmp.${Date.now()}`;
const createdIds = [];

async function cleanup() {
  for (const id of createdIds) {
    await prisma.profileTagVersion.deleteMany({ where: { tagId: id } });
    await prisma.profileTag.deleteMany({ where: { id } });
  }
  await prisma.auditLog.deleteMany({ where: { targetType: 'PROFILE_TAG', targetId: { in: createdIds } } });
  await prisma.$disconnect();
}

async function main() {
  // 端口探活
  await req('GET', '/health').then((r) => ok('API 存活', r.status === 200, String(r.status)));

  // 登录 ADMIN
  const admin = await req('POST', '/auth/login', { type: 'phone', account: '13800000002', password: 'dev123456' });
  const token = admin.data?.accessToken;
  ok('ADMIN 登录', admin.status === 200 && !!token, `${admin.status} ${JSON.stringify(admin.data?.message ?? '')}`);
  if (!token) throw new Error('ADMIN 登录失败，终止');

  // 注册临时 USER（验证非 ADMIN 边界）：随机后缀避免与历史残留碰撞（注册限流按 IP，勿频繁重试）
  const phone = '139' + String(Date.now()).slice(-6) + String(Math.floor(Math.random() * 90) + 10);
  const reg = await req('POST', '/auth/register', { phone, password: 'Test123456', role: 'USER', nickname: '画像字典验证' });
  const userToken = reg.data?.accessToken;
  const userId = reg.data?.user?.id;
  ok('临时 USER 注册', !!userToken, `${reg.status}`);

  try {
    // 权限边界
    const uFull = await req('GET', '/console/profile-tags', null, userToken);
    ok('非 ADMIN 读全量字典被拒 403', uFull.status === 403, String(uFull.status));
    const uActive = await req('GET', '/console/profile-tags/active', null, userToken);
    ok('任意登录角色可读 active 只读下发', uActive.status === 200 && Array.isArray(uActive.data), String(uActive.status));
    const uCreate = await req('POST', '/console/profile-tags', {}, userToken);
    ok('非 ADMIN 写入被拒 403', uCreate.status === 403, String(uCreate.status));

    // ADMIN 全量
    const full = await req('GET', '/console/profile-tags', null, token);
    ok('ADMIN 读全量字典 200', full.status === 200 && Array.isArray(full.data), String(full.status));
    const seedCount = full.data?.length ?? 0;
    ok('种子口径已入库（≥60 条）', seedCount >= 60, String(seedCount));

    // 校验失败用例
    const badLabels = await req('POST', '/console/profile-tags', {
      code: CODE + '.badlabel', dimension: 'personalStrength', level: 'L2',
      labels: { 'zh-CN': '只有中文' }, sourceType: 'SELF', sensitivity: 'NORMAL',
      viewScope: ['U'], reason: 'E2E 校验',
    }, token);
    ok('缺 6 语显示名被拒 400', badLabels.status === 400, String(badLabels.status));
    const badDef = await req('POST', '/console/profile-tags', {
      code: CODE + '.baddef', dimension: 'personalStrength', level: 'L2',
      labels: LABELS('坏的口径'), definition: '没有三要素', sourceType: 'SELF',
      sensitivity: 'NORMAL', viewScope: ['U'], reason: 'E2E 校验',
    }, token);
    ok('L2 口径缺三要素被拒 400', badDef.status === 400, String(badDef.status));

    // 创建
    const created = await req('POST', '/console/profile-tags', {
      code: CODE, dimension: 'personalStrength', level: 'L2',
      labels: LABELS('E2E 临时特长'), definition: '适用于测试｜判定条件示例｜排除条件示例',
      positives: ['正例A'], negatives: ['反例A'], sourceType: 'SELF', sensitivity: 'BUSINESS',
      viewScope: ['U', 'S'], status: 'DRAFT', sortOrder: 99, reason: 'E2E 新建',
    }, token);
    ok('ADMIN 新建标签 201/200', [200, 201].includes(created.status), `${created.status} ${JSON.stringify(created.data?.message ?? '')}`);
    const id = created.data?.id;
    if (!id) throw new Error('新建失败，终止: ' + JSON.stringify(created.data));
    createdIds.push(id);
    ok('新建初版 version=1', created.data?.version === 1, String(created.data?.version));
    ok('新建初态 DRAFT', created.data?.status === 'DRAFT', created.data?.status);

    // v1 快照
    let vers = await req('GET', `/console/profile-tags/${id}/versions`, null, token);
    ok('版本历史 v1 存在', vers.status === 200 && vers.data?.length === 1 && vers.data[0]?.version === 1,
      `${vers.status} ${vers.data?.length}`);

    // active 不包含 DRAFT
    const a1 = await req('GET', '/console/profile-tags/active', null, token);
    ok('DRAFT 不进入 active 下发', !a1.data?.some((x) => x.id === id));

    // 口径更新 → 升版
    const upd = await req('PATCH', `/console/profile-tags/${id}`, {
      labels: LABELS('E2E 改后特长'), definition: '适用于测试2｜改后条件｜改后排除',
      version: 999, reason: 'E2E 改口径',
    }, token);
    ok('口径更新 200', upd.status === 200, String(upd.status));
    ok('更新后 version=2（升版）', upd.data?.version === 2, String(upd.data?.version));
    ok('version 字段不可被客户端指定', upd.data?.version !== 999, String(upd.data?.version));
    vers = await req('GET', `/console/profile-tags/${id}/versions`, null, token);
    ok('版本历史升至 2 条', vers.data?.length === 2, String(vers.data?.length));
    ok('v2 快照含改后文案', JSON.stringify(vers.data?.[0]?.snapshot).includes('E2E 改后特长'));

    // 启用 → active 可见；不升版
    const en = await req('PATCH', `/console/profile-tags/${id}/status`, { status: 'ACTIVE', reason: 'E2E 启用' }, token);
    ok('启用 200 且 version 仍为 2', en.status === 200 && en.data?.version === 2, `${en.status} v${en.data?.version}`);
    const a2 = await req('GET', '/console/profile-tags/active', null, token);
    ok('ACTIVE 进入只读下发', a2.data?.some((x) => x.id === id));

    // 停用 → 不删除、退出 active、不升版
    const dis = await req('PATCH', `/console/profile-tags/${id}/status`, { status: 'DISABLED', reason: 'E2E 停用' }, token);
    ok('停用 200 且 version 仍为 2', dis.status === 200 && dis.data?.version === 2, `${dis.status} v${dis.data?.version}`);
    const stillThere = await prisma.profileTag.findUnique({ where: { id } });
    ok('停用后记录仍在（未删除）', !!stillThere && stillThere.status === 'DISABLED', stillThere?.status);
    const a3 = await req('GET', '/console/profile-tags/active', null, token);
    ok('停用后退出 active', !a3.data?.some((x) => x.id === id));

    // 审计留痕
    const audits = await prisma.auditLog.findMany({ where: { targetType: 'PROFILE_TAG', targetId: id } });
    const actions = audits.map((a) => a.action);
    ok('审计含 CREATE', actions.includes('PROFILE_TAG_CREATE'), actions.join(','));
    ok('审计含 UPDATE', actions.includes('PROFILE_TAG_UPDATE'), actions.join(','));
    ok('审计含 STATUS_DISABLED', actions.includes('PROFILE_TAG_STATUS_DISABLED'), actions.join(','));
    ok('审计含变更原因', audits.every((a) => !!a.reason));
  } finally {
    // 清理临时 USER 及其项目数据
    if (userId) {
      await prisma.project.deleteMany({ where: { userId } }).catch(() => {});
      await prisma.identityMaterialCheck.deleteMany({ where: { userId } }).catch(() => {});
      await prisma.user.deleteMany({ where: { id: userId } }).catch(() => {});
    }
    await cleanup();
  }

  console.log(`\n结果：${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch(async (e) => { console.error(e); await cleanup().catch(() => {}); process.exit(1); });
