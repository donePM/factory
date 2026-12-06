-- Slice 6 (doc 10): agent tokens and cost per package (lifetime) and per transition (the step before it).
ALTER TABLE execution_packages
    ADD COLUMN tokens_used INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0;

ALTER TABLE state_transitions
    ADD COLUMN tokens_used INTEGER,
    ADD COLUMN cost_usd DOUBLE PRECISION;
