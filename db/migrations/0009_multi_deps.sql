-- A package can wait for several packages; it starts when all of them are COMPLETED.
-- Ids of deleted packages stay in the array and are ignored (like the former ON DELETE SET NULL).
ALTER TABLE execution_packages ADD COLUMN depends_on_package_ids UUID[] NOT NULL DEFAULT '{}';
UPDATE execution_packages SET depends_on_package_ids = ARRAY[depends_on_package_id]
 WHERE depends_on_package_id IS NOT NULL;
ALTER TABLE execution_packages DROP COLUMN depends_on_package_id;
ALTER TABLE execution_packages ADD CONSTRAINT execution_packages_no_self_dependency
  CHECK (NOT id = ANY (depends_on_package_ids));
