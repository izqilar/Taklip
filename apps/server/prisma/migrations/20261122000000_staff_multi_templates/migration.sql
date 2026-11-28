-- 员工承担角色多选（员工管理 v3）
-- 关联需求：员工管理「承担角色」由单选改造为多选下拉；权限单一真源=角色管理。
-- 兼容：保留 template_id（写入首项），新增 template_ids 承载完整多选集合。
-- 铁律：手写 SQL → db execute → migrate resolve → generate，禁 migrate dev。

ALTER TABLE "OrgStaff"
  ADD COLUMN IF NOT EXISTS "template_ids" TEXT[] NOT NULL DEFAULT '{}';
