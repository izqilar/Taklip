CREATE TABLE "AssetShareHide" (
  "id" TEXT NOT NULL,
  "share_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "hidden_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AssetShareHide_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AssetShareHide_share_id_user_id_key" ON "AssetShareHide"("share_id","user_id");
CREATE INDEX "AssetShareHide_user_id_idx" ON "AssetShareHide"("user_id");
ALTER TABLE "AssetShareHide" ADD CONSTRAINT "AssetShareHide_share_id_fkey" FOREIGN KEY ("share_id") REFERENCES "AssetShare"("id") ON DELETE CASCADE ON UPDATE CASCADE;
