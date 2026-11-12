-- 账户详情统一完善资料：身份证人像面 OCR 结构化字段（民族 / 出生日期 / 住址）
-- 幂等：全部使用 IF NOT EXISTS；表名 "User"（User 模型无 @@map）。
-- 出生日期存 TEXT，避免 DateTime 时区导致日期偏移；三列均允许为空（不是转正前置条件）。

ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "nation" TEXT,
  ADD COLUMN IF NOT EXISTS "id_card_birth_date" TEXT,
  ADD COLUMN IF NOT EXISTS "id_card_address" TEXT;
