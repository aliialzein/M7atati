-- No prices, orders or payments are rewritten. Existing prices remain MANUAL.
CREATE TABLE "pricing_policies" (
  "fuel_type_id" INTEGER NOT NULL REFERENCES "fuel_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "currency" VARCHAR(3) NOT NULL CHECK ("currency" IN ('USD','LBP')),
  "mode" TEXT NOT NULL DEFAULT 'MANUAL' CHECK ("mode" IN ('MANUAL','AUTOMATIC')),
  "markup_bps" INTEGER CHECK ("markup_bps" BETWEEN 0 AND 100000),
  "series_key" VARCHAR(256),
  "version" INTEGER NOT NULL DEFAULT 0 CHECK ("version" >= 0),
  "updated_by" INTEGER NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  "last_reference_at" DATE,
  "last_reference_id" INTEGER,
  "last_applied_version" INTEGER,
  PRIMARY KEY ("fuel_type_id","currency"),
  CONSTRAINT "pricing_policies_auto_contract" CHECK ("mode" = 'MANUAL' OR ("currency" = 'LBP' AND "markup_bps" IS NOT NULL AND "series_key" IS NOT NULL AND length("series_key") > 0))
);
ALTER TABLE "selling_prices" ADD COLUMN "origin" TEXT NOT NULL DEFAULT 'MANUAL' CHECK ("origin" IN ('MANUAL','AUTOMATIC')),
  ADD COLUMN "reference_price_id" INTEGER REFERENCES "fuel_prices"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD COLUMN "policy_version" INTEGER;
ALTER TABLE "selling_prices" ADD CONSTRAINT "selling_prices_auto_contract" CHECK ("origin" = 'MANUAL' OR ("reference_price_id" IS NOT NULL AND "policy_version" IS NOT NULL));
CREATE UNIQUE INDEX "selling_prices_auto_observation_key" ON "selling_prices"("fuel_type_id","currency","reference_price_id","policy_version");
ALTER TABLE "fuel_price_refreshes" ADD COLUMN "last_attempt_at" TIMESTAMPTZ(3),
  ADD COLUMN "last_succeeded_at" TIMESTAMPTZ(3), ADD COLUMN "status" TEXT NOT NULL DEFAULT 'NEVER';
