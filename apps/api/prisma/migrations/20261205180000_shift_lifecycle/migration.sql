-- Preserve schedules; cancellation releases future work without deleting history.
ALTER TABLE "shifts" ADD COLUMN "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
                     ADD COLUMN "cancelled_at" TIMESTAMPTZ(3);
