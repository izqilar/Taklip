-- 组织与权限治理改造（阶段二~四）· 岗位字典 / 角色模板 / 组织部门树
-- 关联文档：docs/组织与权限治理改造方案.md
-- 铁律：手写 SQL → db execute → migrate resolve → generate，禁 migrate dev。
-- 本表用 @@map snake_case；OrgStaff 无 @@map（PascalCase 表名 + snake_case 列）。

-- 1) 岗位字典
CREATE TABLE IF NOT EXISTS "org_post" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "org_type" TEXT NOT NULL,
  "service_type" TEXT,
  "sort" INTEGER NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "builtin" BOOLEAN NOT NULL DEFAULT false,
  "perms" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "data_scope" TEXT NOT NULL DEFAULT 'self',
  "remark" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "org_post_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "org_post_code_key" ON "org_post"("code");
CREATE INDEX IF NOT EXISTS "org_post_org_type_service_type_status_idx" ON "org_post"("org_type","service_type","status");

-- 2) 角色模板
CREATE TABLE IF NOT EXISTS "staff_role_template" (
  "id" TEXT NOT NULL,
  "org_type" TEXT NOT NULL,
  "org_id" TEXT,
  "name" TEXT NOT NULL,
  "staff_role" TEXT NOT NULL,
  "service_type" TEXT,
  "func_perms" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "data_scope" TEXT NOT NULL DEFAULT 'self',
  "is_default" BOOLEAN NOT NULL DEFAULT false,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "remark" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "staff_role_template_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "staff_role_template_org_type_org_id_name_key" ON "staff_role_template"("org_type","org_id","name");
CREATE INDEX IF NOT EXISTS "staff_role_template_org_type_org_id_status_idx" ON "staff_role_template"("org_type","org_id","status");

-- 3) 组织部门树
CREATE TABLE IF NOT EXISTS "org_dept" (
  "id" TEXT NOT NULL,
  "org_type" TEXT NOT NULL,
  "org_id" TEXT NOT NULL,
  "parent_id" TEXT,
  "ancestors" TEXT NOT NULL DEFAULT '',
  "name" TEXT NOT NULL,
  "order_num" INTEGER NOT NULL DEFAULT 0,
  "leader_staff_id" TEXT,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "org_dept_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "org_dept_org_type_org_id_parent_id_name_key" ON "org_dept"("org_type","org_id","parent_id","name");
CREATE INDEX IF NOT EXISTS "org_dept_org_type_org_id_ancestors_idx" ON "org_dept"("org_type","org_id","ancestors");

-- 4) OrgStaff 增量列（软引用，无 FK）
ALTER TABLE "OrgStaff"
  ADD COLUMN IF NOT EXISTS "dept_id" TEXT,
  ADD COLUMN IF NOT EXISTS "template_id" TEXT;
