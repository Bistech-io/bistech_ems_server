-- CreateTable
CREATE TABLE "food_menus" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "serving_date" DATE NOT NULL,
    "announced_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "food_menus_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "food_menu_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "menu_id" UUID NOT NULL,
    "position" SMALLINT NOT NULL,
    "dish" VARCHAR(40) NOT NULL,
    "custom_name" VARCHAR(40),
    "is_main" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "food_menu_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "food_menus_organization_id_id_key" ON "food_menus"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "food_menus_organization_id_serving_date_key" ON "food_menus"("organization_id", "serving_date");

-- CreateIndex
CREATE INDEX "food_menu_items_organization_id_menu_id_idx" ON "food_menu_items"("organization_id", "menu_id");

-- CreateIndex
CREATE UNIQUE INDEX "food_menu_items_menu_id_position_key" ON "food_menu_items"("menu_id", "position");

-- AddForeignKey
ALTER TABLE "food_menus" ADD CONSTRAINT "food_menus_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_menus" ADD CONSTRAINT "food_menus_organization_id_announced_by_fkey" FOREIGN KEY ("organization_id", "announced_by") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_menu_items" ADD CONSTRAINT "food_menu_items_organization_id_menu_id_fkey" FOREIGN KEY ("organization_id", "menu_id") REFERENCES "food_menus"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Install the set_updated_at() trigger and least-privilege grants for ems_app, when present
DO $$
BEGIN
  IF to_regprocedure('set_updated_at()') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS food_menus_set_updated_at ON food_menus;
    CREATE TRIGGER food_menus_set_updated_at BEFORE UPDATE ON food_menus
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ems_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON food_menus, food_menu_items TO ems_app;
  END IF;
END $$;
