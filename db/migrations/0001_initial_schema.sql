-- PostgreSQL 17+ Schema für die Software Factory
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Projekte & Repositories
CREATE TABLE projects (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    slug VARCHAR(100) UNIQUE NOT NULL,
    name VARCHAR(200) NOT NULL,
    repo_url TEXT NOT NULL,
    local_bare_repo_path TEXT,
    default_branch VARCHAR(100) NOT NULL DEFAULT 'main',
    execution_target VARCHAR(30) NOT NULL DEFAULT 'local', -- 'local', 'hybrid', 'cloud'
    commands_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    policy_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Ingest-Quellen (GitHub, Jira, Manuell) inkl. Ownership-Filter
CREATE TABLE project_ingest_sources (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    source_type VARCHAR(40) NOT NULL, -- 'github_issues', 'github_prs', 'jira', 'manual'
    config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    ownership_rules_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    sync_cursor TEXT,
    last_synced_at TIMESTAMPTZ,
    is_enabled BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. Ebene 1: Normalisierte Eingangsobjekte
CREATE TABLE work_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    ingest_source_id UUID REFERENCES project_ingest_sources(id) ON DELETE SET NULL,
    external_id VARCHAR(150) NOT NULL,
    external_url TEXT,
    item_kind VARCHAR(40) NOT NULL, -- 'issue', 'story', 'task', 'pr', 'dependabot_pr', 'prd'
    title TEXT NOT NULL,
    body_markdown TEXT,
    content_hash VARCHAR(64) NOT NULL,
    external_assignee VARCHAR(150),
    external_status VARCHAR(100),
    labels_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    raw_payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    status VARCHAR(40) NOT NULL DEFAULT 'INGESTED',
    -- 'INGESTED', 'CLASSIFIED', 'CLARIFICATION_REQUIRED', 'QUEUED_FOR_BUNDLING', 'PACKAGED', 'IGNORED_OWNERSHIP', 'CANCELLED'
    suggested_loop_type VARCHAR(40),
    scope_hints_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    ui_relevant BOOLEAN NOT NULL DEFAULT false,
    external_created_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (project_id, ingest_source_id, external_id)
);

CREATE INDEX idx_work_items_project_status ON work_items(project_id, status);

-- 4. Optionale Gruppierungsvorschläge im 'preserve'-Modus (z. B. bei Jira)
CREATE TABLE grouping_suggestions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    work_item_ids JSONB NOT NULL,
    suggested_loop_type VARCHAR(40) NOT NULL,
    rationale TEXT NOT NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'PENDING', -- 'PENDING', 'ACCEPTED', 'DISMISSED', 'EXPIRED'
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    resolved_at TIMESTAMPTZ
);

-- 5. Ebene 2: Zentrale Arbeitspakete der Execution State Machine
CREATE TABLE execution_packages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    parent_package_id UUID REFERENCES execution_packages(id) ON DELETE SET NULL,
    depends_on_package_id UUID REFERENCES execution_packages(id) ON DELETE SET NULL,
    loop_type VARCHAR(40) NOT NULL, -- 'SMALL_TASK', 'PRD_FEATURE', 'DEPENDABOT_BATCH', 'PR_REMEDIATION'
    title TEXT NOT NULL,
    execution_plan_markdown TEXT,
    state VARCHAR(40) NOT NULL DEFAULT 'READY',
    -- 'READY', 'PLANNING', 'IMPLEMENTING', 'VERIFYING_LOCAL', 'SECURITY_REVIEW',
    -- 'REVIEWING', 'AWAITING_INTEGRATION', 'INTEGRATING', 'AWAITING_HUMAN_APPROVAL',
    -- 'ESCALATED', 'COMPLETED', 'FAILED', 'CANCELLED'
    target_branch VARCHAR(100) NOT NULL DEFAULT 'main',
    branch_name VARCHAR(200),
    worktree_path TEXT,
    pr_number INTEGER,
    pr_url TEXT,
    scope_hints_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    ux_review_required BOOLEAN NOT NULL DEFAULT false,
    attempt_counters_json JSONB NOT NULL DEFAULT '{"implement": 0, "verify": 0, "security": 0, "review": 0, "rebase": 0}'::jsonb,
    escalation_context_json JSONB,
    lease_owner VARCHAR(150),
    lease_expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at TIMESTAMPTZ
);

