-- One row: while paused_at is set, workers claim no package, ingest nothing and send nothing.
CREATE TABLE factory_control (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  paused_at TIMESTAMPTZ,
  paused_by TEXT
);
INSERT INTO factory_control DEFAULT VALUES;
