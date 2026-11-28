-- 部门管理模块字段补全（标准化开发文档 v1.1 · P0 数据层）
-- 关联文档：docs/部门管理模块-标准化开发文档.md
-- 铁律：手写 SQL → db execute → migrate resolve → generate，禁 migrate dev。
-- org_dept 表 @@map snake_case，故列名 snake_case。
-- 负责人 leader=姓名文本；部门邮箱 email 由负责人 User.email 联动或手填；不新增 userId 列。

ALTER TABLE "org_dept"
  ADD COLUMN IF NOT EXISTS "leader" TEXT,
  ADD COLUMN IF NOT EXISTS "phone"  TEXT,
  ADD COLUMN IF NOT EXISTS "email"  TEXT,
  ADD COLUMN IF NOT EXISTS "remark" TEXT;
