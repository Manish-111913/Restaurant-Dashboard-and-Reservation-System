-- Up Migration
CREATE TABLE forecast_snapshots (
  as_of date PRIMARY KEY,
  forecast jsonb NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE insight_actions (
  action_key text PRIMARY KEY,
  status text NOT NULL CHECK (status IN ('accepted','dismissed','completed')),
  updated_by bigint REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE forecast_adjustments (
  service_day date NOT NULL,
  shift text NOT NULL CHECK (shift IN ('LUNCH','DINNER')),
  reason text NOT NULL CHECK (reason IN ('Holiday','Festival','Local event','Weather')),
  parties int NOT NULL CHECK (parties BETWEEN -100 AND 100),
  updated_by bigint REFERENCES users(id),
  PRIMARY KEY (service_day,shift)
);

-- Down Migration
DROP TABLE forecast_adjustments, insight_actions, forecast_snapshots;
