-- Separate Public Board storage into dedicated tables:
--   1. board_notices      (official pinned notices with optional pin_expires_at timeout)
--   2. board_opinions     (employee opinions / issues / suggestions)
--   3. board_sticky_notes (small sticky-note replies attached to either a notice or an opinion)
--
-- Safely backfills any existing rows from feedback_items and feedback_comments
-- before dropping the legacy combined tables, and installs updated_at triggers
-- plus least-privilege grants for ems_app.

-- CreateTable
CREATE TABLE "board_notices" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "submitted_by" UUID NOT NULL,
    "category" "FeedbackCategory" NOT NULL DEFAULT 'general',
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" "FeedbackStatus" NOT NULL DEFAULT 'open',
    "resolution_note" TEXT,
    "handled_by" UUID,
    "handled_at" TIMESTAMPTZ,
    "pin_expires_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "board_notices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "board_opinions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "submitted_by" UUID NOT NULL,
    "kind" "FeedbackKind" NOT NULL DEFAULT 'suggestion',
    "category" "FeedbackCategory" NOT NULL DEFAULT 'general',
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" "FeedbackStatus" NOT NULL DEFAULT 'open',
    "resolution_note" TEXT,
    "handled_by" UUID,
    "handled_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "board_opinions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "board_sticky_notes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "notice_id" UUID,
    "opinion_id" UUID,
    "author_user_id" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "board_sticky_notes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "board_sticky_notes_parent_xor_chk" CHECK (("notice_id" IS NOT NULL) <> ("opinion_id" IS NOT NULL))
);

-- CreateIndex
CREATE INDEX "board_notices_organization_id_created_at_idx" ON "board_notices"("organization_id", "created_at" DESC);
CREATE INDEX "board_notices_organization_id_pin_expires_at_idx" ON "board_notices"("organization_id", "pin_expires_at");
CREATE INDEX "board_notices_submitted_by_created_at_idx" ON "board_notices"("submitted_by", "created_at" DESC);
CREATE UNIQUE INDEX "board_notices_organization_id_id_key" ON "board_notices"("organization_id", "id");

CREATE INDEX "board_opinions_organization_id_status_created_at_idx" ON "board_opinions"("organization_id", "status", "created_at" DESC);
CREATE INDEX "board_opinions_organization_id_created_at_idx" ON "board_opinions"("organization_id", "created_at" DESC);
CREATE INDEX "board_opinions_submitted_by_created_at_idx" ON "board_opinions"("submitted_by", "created_at" DESC);
CREATE UNIQUE INDEX "board_opinions_organization_id_id_key" ON "board_opinions"("organization_id", "id");

CREATE INDEX "board_sticky_notes_notice_id_created_at_id_idx" ON "board_sticky_notes"("notice_id", "created_at", "id");
CREATE INDEX "board_sticky_notes_opinion_id_created_at_id_idx" ON "board_sticky_notes"("opinion_id", "created_at", "id");

-- AddForeignKey
ALTER TABLE "board_notices" ADD CONSTRAINT "board_notices_organization_id_submitted_by_fkey"
    FOREIGN KEY ("organization_id", "submitted_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "board_notices" ADD CONSTRAINT "board_notices_organization_id_handled_by_fkey"
    FOREIGN KEY ("organization_id", "handled_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "board_opinions" ADD CONSTRAINT "board_opinions_organization_id_submitted_by_fkey"
    FOREIGN KEY ("organization_id", "submitted_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "board_opinions" ADD CONSTRAINT "board_opinions_organization_id_handled_by_fkey"
    FOREIGN KEY ("organization_id", "handled_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "board_sticky_notes" ADD CONSTRAINT "board_sticky_notes_organization_id_notice_id_fkey"
    FOREIGN KEY ("organization_id", "notice_id") REFERENCES "board_notices"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "board_sticky_notes" ADD CONSTRAINT "board_sticky_notes_organization_id_opinion_id_fkey"
    FOREIGN KEY ("organization_id", "opinion_id") REFERENCES "board_opinions"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "board_sticky_notes" ADD CONSTRAINT "board_sticky_notes_organization_id_author_user_id_fkey"
    FOREIGN KEY ("organization_id", "author_user_id") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Backfill existing data from legacy feedback_items & feedback_comments (preserving IDs & timestamps)
DO $$
BEGIN
  IF to_regclass('public.feedback_items') IS NOT NULL THEN
    INSERT INTO "board_notices" (
      "id", "organization_id", "submitted_by", "category", "subject", "body",
      "status", "resolution_note", "handled_by", "handled_at", "pin_expires_at",
      "created_at", "updated_at"
    )
    SELECT
      "id", "organization_id", "submitted_by", "category", "subject", "body",
      "status", "resolution_note", "handled_by", "handled_at", NULL,
      "created_at", "updated_at"
    FROM "feedback_items"
    WHERE "is_notice" = TRUE
    ON CONFLICT ("id") DO NOTHING;

    INSERT INTO "board_opinions" (
      "id", "organization_id", "submitted_by", "kind", "category", "subject", "body",
      "status", "resolution_note", "handled_by", "handled_at",
      "created_at", "updated_at"
    )
    SELECT
      "id", "organization_id", "submitted_by", "kind", "category", "subject", "body",
      "status", "resolution_note", "handled_by", "handled_at",
      "created_at", "updated_at"
    FROM "feedback_items"
    WHERE "is_notice" = FALSE
    ON CONFLICT ("id") DO NOTHING;
  END IF;

  IF to_regclass('public.feedback_comments') IS NOT NULL THEN
    INSERT INTO "board_sticky_notes" (
      "id", "organization_id", "notice_id", "opinion_id", "author_user_id",
      "body", "created_at", "updated_at"
    )
    SELECT
      fc."id",
      fc."organization_id",
      CASE WHEN bn."id" IS NOT NULL THEN fc."feedback_id" ELSE NULL END,
      CASE WHEN bo."id" IS NOT NULL THEN fc."feedback_id" ELSE NULL END,
      fc."author_user_id",
      fc."body",
      fc."created_at",
      fc."updated_at"
    FROM "feedback_comments" fc
    LEFT JOIN "board_notices" bn
      ON bn."organization_id" = fc."organization_id" AND bn."id" = fc."feedback_id"
    LEFT JOIN "board_opinions" bo
      ON bo."organization_id" = fc."organization_id" AND bo."id" = fc."feedback_id"
    WHERE bn."id" IS NOT NULL OR bo."id" IS NOT NULL
    ON CONFLICT ("id") DO NOTHING;
  END IF;
END $$;

-- Drop legacy combined tables after backfill
DROP TABLE IF EXISTS "feedback_comments";
DROP TABLE IF EXISTS "feedback_items";

-- Install set_updated_at() triggers & conditional least-privilege grants for ems_app
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['board_notices', 'board_opinions', 'board_sticky_notes'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_set_updated_at', t);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()',
      t || '_set_updated_at', t
    );
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ems_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON board_notices, board_opinions, board_sticky_notes TO ems_app;
  END IF;
END $$;
