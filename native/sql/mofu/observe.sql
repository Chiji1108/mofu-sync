-- Persistent counters let observers distinguish changes made by another
-- connection, including an app extension, without a process-local callback.
-- Generate only statements over names in this installation's schema.
WITH tracked(name) AS (
  SELECT value ->> 'name' FROM json_each(?1,'$.schema.tables')
  UNION SELECT 'mofu_rows'
  UNION SELECT 'mofu_schema'
  UNION SELECT 'mofu_partitions'
  UNION SELECT 'mofu_outcomes'
  UNION SELECT 'mofu_outbox'
  UNION SELECT 'mofu_files'
  UNION SELECT 'mofu_file_chunks'
), events(event) AS (VALUES ('INSERT'), ('UPDATE'), ('DELETE'))
SELECT 'INSERT OR IGNORE INTO mofu_versions(name,revision) VALUES(' || quote(name) || ',0)' AS statement
FROM tracked
UNION ALL
SELECT 'CREATE TRIGGER "mofu_observe_' || event || '_' || replace(name,'"','""') ||
       '" AFTER ' || event || ' ON "' || replace(name,'"','""') ||
       '" BEGIN UPDATE mofu_versions SET revision=revision+1 WHERE name=' || quote(name) || '; END'
FROM tracked CROSS JOIN events
