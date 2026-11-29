BEGIN;
-- No historical orders/payments are reclassified or backfilled.
ALTER TABLE orders ADD COLUMN payment_method TEXT,
 ADD COLUMN delivery_address TEXT, ADD COLUMN delivery_instructions TEXT,
 ADD COLUMN completed_at TIMESTAMPTZ(3);
ALTER TABLE payments ADD COLUMN attempt_key UUID,
 ADD COLUMN checkout_session_id TEXT, ADD COLUMN payment_intent_id TEXT,
 ADD COLUMN checkout_url TEXT, ADD COLUMN checkout_expires_at TIMESTAMPTZ(3),
 ADD COLUMN checkout_request JSONB;
CREATE UNIQUE INDEX payments_attempt_key_key ON payments(attempt_key);
CREATE UNIQUE INDEX payments_checkout_session_id_key ON payments(checkout_session_id);
CREATE UNIQUE INDEX payments_payment_intent_id_key ON payments(payment_intent_id);
CREATE UNIQUE INDEX payments_active_stripe_order_key ON payments(order_id)
 WHERE provider = 'STRIPE' AND status IN ('PENDING', 'PAID');
CREATE TABLE stripe_events (
 id TEXT PRIMARY KEY, payment_id INTEGER NOT NULL REFERENCES payments(id) ON DELETE RESTRICT,
 type TEXT NOT NULL, created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE payments DROP CONSTRAINT payments_cash_confirmation_check;
ALTER TABLE payments ADD CONSTRAINT payments_cash_confirmation_check CHECK (
 (confirmed_at IS NULL AND confirmed_by_id IS NULL) OR
 (confirmed_at IS NOT NULL AND confirmed_by_id IS NOT NULL AND method = 'CASH'
  AND status = 'CONFIRMED' AND currency IN ('USD','LBP') AND amount_minor > 0 AND captured_minor = amount_minor) OR
 (confirmed_at IS NOT NULL AND confirmed_by_id IS NULL AND method = 'CARD' AND provider = 'STRIPE'
  AND status = 'PAID' AND currency = 'USD' AND amount_minor >= 50 AND captured_minor = amount_minor
  AND checkout_session_id IS NOT NULL AND payment_intent_id IS NOT NULL)
);
ALTER TABLE orders DROP CONSTRAINT orders_active_pump_required_check;
ALTER TABLE orders ADD CONSTRAINT orders_active_pump_required_check CHECK (
 status NOT IN ('PENDING','IN_PROGRESS') OR pump_id IS NOT NULL OR fulfillment_type = 'OUT_OF_STATION'
);
-- Card orders identify a pump; they do not reserve or operate physical equipment.
-- Preserve exclusive reservations for the existing cash workflow.
DROP INDEX orders_active_pump_key;
CREATE UNIQUE INDEX orders_active_pump_key ON orders(pump_id)
 WHERE status IN ('PENDING','IN_PROGRESS') AND payment_method IS DISTINCT FROM 'CARD';
COMMIT;
