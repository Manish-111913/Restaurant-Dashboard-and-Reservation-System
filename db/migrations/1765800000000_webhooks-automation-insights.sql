-- Up Migration
-- Webhooks (signed, retried through an outbox), preset automation flows with a run log
-- and exactly-once action ledger, cached AI briefings, and dining areas for the floor plan.

-- ---------------------------------------------------------------------------
-- Dining areas (floor plan tabs)
-- ---------------------------------------------------------------------------
ALTER TABLE dining_tables
  ADD COLUMN area text NOT NULL DEFAULT 'Main Hall'
  CONSTRAINT dining_tables_area_valid CHECK (length(btrim(area)) BETWEEN 1 AND 40);

-- Existing installations: lay out the 20 demo tables across three areas.
UPDATE dining_tables SET area = CASE
  WHEN table_number BETWEEN 9 AND 14 THEN 'Terrace'
  WHEN table_number BETWEEN 15 AND 20 THEN 'Garden'
  ELSE 'Main Hall' END;

-- ---------------------------------------------------------------------------
-- Outgoing webhooks
-- ---------------------------------------------------------------------------
CREATE TABLE webhook_endpoints (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  url         text NOT NULL CHECK (url ~ '^https?://' AND length(url) <= 500),
  -- HMAC-SHA256 signing secret. Shown to the admin once on creation/rotation.
  secret      text NOT NULL CHECK (length(secret) >= 24),
  events      text[] NOT NULL CHECK (cardinality(events) > 0),
  is_active   boolean NOT NULL DEFAULT true,
  created_by  bigint REFERENCES users (id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- One row per (event, endpoint). Written in the SAME transaction as the business change,
-- so a rolled-back booking never produces a webhook, and a committed one always does.
CREATE TABLE webhook_deliveries (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  endpoint_id        bigint NOT NULL REFERENCES webhook_endpoints (id),
  event_id           uuid NOT NULL,           -- same for every endpoint receiving this event
  event_type         text NOT NULL,
  payload            jsonb NOT NULL,          -- full signed envelope, frozen at enqueue time
  status             outbox_status NOT NULL DEFAULT 'PENDING',
  attempts           integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lifetime_attempts  integer NOT NULL DEFAULT 0 CHECK (lifetime_attempts >= 0),
  manual_retry_count integer NOT NULL DEFAULT 0,
  next_attempt_at    timestamptz NOT NULL DEFAULT now(),
  claim_token        uuid,
  lease_expires_at   timestamptz,
  last_attempt_at    timestamptz,
  last_status_code   integer,
  last_error         text,
  delivered_at       timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT webhook_deliveries_unique_event UNIQUE (endpoint_id, event_id),
  CONSTRAINT webhook_deliveries_sent_consistent CHECK ((status = 'SENT') = (delivered_at IS NOT NULL))
);
CREATE INDEX webhook_deliveries_due_idx ON webhook_deliveries (next_attempt_at) WHERE status = 'PENDING';
CREATE INDEX webhook_deliveries_created_idx ON webhook_deliveries (created_at DESC);

CREATE TABLE webhook_delivery_attempts (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  delivery_id  bigint NOT NULL REFERENCES webhook_deliveries (id),
  attempt_no   integer NOT NULL,
  started_at   timestamptz NOT NULL,
  finished_at  timestamptz NOT NULL DEFAULT now(),
  succeeded    boolean NOT NULL,
  status_code  integer,
  error        text
);
CREATE INDEX webhook_delivery_attempts_delivery_idx ON webhook_delivery_attempts (delivery_id);

-- ---------------------------------------------------------------------------
-- Automation flows (preset, toggleable)
-- ---------------------------------------------------------------------------
CREATE TABLE automation_flows (
  key         text PRIMARY KEY
              CHECK (key IN ('GUEST_REMINDER', 'DAILY_DIGEST', 'HIGH_LOAD_ALERT', 'UNPAID_BILL_ALERT')),
  enabled     boolean NOT NULL DEFAULT true,
  config      jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(config) = 'object'),
  updated_by  bigint REFERENCES users (id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO automation_flows (key, config) VALUES
  ('GUEST_REMINDER',    '{"hoursBefore": 24}'),
  ('DAILY_DIGEST',      '{"sendAt": "10:00"}'),
  ('HIGH_LOAD_ALERT',   '{"utilizationPercent": 80, "daysAhead": 7}'),
  ('UNPAID_BILL_ALERT', '{"afterHours": 3}');

CREATE TABLE automation_runs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  flow_key    text NOT NULL REFERENCES automation_flows (key),
  trigger     text NOT NULL CHECK (trigger IN ('SCHEDULE', 'MANUAL')),
  status      text NOT NULL CHECK (status IN ('SUCCEEDED', 'FAILED')),
  actions     integer NOT NULL DEFAULT 0 CHECK (actions >= 0),
  summary     text NOT NULL,
  error       text,
  started_at  timestamptz NOT NULL,
  finished_at timestamptz NOT NULL DEFAULT now(),
  triggered_by bigint REFERENCES users (id)
);
CREATE INDEX automation_runs_flow_idx ON automation_runs (flow_key, started_at DESC);

-- Exactly-once ledger: an action (one reminder, one digest per day, one alert per slot)
-- is recorded with its subject key in the same transaction that performs it.
-- Concurrent schedulers or a manual "run now" can therefore never send it twice.
CREATE TABLE automation_actions (
  flow_key    text NOT NULL REFERENCES automation_flows (key),
  subject_key text NOT NULL,
  run_id      bigint REFERENCES automation_runs (id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (flow_key, subject_key)
);

-- ---------------------------------------------------------------------------
-- AI briefings (optional Claude summary of the local forecast)
-- ---------------------------------------------------------------------------
CREATE TABLE ai_briefings (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  week_start  date NOT NULL,
  input_hash  text NOT NULL,        -- hash of the aggregated forecast sent to the model
  model       text NOT NULL,
  content     text NOT NULL,
  created_by  bigint REFERENCES users (id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_briefings_lookup_idx ON ai_briefings (input_hash, created_at DESC);

-- Down Migration
DROP TABLE IF EXISTS ai_briefings, automation_actions, automation_runs, automation_flows,
  webhook_delivery_attempts, webhook_deliveries, webhook_endpoints CASCADE;
ALTER TABLE dining_tables DROP COLUMN IF EXISTS area;
