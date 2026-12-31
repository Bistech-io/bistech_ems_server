-- CreateEnum
CREATE TYPE "RemoteDeskStatus" AS ENUM ('active', 'brb', 'in_call', 'prayer', 'lunch', 'meeting', 'dnd');

-- CreateEnum
CREATE TYPE "RemoteAvatarGenderSet" AS ENUM ('male', 'female');

-- CreateEnum
CREATE TYPE "RemoteAvatarHairStyle" AS ENUM ('babri_small', 'babri_medium', 'babri_big', 'female_long', 'female_bun');

-- CreateEnum
CREATE TYPE "RemoteAvatarHairColor" AS ENUM ('black', 'dark_brown', 'brown', 'grey');

-- CreateEnum
CREATE TYPE "RemoteAvatarHeadCovering" AS ENUM ('none', 'tupi', 'cap', 'hijab', 'orna');

-- CreateEnum
CREATE TYPE "RemoteAvatarDressStyle" AS ENUM ('shirt', 'tshirt', 'panjabi', 'kameez', 'kurti', 'abaya');

-- CreateEnum
CREATE TYPE "RemoteAvatarDressColor" AS ENUM ('white', 'sky', 'navy', 'maroon', 'green', 'mustard', 'grey', 'black');

-- CreateEnum
CREATE TYPE "RemoteAvatarDeskItem" AS ENUM ('plant', 'rubiks_cube', 'toy_car', 'coffee_mug', 'table_lamp', 'pen_pot');

-- CreateTable
CREATE TABLE "avatar_preferences" (
    "employee_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "gender_set" "RemoteAvatarGenderSet" NOT NULL DEFAULT 'male',
    "hair_style" "RemoteAvatarHairStyle" NOT NULL,
    "hair_color" "RemoteAvatarHairColor" NOT NULL DEFAULT 'black',
    "head_covering" "RemoteAvatarHeadCovering" NOT NULL DEFAULT 'none',
    "dress_style" "RemoteAvatarDressStyle" NOT NULL,
    "dress_color" "RemoteAvatarDressColor" NOT NULL,
    "desk_item" "RemoteAvatarDeskItem",
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "avatar_preferences_pkey" PRIMARY KEY ("employee_id")
);

-- CreateTable
CREATE TABLE "remote_desks" (
    "employee_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "department_id" UUID,
    "team_id" UUID,
    "status" "RemoteDeskStatus" NOT NULL DEFAULT 'active',
    "status_updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "brb_until" TIMESTAMPTZ,
    "talk_text" VARCHAR(80),
    "talk_until" TIMESTAMPTZ,
    "note" VARCHAR(100),
    "note_expires_at" TIMESTAMPTZ,
    "reserved_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "remote_desks_pkey" PRIMARY KEY ("employee_id")
);

-- CreateTable
CREATE TABLE "workspace_meta" (
    "organization_id" UUID NOT NULL,
    "workspace_version" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workspace_meta_pkey" PRIMARY KEY ("organization_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "avatar_preferences_organization_id_employee_id_key" ON "avatar_preferences"("organization_id", "employee_id");

-- CreateIndex
CREATE INDEX "remote_desks_organization_id_reserved_at_idx" ON "remote_desks"("organization_id", "reserved_at");

-- CreateIndex
CREATE UNIQUE INDEX "remote_desks_organization_id_employee_id_key" ON "remote_desks"("organization_id", "employee_id");

-- AddForeignKey
ALTER TABLE "avatar_preferences" ADD CONSTRAINT "avatar_preferences_organization_id_employee_id_fkey" FOREIGN KEY ("organization_id", "employee_id") REFERENCES "employees"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "avatar_preferences" ADD CONSTRAINT "avatar_preferences_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "remote_desks" ADD CONSTRAINT "remote_desks_organization_id_employee_id_fkey" FOREIGN KEY ("organization_id", "employee_id") REFERENCES "employees"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "remote_desks" ADD CONSTRAINT "remote_desks_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "remote_desks" ADD CONSTRAINT "remote_desks_organization_id_department_id_fkey" FOREIGN KEY ("organization_id", "department_id") REFERENCES "departments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "remote_desks" ADD CONSTRAINT "remote_desks_organization_id_team_id_fkey" FOREIGN KEY ("organization_id", "team_id") REFERENCES "teams"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_meta" ADD CONSTRAINT "workspace_meta_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Install set_updated_at() triggers & conditional least-privilege grants for ems_app (no audit/history triggers)
DO $$
DECLARE t text;
BEGIN
  IF to_regprocedure('set_updated_at()') IS NOT NULL THEN
    FOREACH t IN ARRAY ARRAY['avatar_preferences', 'remote_desks', 'workspace_meta'] LOOP
      EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_set_updated_at', t);
      EXECUTE format(
        'CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()',
        t || '_set_updated_at', t
      );
    END LOOP;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ems_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON avatar_preferences, remote_desks, workspace_meta TO ems_app;
  END IF;
END $$;
