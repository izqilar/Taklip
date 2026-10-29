-- 名单物化溯源（2026-10-24）：GuestList.sourceCircleId
-- 「从社交圈创建名单」与「共享圈物化为代客名单」产生的名单打上来源圈 id，
-- 使批量生成②「宾客名单选择」弹窗能识别物化名单：代客归属下「自建代客名单」分组
-- 剔除来源圈仍存在有效共享的名单，共享圈仅出现在「共享名单」分组，消除同名单跨组重复展示。
-- 无外键 DDL（本项目迁移惯例：关系完整性由应用层保证，物理删除走显式 deleteMany）。
ALTER TABLE "GuestList" ADD COLUMN "source_circle_id" TEXT;

-- 物化名单按来源圈反查（批量生成② 弹窗分组去重 / 详情页合并）
CREATE INDEX "GuestList_source_circle_id_idx" ON "GuestList"("source_circle_id");
