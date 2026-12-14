-- Up Migration
-- Restaurant Dashboard & Reservation System: initial schema.
-- Integrity rules that matter most (overlaps, roles, bill immutability) are enforced HERE,
-- in the database, so no code path or race condition can bypass them.

CREATE EXTENSION IF NOT EXISTS btree_gist;   -- lets exclusion constraints combine "=" with range "&&"

-- ---------------------------------------------------------------------------
-- Users & roles (D7)
-- ---------------------------------------------------------------------------
CREATE TYPE user_role AS ENUM ('ADMIN', 'WAITER', 'CUSTOMER');

CREATE TABLE users (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email          text NOT NULL,
  full_name      text NOT NULL,
  phone          text,
  password_hash  text NOT NULL,
  role           user_role NOT NULL,
  is_active      boolean NOT NULL DEFAULT true,
  deactivated_at timestamptz,
  created_by     bigint REFERENCES users (id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_email_lowercase CHECK (email = lower(email)),
  CONSTRAINT users_active_consistent CHECK (is_active = (deactivated_at IS NULL)),
  -- Target of composite foreign keys that pin a referenced user to one role.
  CONSTRAINT users_id_role_key UNIQUE (id, role)
);
-- Case-insensitive email uniqueness (emails are also stored lowercase).
CREATE UNIQUE INDEX users_email_unique ON users (lower(email));

-- Roles are immutable in this version (D7 rule 11).
CREATE FUNCTION forbid_role_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'User roles are immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER users_role_immutable BEFORE UPDATE OF role ON users
  FOR EACH ROW EXECUTE FUNCTION forbid_role_change();

CREATE TABLE refresh_sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     bigint NOT NULL REFERENCES users (id),
  token_hash  text NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  replaced_by uuid REFERENCES refresh_sessions (id)
);
CREATE INDEX refresh_sessions_user_idx ON refresh_sessions (user_id) WHERE revoked_at IS NULL;

-- ---------------------------------------------------------------------------
-- Restaurant settings (single row) (D1, D2, D5)
-- ---------------------------------------------------------------------------
CREATE TABLE restaurant_settings (
  id                       smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  opening_time             time NOT NULL DEFAULT '12:00',
  closing_time             time NOT NULL DEFAULT '23:00',
  slot_minutes             integer NOT NULL DEFAULT 30 CHECK (slot_minutes IN (15, 30, 60)),
  default_duration_minutes integer NOT NULL DEFAULT 120
                           CHECK (default_duration_minutes BETWEEN 30 AND 360 AND default_duration_minutes % 15 = 0),
  min_lead_minutes         integer NOT NULL DEFAULT 30 CHECK (min_lead_minutes >= 0),
  max_advance_days         integer NOT NULL DEFAULT 60 CHECK (max_advance_days BETWEEN 1 AND 365),
  tax_rate_percent         numeric(5,2) NOT NULL DEFAULT 5.00 CHECK (tax_rate_percent BETWEEN 0 AND 100),
  updated_by               bigint REFERENCES users (id),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT settings_hours_valid CHECK (opening_time < closing_time)
);
INSERT INTO restaurant_settings DEFAULT VALUES;

