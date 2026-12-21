-- A trigger may have the same name as a table. Compare full pairs.
WITH baseline(name, sql) AS (
  SELECT value ->> 'name', value ->> 'sql' FROM json_each(?1)
)
SELECT CASE
  WHEN NOT EXISTS (
    SELECT 1 FROM sqlite_schema
    WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' AND name NOT GLOB 'mofu_*'
  ) THEN 'create'
  WHEN NOT EXISTS (SELECT name, sql FROM baseline EXCEPT SELECT name, sql FROM sqlite_schema) THEN 'adopt'
  ELSE 'mismatch' END AS action
