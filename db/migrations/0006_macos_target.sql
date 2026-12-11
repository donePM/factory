-- doc 11: projects that only build on the macOS host (Swift, Command Line Tools) get their own target,
-- so the container worker (local,hybrid) never claims them.
ALTER TABLE projects DROP CONSTRAINT projects_execution_target_check;
ALTER TABLE projects
    ADD CONSTRAINT projects_execution_target_check CHECK (execution_target IN ('local', 'hybrid', 'cloud', 'macos'));
