-- Add new cozy desk item enum values
ALTER TYPE "RemoteAvatarDeskItem" ADD VALUE IF NOT EXISTS 'clock';
ALTER TYPE "RemoteAvatarDeskItem" ADD VALUE IF NOT EXISTS 'calendar';
ALTER TYPE "RemoteAvatarDeskItem" ADD VALUE IF NOT EXISTS 'notebook_stack';
ALTER TYPE "RemoteAvatarDeskItem" ADD VALUE IF NOT EXISTS 'water_bottle';

-- Rename male hair style enum values (remove "babri_" prefix)
ALTER TYPE "RemoteAvatarHairStyle" RENAME VALUE 'babri_small' TO 'small';
ALTER TYPE "RemoteAvatarHairStyle" RENAME VALUE 'babri_medium' TO 'medium';
ALTER TYPE "RemoteAvatarHairStyle" RENAME VALUE 'babri_big' TO 'big';

-- Add multi-prop desk_items array column and backfill any existing single desk_item
ALTER TABLE "avatar_preferences"
  ADD COLUMN IF NOT EXISTS "desk_items" "RemoteAvatarDeskItem"[] NOT NULL DEFAULT ARRAY[]::"RemoteAvatarDeskItem"[];

UPDATE "avatar_preferences"
SET "desk_items" = ARRAY["desk_item"]
WHERE "desk_item" IS NOT NULL AND cardinality("desk_items") = 0;
