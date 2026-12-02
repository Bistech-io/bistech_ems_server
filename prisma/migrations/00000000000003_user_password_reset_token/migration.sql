-- AlterTable: add password reset token hash and expiry to users
ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "password_reset_token_hash" TEXT,
  ADD COLUMN IF NOT EXISTS "password_reset_expires_at" TIMESTAMPTZ;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "users_password_reset_token_hash_idx"
  ON "users"("password_reset_token_hash");
