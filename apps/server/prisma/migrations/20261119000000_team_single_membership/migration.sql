-- 入团用户身份改造 · 单团队约束 + 软退出留痕（2026-11-19）
-- 关联文档：docs/入团用户身份改造-标准化开发文档.md §9 / §12 / §13
-- 遵循铁律：手写 SQL → db execute → migrate resolve → generate，禁 migrate dev。
-- 注意：本表无 @@map，物理表名为 PascalCase "OrgStaff"；列名按 @map 为 snake_case。

-- 1) OrgStaff 新增退出时间列（软失效留痕，D-06）
ALTER TABLE "OrgStaff" ADD COLUMN IF NOT EXISTS "exited_at" TIMESTAMP(3);

-- 2) 存量清理：一个用户若存在多条「有效」成员关系（ACTIVE/PENDING），
--    只保留层级最高、同级取创建最早的一条，其余软失效为 EXITED（功能等同移除资格，保留审计）。
--    层级优先级：CONSOLE=3 > AGENT=2 > PROVIDER=1（全域 > 区域 > 单组织）。
--    置 EXITED 后不参与下面的 partial unique index，故约束可成功建立。
UPDATE "OrgStaff" s
SET "account_status" = 'EXITED',
    "exited_at" = NOW()
WHERE s."user_id" IS NOT NULL
  AND s."account_status" IN ('ACTIVE', 'PENDING')
  AND s."id" IN (
    SELECT "id" FROM (
      SELECT "id",
             ROW_NUMBER() OVER (
               PARTITION BY "user_id"
               ORDER BY
                 CASE "org_type" WHEN 'CONSOLE' THEN 3 WHEN 'AGENT' THEN 2 WHEN 'PROVIDER' THEN 1 ELSE 0 END DESC,
                 "created_at" ASC,
                 "id" ASC
             ) AS "rn"
      FROM "OrgStaff"
      WHERE "user_id" IS NOT NULL
        AND "account_status" IN ('ACTIVE', 'PENDING')
    ) ranked
    WHERE "rn" > 1
  );

-- 3) 单团队约束：同一用户全局至多一条有效成员关系（D-01）。
--    历史态 EXITED/DISABLED 不参与，故历史可追溯且允许重新入团。
CREATE UNIQUE INDEX IF NOT EXISTS "uq_org_staff_user_active"
  ON "OrgStaff" ("user_id")
  WHERE "account_status" IN ('ACTIVE', 'PENDING');
