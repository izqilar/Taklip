CREATE TABLE "AssetShare" (
  "id" TEXT NOT NULL,
  "asset_id" TEXT NOT NULL,
  "target_type" TEXT NOT NULL,
  "target_id" TEXT NOT NULL,
  "owner_id" TEXT NOT NULL,
  "shared_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revoked_at" TIMESTAMP(3),
  CONSTRAINT "AssetShare_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AssetShare_asset_id_target_type_target_id_key" ON "AssetShare" ("asset_id","target_type","target_id");
CREATE INDEX "AssetShare_target_id_target_type_revoked_at_idx" ON "AssetShare" ("target_id","target_type","revoked_at");
CREATE INDEX "AssetShare_owner_id_revoked_at_idx" ON "AssetShare" ("owner_id","revoked_at");
ALTER TABLE "AssetShare" ADD CONSTRAINT "AssetShare_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;