CREATE INDEX idx_packages_schedulable ON execution_packages(state, lease_expires_at);
CREATE INDEX idx_packages_project_state ON execution_packages(project_id, state);

-- 6. n:m Zuordnung zwischen WorkItems und ExecutionPackages
CREATE TABLE package_work_items (
    package_id UUID NOT NULL REFERENCES execution_packages(id) ON DELETE CASCADE,
    work_item_id UUID NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
    relation_role VARCHAR(30) NOT NULL DEFAULT 'primary', -- 'primary', 'bundled', 'sub_slice'
    PRIMARY KEY (package_id, work_item_id)
);

-- 7. Gate-Reviews (Phase 1: SECURITY, Phase 2: CODE_ARCH, UX_A11Y, ...)
CREATE TABLE package_reviews (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    package_id UUID NOT NULL REFERENCES execution_packages(id) ON DELETE CASCADE,
    review_round INTEGER NOT NULL DEFAULT 1,
    gate_phase INTEGER NOT NULL, -- 1 = SECURITY_REVIEW, 2 = DOMAIN_GATES
    reviewer_type VARCHAR(40) NOT NULL, -- 'SECURITY', 'CODE_ARCH', 'UX_A11Y'
    status VARCHAR(30) NOT NULL DEFAULT 'PENDING', -- 'PENDING', 'RUNNING', 'PASSED', 'CHANGES_REQUESTED', 'CANCELLED'
    findings_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    artifacts_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    lease_owner VARCHAR(150),
    lease_expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at TIMESTAMPTZ
);

CREATE INDEX idx_package_reviews_lookup ON package_reviews(package_id, review_round, gate_phase, status);

-- 8. Serialisierungs-Lock für den Integrator pro (Projekt, Target-Branch)
CREATE TABLE branch_locks (
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    target_branch VARCHAR(100) NOT NULL,
    owner_package_id UUID NOT NULL REFERENCES execution_packages(id) ON DELETE CASCADE,
    acquired_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (project_id, target_branch)
);

-- 9. Unveränderliches Audit-Log & Kontext-Gedächtnis für Re-Loops
CREATE TABLE state_transitions (
    id BIGSERIAL PRIMARY KEY,
    package_id UUID NOT NULL REFERENCES execution_packages(id) ON DELETE CASCADE,
    from_state VARCHAR(40),
    to_state VARCHAR(40) NOT NULL,
    actor VARCHAR(150) NOT NULL,
    reason_code VARCHAR(80),
    summary TEXT,
    context_payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_transitions_package ON state_transitions(package_id, created_at DESC);

-- 10. Entkoppelte Egress-Outbox für GitHub, Jira & lokale Notifications
CREATE TABLE egress_outbox (
    id BIGSERIAL PRIMARY KEY,
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    package_id UUID REFERENCES execution_packages(id) ON DELETE SET NULL,
    work_item_id UUID REFERENCES work_items(id) ON DELETE SET NULL,
    target_system VARCHAR(40) NOT NULL, -- 'github', 'jira', 'local_notify'
    action_type VARCHAR(60) NOT NULL,
    idempotency_key VARCHAR(150) UNIQUE NOT NULL,
    payload_json JSONB NOT NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'PENDING', -- 'PENDING', 'PROCESSING', 'SENT', 'FAILED'
    attempts INTEGER NOT NULL DEFAULT 0,
    next_retry_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_outbox_pending ON egress_outbox(status, next_retry_at);
