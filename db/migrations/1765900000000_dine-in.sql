-- Up Migration
-- Dine-in service (D16): guest arrival tracking, a food menu, and how a bill was paid.

-- ---------------------------------------------------------------------------
-- Arrival tracking on reservations. The booking status (CONFIRMED / CANCELLED) is unchanged,
-- so reports and the overlap constraints behave exactly as before.
-- ---------------------------------------------------------------------------
ALTER TABLE reservations
  ADD COLUMN seated_at  timestamptz,
  ADD COLUMN left_at    timestamptz,
  ADD COLUMN no_show_at timestamptz,
  ADD CONSTRAINT reservations_arrival_consistent CHECK (
    (seated_at IS NULL OR no_show_at IS NULL)              -- a guest either came or didn't
    AND (left_at IS NULL OR seated_at IS NOT NULL)         -- only a seated guest can leave
    AND (left_at IS NULL OR left_at >= seated_at)
  ),
  ADD CONSTRAINT reservations_arrival_only_confirmed CHECK (
    status = 'CONFIRMED' OR (seated_at IS NULL AND no_show_at IS NULL)
  );

ALTER TABLE reservation_events DROP CONSTRAINT reservation_events_event_type_check;
ALTER TABLE reservation_events ADD CONSTRAINT reservation_events_event_type_check
  CHECK (event_type IN ('CREATED', 'CHANGED', 'CANCELLED', 'SEATED', 'NO_SHOW', 'COMPLETED'));

-- ---------------------------------------------------------------------------
-- Food menu. Bills still snapshot name and price on every line, so editing or
-- retiring a dish never changes an existing bill.
-- ---------------------------------------------------------------------------
CREATE TABLE menu_items (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  category   text NOT NULL CHECK (length(btrim(category)) BETWEEN 1 AND 40),
  price      numeric(12,2) NOT NULL CHECK (price > 0),
  is_active  boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX menu_items_name_unique ON menu_items (lower(name));

ALTER TABLE bill_items ADD COLUMN menu_item_id bigint REFERENCES menu_items (id);

-- ---------------------------------------------------------------------------
-- Payment method, recorded when an UNPAID bill becomes PAID (the bill trigger already
-- allows this column to change only during that transition, because the bill is UNPAID).
-- QR = the guest paid on the (simulated) pay page; older paid bills have no method recorded.
-- ---------------------------------------------------------------------------
CREATE TYPE payment_method AS ENUM ('CASH', 'CARD', 'QR');
ALTER TABLE bills
  ADD COLUMN payment_method payment_method,
  ADD CONSTRAINT bills_payment_method_consistent CHECK (payment_method IS NULL OR status = 'PAID');

-- Down Migration
ALTER TABLE bills DROP CONSTRAINT IF EXISTS bills_payment_method_consistent, DROP COLUMN IF EXISTS payment_method;
DROP TYPE IF EXISTS payment_method;
ALTER TABLE bill_items DROP COLUMN IF EXISTS menu_item_id;
DROP TABLE IF EXISTS menu_items;
ALTER TABLE reservation_events DROP CONSTRAINT reservation_events_event_type_check;
ALTER TABLE reservation_events ADD CONSTRAINT reservation_events_event_type_check
  CHECK (event_type IN ('CREATED', 'CHANGED', 'CANCELLED'));
ALTER TABLE reservations
  DROP CONSTRAINT IF EXISTS reservations_arrival_only_confirmed,
  DROP CONSTRAINT IF EXISTS reservations_arrival_consistent,
  DROP COLUMN IF EXISTS no_show_at,
  DROP COLUMN IF EXISTS left_at,
  DROP COLUMN IF EXISTS seated_at;
