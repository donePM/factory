-- A sub-slice still too big for max_files goes back to PLANNING without a plan; its brief keeps the
-- part of the PRD it covers, so the planner plans (and splits) only that part.
ALTER TABLE execution_packages ADD COLUMN slice_brief_markdown TEXT;
