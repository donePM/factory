-- Slice 4: PLANNING is a worker state; planner output and the ownership recheck need a few columns.
DROP INDEX idx_packages_claimable;
CREATE INDEX idx_packages_claimable ON execution_packages(available_at)
    WHERE state IN ('READY', 'PLANNING', 'IMPLEMENTING', 'VERIFYING_LOCAL', 'SECURITY_REVIEW', 'REVIEWING',
                    'AWAITING_INTEGRATION', 'INTEGRATING');

ALTER TABLE execution_packages
    ADD COLUMN estimated_files_json JSONB,
    ADD COLUMN ux_relevant BOOLEAN NOT NULL DEFAULT false;

-- external_assignee keeps only the first assignee; the recheck needs all of them and the closed flag.
ALTER TABLE work_items
    ADD COLUMN external_assignees_json JSONB NOT NULL DEFAULT '[]',
    ADD COLUMN external_closed BOOLEAN NOT NULL DEFAULT false;
