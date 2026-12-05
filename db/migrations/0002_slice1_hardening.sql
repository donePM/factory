-- Slice 1 hardening. 0001 stays identical to docs/architecture/02-schema.sql;
-- every deviation from the handoff schema lives here (see docs/architecture/04-slice-1-decisions.md).

-- NULL ingest_source_id made the unique key ineffective for manual items.
ALTER TABLE work_items DROP CONSTRAINT work_items_project_id_ingest_source_id_external_id_key;
ALTER TABLE work_items
    ADD CONSTRAINT work_items_source_external_key UNIQUE NULLS NOT DISTINCT (project_id, ingest_source_id, external_id);

-- Enum-like columns: the database rejects values the code does not know.
ALTER TABLE projects
    ADD CONSTRAINT projects_execution_target_check CHECK (execution_target IN ('local', 'hybrid', 'cloud')),
    ADD CONSTRAINT projects_commands_json_check CHECK (jsonb_typeof(commands_json) = 'object'),
    ADD CONSTRAINT projects_policy_json_check CHECK (jsonb_typeof(policy_json) = 'object');

ALTER TABLE project_ingest_sources
    ADD CONSTRAINT project_ingest_sources_source_type_check
        CHECK (source_type IN ('github_issues', 'github_prs', 'jira', 'manual'));

ALTER TABLE work_items
    ADD CONSTRAINT work_items_status_check CHECK (status IN (
        'INGESTED', 'CLASSIFIED', 'CLARIFICATION_REQUIRED', 'QUEUED_FOR_BUNDLING',
        'PACKAGED', 'IGNORED_OWNERSHIP', 'CANCELLED')),
    ADD CONSTRAINT work_items_item_kind_check
        CHECK (item_kind IN ('issue', 'story', 'task', 'pr', 'dependabot_pr', 'prd')),
    ADD CONSTRAINT work_items_suggested_loop_type_check CHECK (suggested_loop_type IS NULL OR suggested_loop_type IN (
        'SMALL_TASK', 'PRD_FEATURE', 'DEPENDABOT_BATCH', 'PR_REMEDIATION')),
    ADD CONSTRAINT work_items_labels_json_check CHECK (jsonb_typeof(labels_json) = 'array'),
    ADD CONSTRAINT work_items_scope_hints_json_check CHECK (jsonb_typeof(scope_hints_json) = 'array');

ALTER TABLE grouping_suggestions
    ADD CONSTRAINT grouping_suggestions_status_check
        CHECK (status IN ('PENDING', 'ACCEPTED', 'DISMISSED', 'EXPIRED')),
    ADD CONSTRAINT grouping_suggestions_loop_type_check CHECK (suggested_loop_type IN (
        'SMALL_TASK', 'PRD_FEATURE', 'DEPENDABOT_BATCH', 'PR_REMEDIATION'));

-- New package columns: human approval, scheduling backoff, timeout start.
ALTER TABLE execution_packages
    ADD COLUMN approved_at TIMESTAMPTZ,
    ADD COLUMN approved_by VARCHAR(150),
    ADD COLUMN available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ADD COLUMN started_at TIMESTAMPTZ;

ALTER TABLE execution_packages
    ADD CONSTRAINT execution_packages_state_check CHECK (state IN (
        'READY', 'PLANNING', 'IMPLEMENTING', 'VERIFYING_LOCAL', 'SECURITY_REVIEW',
        'REVIEWING', 'AWAITING_INTEGRATION', 'INTEGRATING', 'AWAITING_HUMAN_APPROVAL',
        'ESCALATED', 'COMPLETED', 'FAILED', 'CANCELLED')),
    ADD CONSTRAINT execution_packages_loop_type_check CHECK (loop_type IN (
        'SMALL_TASK', 'PRD_FEATURE', 'DEPENDABOT_BATCH', 'PR_REMEDIATION')),
    ADD CONSTRAINT execution_packages_lease_check CHECK ((lease_owner IS NULL) = (lease_expires_at IS NULL)),
    ADD CONSTRAINT execution_packages_approval_check CHECK ((approved_at IS NULL) = (approved_by IS NULL)),
    ADD CONSTRAINT execution_packages_scope_hints_json_check CHECK (jsonb_typeof(scope_hints_json) = 'array'),
    ADD CONSTRAINT execution_packages_counters_json_check CHECK (jsonb_typeof(attempt_counters_json) = 'object'),
    ADD CONSTRAINT execution_packages_no_self_dependency_check
        CHECK (depends_on_package_id IS NULL OR depends_on_package_id <> id);

CREATE UNIQUE INDEX execution_packages_branch_name_key ON execution_packages(branch_name)
    WHERE branch_name IS NOT NULL;
CREATE INDEX idx_packages_claimable ON execution_packages(available_at)
    WHERE state IN ('READY', 'IMPLEMENTING', 'VERIFYING_LOCAL', 'AWAITING_INTEGRATION', 'INTEGRATING');

ALTER TABLE package_work_items
    ADD CONSTRAINT package_work_items_relation_role_check CHECK (relation_role IN ('primary', 'bundled', 'sub_slice'));

ALTER TABLE package_reviews
    ADD CONSTRAINT package_reviews_status_check
        CHECK (status IN ('PENDING', 'RUNNING', 'PASSED', 'CHANGES_REQUESTED', 'CANCELLED')),
    ADD CONSTRAINT package_reviews_reviewer_type_check CHECK (reviewer_type IN ('SECURITY', 'CODE_ARCH', 'UX_A11Y')),
    ADD CONSTRAINT package_reviews_gate_phase_check CHECK (gate_phase IN (1, 2));

ALTER TABLE state_transitions
    ADD CONSTRAINT state_transitions_to_state_check CHECK (to_state IN (
        'READY', 'PLANNING', 'IMPLEMENTING', 'VERIFYING_LOCAL', 'SECURITY_REVIEW',
        'REVIEWING', 'AWAITING_INTEGRATION', 'INTEGRATING', 'AWAITING_HUMAN_APPROVAL',
        'ESCALATED', 'COMPLETED', 'FAILED', 'CANCELLED')),
    ADD CONSTRAINT state_transitions_from_state_check CHECK (from_state IS NULL OR from_state IN (
        'READY', 'PLANNING', 'IMPLEMENTING', 'VERIFYING_LOCAL', 'SECURITY_REVIEW',
        'REVIEWING', 'AWAITING_INTEGRATION', 'INTEGRATING', 'AWAITING_HUMAN_APPROVAL',
        'ESCALATED', 'COMPLETED', 'FAILED', 'CANCELLED'));

ALTER TABLE egress_outbox
    ADD CONSTRAINT egress_outbox_status_check CHECK (status IN ('PENDING', 'PROCESSING', 'SENT', 'FAILED')),
    ADD CONSTRAINT egress_outbox_target_system_check CHECK (target_system IN ('github', 'jira', 'local_notify'));

-- updated_at is maintained by the database, not by every caller.
CREATE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

CREATE TRIGGER projects_updated_at BEFORE UPDATE ON projects
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER work_items_updated_at BEFORE UPDATE ON work_items
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER execution_packages_updated_at BEFORE UPDATE ON execution_packages
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
