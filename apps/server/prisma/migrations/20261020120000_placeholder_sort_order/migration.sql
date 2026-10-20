-- 占位符注册表：新增「序号」列（2026-10-20）
-- 语义：运营端可输入序号调整排序位置；序号 1..N 唯一且连续，插入式重排由服务层事务保证。
-- 存量回填：按 created_at 升序（同级以 id 兜底）依次编号 1..N，与列表原有展示顺序一致。

ALTER TABLE "PlaceholderRegistry" ADD COLUMN "sort_order" INTEGER;

WITH ranked AS (
  SELECT id, ROW_NUMBER() OVER (ORDER BY created_at ASC, id ASC) AS rn
  FROM "PlaceholderRegistry"
)
UPDATE "PlaceholderRegistry" AS p
SET "sort_order" = r.rn
FROM ranked AS r
WHERE p.id = r.id;

-- 空表场景兜底：保证列非空约束可加
UPDATE "PlaceholderRegistry" SET "sort_order" = 0 WHERE "sort_order" IS NULL;

ALTER TABLE "PlaceholderRegistry" ALTER COLUMN "sort_order" SET NOT NULL;

-- 唯一约束：序号不可重复（服务层重排走两段式更新，规避瞬时冲突）
CREATE UNIQUE INDEX "PlaceholderRegistry_sort_order_key" ON "PlaceholderRegistry"("sort_order");
