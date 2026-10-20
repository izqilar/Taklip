-- 社交圈体系补充：User.member_level 由 TEXT 转为 MemberLevel 枚举（2026-10-19）
--
-- 背景：20261019100000 建列时用 TEXT 落库（避免枚举依赖），schema 侧声明为
-- Prisma 枚举 MemberLevel。本迁移把列类型收敛为枚举，获得类型安全与取值约束。
-- 全部幂等。

-- ==== STMT 1 ==== 创建枚举类型（已存在则跳过）
DO $$ BEGIN
  CREATE TYPE "MemberLevel" AS ENUM ('PROVISIONAL', 'FORMAL');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- ==== STMT 2 ==== 列类型转换（现有值均为 PROVISIONAL，可安全转换）
ALTER TABLE "User" ALTER COLUMN "member_level" DROP DEFAULT;
ALTER TABLE "User" ALTER COLUMN "member_level" TYPE "MemberLevel" USING ("member_level"::text::"MemberLevel");
ALTER TABLE "User" ALTER COLUMN "member_level" SET DEFAULT 'PROVISIONAL';