-- ---------------------------------------------------------------------------
-- Dining tables (D3) — never deleted, only deactivated
-- ---------------------------------------------------------------------------
CREATE TABLE dining_tables (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  table_number       integer NOT NULL UNIQUE CHECK (table_number > 0),
  name               text NOT NULL,
  capacity           integer NOT NULL CHECK (capacity BETWEEN 1 AND 20),
  is_active          boolean NOT NULL DEFAULT true,
  -- Incremented on every assignment-timeline or status change; clients send it back
  -- as expectedVersion so stale admin changes are rejected with 409 (D12 rule 12).
  version            integer NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Waiter assignment history (D12)
-- ---------------------------------------------------------------------------
CREATE TABLE waiter_assignments (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  table_id       bigint NOT NULL REFERENCES dining_tables (id),
  waiter_id      bigint NOT NULL,
  waiter_role    user_role NOT NULL DEFAULT 'WAITER' CHECK (waiter_role = 'WAITER'),
  effective_from timestamptz NOT NULL,
  effective_to   timestamptz,                    -- NULL = open-ended
  created_by     bigint REFERENCES users (id),   -- NULL for seed data
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT waiter_assignments_period_valid CHECK (effective_to IS NULL OR effective_to > effective_from),
  -- Only a WAITER can be assigned: the composite FK pins the referenced user's role.
  CONSTRAINT waiter_assignments_waiter_fk FOREIGN KEY (waiter_id, waiter_role) REFERENCES users (id, role),
  -- One waiter per table at any instant. Half-open [from, to) so handovers touch, not overlap.
  CONSTRAINT waiter_assignments_no_overlap EXCLUDE USING gist (
    table_id WITH =,
    tstzrange(effective_from, effective_to, '[)') WITH &&
  )
);
CREATE INDEX waiter_assignments_waiter_idx ON waiter_assignments (waiter_id, effective_from);

-- ---------------------------------------------------------------------------
-- Reservations (D1–D4)
-- ---------------------------------------------------------------------------
CREATE TYPE reservation_status AS ENUM ('CONFIRMED', 'CANCELLED');

CREATE TABLE reservations (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id   bigint NOT NULL,
  customer_role user_role NOT NULL DEFAULT 'CUSTOMER' CHECK (customer_role = 'CUSTOMER'),
  table_id      bigint NOT NULL REFERENCES dining_tables (id),
  party_size    integer NOT NULL CHECK (party_size > 0),
  starts_at     timestamptz NOT NULL,
  ends_at       timestamptz NOT NULL,
  status        reservation_status NOT NULL DEFAULT 'CONFIRMED',
  cancelled_at  timestamptz,
  cancelled_by  bigint REFERENCES users (id),
  version       integer NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reservations_customer_fk FOREIGN KEY (customer_id, customer_role) REFERENCES users (id, role),
  CONSTRAINT reservations_period_valid CHECK (ends_at > starts_at),
  CONSTRAINT reservations_cancel_consistent CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL)),
  -- No two CONFIRMED reservations may overlap on the same table (cancelled ones never block).
  CONSTRAINT reservations_no_table_overlap EXCLUDE USING gist (
    table_id WITH =,
    tstzrange(starts_at, ends_at, '[)') WITH &&
  ) WHERE (status = 'CONFIRMED'),
  -- A customer cannot hold two overlapping CONFIRMED reservations (second guard against duplicates).
  CONSTRAINT reservations_no_customer_overlap EXCLUDE USING gist (
    customer_id WITH =,
    tstzrange(starts_at, ends_at, '[)') WITH &&
  ) WHERE (status = 'CONFIRMED')
);
CREATE INDEX reservations_starts_at_idx ON reservations (starts_at);
CREATE INDEX reservations_customer_idx ON reservations (customer_id, starts_at);

-- Audit trail of changes. Never used for report counts (D6 rule 10).
CREATE TABLE reservation_events (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reservation_id bigint NOT NULL REFERENCES reservations (id),
  event_type     text NOT NULL CHECK (event_type IN ('CREATED', 'CHANGED', 'CANCELLED')),
  actor_id       bigint REFERENCES users (id),
  before_state   jsonb,
  after_state    jsonb NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reservation_events_reservation_idx ON reservation_events (reservation_id);

-- ---------------------------------------------------------------------------
-- Idempotency (D4)
-- ---------------------------------------------------------------------------
CREATE TABLE idempotency_keys (
  user_id             bigint NOT NULL REFERENCES users (id),
  operation           text NOT NULL,
  idempotency_key     text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 200),
  request_fingerprint text NOT NULL,
  response_status     integer,
  response_body       jsonb,
  created_at          timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz NOT NULL,
  PRIMARY KEY (user_id, operation, idempotency_key)
);

-- ---------------------------------------------------------------------------
-- Notifications & transactional outbox (D13)
-- ---------------------------------------------------------------------------
CREATE TABLE notifications (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        bigint NOT NULL REFERENCES users (id),
  reservation_id bigint REFERENCES reservations (id),
  event_type     text NOT NULL,
  title          text NOT NULL,
  body           text NOT NULL,
  read_at        timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);

CREATE TYPE outbox_status AS ENUM ('PENDING', 'SENT', 'FAILED');

CREATE TABLE email_outbox (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  notification_id    bigint REFERENCES notifications (id),
  event_type         text NOT NULL,
  recipient          text NOT NULL,
  subject            text NOT NULL,
  body_text          text NOT NULL,
  body_html          text,
  status             outbox_status NOT NULL DEFAULT 'PENDING',
  attempts           integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),          -- current retry cycle
  lifetime_attempts  integer NOT NULL DEFAULT 0 CHECK (lifetime_attempts >= 0), -- all cycles (audit)
  manual_retry_count integer NOT NULL DEFAULT 0,
  next_attempt_at    timestamptz NOT NULL DEFAULT now(),
  claim_token        uuid,
  lease_expires_at   timestamptz,
  last_attempt_at    timestamptz,
  last_error         text,
  sent_at            timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT email_outbox_sent_consistent CHECK ((status = 'SENT') = (sent_at IS NOT NULL))
);
CREATE INDEX email_outbox_due_idx ON email_outbox (next_attempt_at) WHERE status = 'PENDING';

CREATE TABLE email_delivery_attempts (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  outbox_id   bigint NOT NULL REFERENCES email_outbox (id),
  attempt_no  integer NOT NULL,              -- lifetime attempt number
  started_at  timestamptz NOT NULL,
  finished_at timestamptz NOT NULL DEFAULT now(),
  succeeded   boolean NOT NULL,
  error       text
);
CREATE INDEX email_delivery_attempts_outbox_idx ON email_delivery_attempts (outbox_id);

