-- 业务申请表单「主体资质材料」↔ 账户详情「身份认证资料」共用同一张 User 表。
-- 新增证件有效期 / 长期有效两列（原「身份认证资料」六字段已在同一表，禁止另建资料表）。
-- 幂等：使用 IF NOT EXISTS；表名 "User"（User 模型无 @@map）。
-- 有效期存 TEXT（YYYY-MM-DD 或「长期」语义由布尔列表达），不引入时区偏移。

ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "id_card_expire" TEXT,
  ADD COLUMN IF NOT EXISTS "id_card_long_term" BOOLEAN NOT NULL DEFAULT false;
