-- Slice 3: SECURITY_REVIEW (slice 2) and REVIEWING are worker states; the claim index covers them.
-- The CHECKs on egress_outbox and package_reviews came with 0002.
DROP INDEX idx_packages_claimable;
CREATE INDEX idx_packages_claimable ON execution_packages(available_at)
    WHERE state IN ('READY', 'IMPLEMENTING', 'VERIFYING_LOCAL', 'SECURITY_REVIEW', 'REVIEWING',
                    'AWAITING_INTEGRATION', 'INTEGRATING');