-- ---------------------------------------------------------------------------
-- Bills (D5)
-- ---------------------------------------------------------------------------
CREATE TYPE bill_status AS ENUM ('UNPAID', 'PAID', 'VOIDED');
CREATE SEQUENCE bill_number_seq;

CREATE TABLE bills (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bill_number      text NOT NULL UNIQUE DEFAULT ('B' || lpad(nextval('bill_number_seq')::text, 6, '0')),
  table_id         bigint NOT NULL REFERENCES dining_tables (id),
  waiter_id        bigint NOT NULL,                    -- waiter effective at issuance (snapshot)
  waiter_role      user_role NOT NULL DEFAULT 'WAITER' CHECK (waiter_role = 'WAITER'),
  reservation_id   bigint REFERENCES reservations (id), -- optional: walk-ins have none
  issued_at        timestamptz NOT NULL,
  subtotal         numeric(12,2) NOT NULL CHECK (subtotal >= 0),
  tax_rate_percent numeric(5,2) NOT NULL CHECK (tax_rate_percent BETWEEN 0 AND 100),
  tax_amount       numeric(12,2) NOT NULL CHECK (tax_amount >= 0),
  total_amount     numeric(12,2) NOT NULL,
  status           bill_status NOT NULL DEFAULT 'UNPAID',
  paid_at          timestamptz,
  voided_at        timestamptz,
  void_reason      text,
  created_by       bigint REFERENCES users (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bills_waiter_fk FOREIGN KEY (waiter_id, waiter_role) REFERENCES users (id, role),
  CONSTRAINT bills_total_consistent CHECK (total_amount = subtotal + tax_amount),
  -- Tax rounded once per bill, half-up to 2 decimals (PostgreSQL round() on numeric).
  CONSTRAINT bills_tax_consistent CHECK (tax_amount = round(subtotal * tax_rate_percent / 100, 2)),
  CONSTRAINT bills_paid_consistent CHECK ((status = 'PAID') = (paid_at IS NOT NULL)),
  CONSTRAINT bills_voided_consistent CHECK (
    (status = 'VOIDED') = (voided_at IS NOT NULL)
    AND (status <> 'VOIDED' OR length(btrim(coalesce(void_reason, ''))) > 0)
  )
);
CREATE INDEX bills_issued_at_idx ON bills (issued_at);
CREATE INDEX bills_waiter_idx ON bills (waiter_id, issued_at);
CREATE INDEX bills_table_idx ON bills (table_id, issued_at);

CREATE TABLE bill_items (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bill_id    bigint NOT NULL REFERENCES bills (id),
  line_no    integer NOT NULL CHECK (line_no > 0),
  item_name  text NOT NULL,
  quantity   integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(12,2) NOT NULL CHECK (unit_price > 0),
  line_total numeric(12,2) NOT NULL,
  CONSTRAINT bill_items_line_unique UNIQUE (bill_id, line_no),
  CONSTRAINT bill_items_total_consistent CHECK (line_total = quantity * unit_price)
);

-- Bills: only UNPAID → PAID / UNPAID → VOIDED; financial fields never change; no deletes.
CREATE FUNCTION enforce_bill_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Bills cannot be deleted' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'UNPAID' THEN
    RAISE EXCEPTION 'Bill % is % and cannot be changed', OLD.bill_number, OLD.status USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.bill_number, NEW.table_id, NEW.waiter_id, NEW.reservation_id, NEW.issued_at, NEW.subtotal,
      NEW.tax_rate_percent, NEW.tax_amount, NEW.total_amount, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.bill_number, OLD.table_id, OLD.waiter_id, OLD.reservation_id, OLD.issued_at, OLD.subtotal,
      OLD.tax_rate_percent, OLD.tax_amount, OLD.total_amount, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'Bill financial details are immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bills_rules BEFORE UPDATE OR DELETE ON bills
  FOR EACH ROW EXECUTE FUNCTION enforce_bill_rules();

CREATE FUNCTION forbid_bill_item_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Bill items are immutable' USING ERRCODE = 'check_violation';
END $$;
CREATE TRIGGER bill_items_immutable BEFORE UPDATE OR DELETE ON bill_items
  FOR EACH ROW EXECUTE FUNCTION forbid_bill_item_change();

-- ---------------------------------------------------------------------------
-- Seed marker (D10 rule 6): seeding runs once and never overwrites data.
-- ---------------------------------------------------------------------------
CREATE TABLE seed_runs (
  name       text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

-- Down Migration
DROP TABLE IF EXISTS seed_runs, bill_items, bills, email_delivery_attempts, email_outbox, notifications,
  idempotency_keys, reservation_events, reservations, waiter_assignments, dining_tables,
  restaurant_settings, refresh_sessions, users CASCADE;
DROP SEQUENCE IF EXISTS bill_number_seq;
DROP FUNCTION IF EXISTS enforce_bill_rules, forbid_bill_item_change, forbid_role_change;
DROP TYPE IF EXISTS bill_status, outbox_status, reservation_status, user_role;
