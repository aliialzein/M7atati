-- Additive only. DO NOT APPLY without explicit database-owner approval.
CREATE TABLE "password_recoveries" (
  "id" UUID NOT NULL,
  "user_id" INTEGER NOT NULL,
  "token_hash" CHAR(64) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "consumed_at" TIMESTAMPTZ(3),
  CONSTRAINT "password_recoveries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "password_recoveries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "password_recoveries_expiry_check" CHECK ("expires_at" > "created_at"),
  CONSTRAINT "password_recoveries_consumption_check" CHECK ("consumed_at" IS NULL OR "consumed_at" >= "created_at"),
  CONSTRAINT "password_recoveries_hash_check" CHECK ("token_hash" ~ '^[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX "password_recoveries_user_id_key" ON "password_recoveries"("user_id");
CREATE UNIQUE INDEX "password_recoveries_token_hash_key" ON "password_recoveries"("token_hash");
CREATE INDEX "password_recoveries_expires_at_idx" ON "password_recoveries"("expires_at");
