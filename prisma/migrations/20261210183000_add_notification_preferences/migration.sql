-- Add per-user notification preferences (category mutes, email opt-in, digest cadence)

CREATE TABLE IF NOT EXISTS "notification_preferences" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "muted_categories" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "email_enabled" BOOLEAN NOT NULL DEFAULT true,
    "digest_mode" TEXT NOT NULL DEFAULT 'immediate',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "notification_preferences_user_id_key" ON "notification_preferences"("user_id");
CREATE UNIQUE INDEX IF NOT EXISTS "notification_preferences_organization_id_user_id_key" ON "notification_preferences"("organization_id", "user_id");
CREATE INDEX IF NOT EXISTS "notification_preferences_organization_id_digest_mode_idx" ON "notification_preferences"("organization_id", "digest_mode");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'notification_preferences_organization_id_user_id_fkey'
  ) THEN
    ALTER TABLE "notification_preferences"
      ADD CONSTRAINT "notification_preferences_organization_id_user_id_fkey"
      FOREIGN KEY ("organization_id", "user_id") REFERENCES "users"("organization_id", "id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
