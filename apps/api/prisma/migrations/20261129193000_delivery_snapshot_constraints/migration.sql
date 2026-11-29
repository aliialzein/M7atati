BEGIN;
ALTER TABLE order_quotes DROP CONSTRAINT order_quotes_fulfillment_check;
ALTER TABLE order_quotes ADD CONSTRAINT order_quotes_fulfillment_check
 CHECK (fulfillment_type IN ('IN_STATION', 'PICKUP', 'OUT_OF_STATION'));
ALTER TABLE orders DROP CONSTRAINT orders_checkout_snapshot_check;
ALTER TABLE orders ADD CONSTRAINT orders_checkout_snapshot_check CHECK (
 quote_id IS NULL OR (
 currency IS NOT NULL AND currency IN ('USD', 'LBP') AND
 fulfillment_type IS NOT NULL AND fulfillment_type IN ('IN_STATION', 'PICKUP', 'OUT_OF_STATION') AND
 creation_key IS NOT NULL AND creation_request_hash IS NOT NULL AND
 unit_price_minor > 0 AND ordered_volume > 0 AND ordered_amount_minor > 0
 ));
ALTER TABLE orders ADD CONSTRAINT orders_delivery_details_check CHECK (
 fulfillment_type IS DISTINCT FROM 'OUT_OF_STATION' OR
 (user_id IS NOT NULL AND pump_id IS NULL AND delivery_address IS NOT NULL AND
  length(trim(delivery_address)) >= 5 AND customer_phone IS NOT NULL)
);
COMMIT;
