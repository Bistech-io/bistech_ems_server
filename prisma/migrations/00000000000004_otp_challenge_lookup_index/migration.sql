-- CreateIndex: optimize active OTP lookups and prior challenge invalidation per user and purpose
CREATE INDEX IF NOT EXISTS "otp_challenges_organization_id_user_id_purpose_consumed_at_idx"
  ON "otp_challenges"("organization_id", "user_id", "purpose", "consumed_at");
