-- 平台标准字典（部门名称 / 角色名称 / 岗位名称 / 键值对）
CREATE TABLE "platform_dict" (
  "id" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "value" TEXT,
  "org_type" TEXT,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "remark" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "platform_dict_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "platform_dict_category_code_key" ON "platform_dict"("category", "code");
CREATE INDEX "platform_dict_category_status_idx" ON "platform_dict"("category", "status");
