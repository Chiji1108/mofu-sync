-- One write on an existing row, broken down by column. SQLite's JSON
-- functions return booleans as 0 and 1, so keep their types in a map.
CREATE VIEW mofu_writes AS
WITH cols AS (
  SELECT c.value ->> 'name' AS col, c.value ->> 'representation' AS strategy,
    json_extract(w.shown,'$.values.'||json_quote(c.value ->> 'name')) AS held,
    json_extract(w.shown,'$.restarted.'||json_quote(c.value ->> 'name')) AS restarted,
    t.kind='insert' AS whole, t.op
  FROM mofu_step t JOIN mofu_work w USING("table","key") JOIN mofu_schema s ON s.name=t."table",
    json_each(s.spec,'$.columns') c
), writes AS (
  SELECT *,json_extract(op, '$.' || CASE WHEN whole THEN 'values'
    WHEN strategy='counter' THEN 'amounts' WHEN strategy='set' THEN 'elements'
    WHEN strategy='map' THEN 'entries' WHEN strategy='payload' THEN 'payloads' ELSE 'values' END
    || '.' || json_quote(col)) AS item FROM cols
), edits AS (
  SELECT *,CASE WHEN NOT whole THEN item ->> 'removed' END AS removed,
    CASE WHEN whole THEN item WHEN strategy='counter' THEN item ->> 'amount'
      WHEN strategy='set' THEN item ->> 'added' WHEN strategy='map' THEN item ->> 'set'
      WHEN strategy='payload' THEN item ->> 'payload' ELSE item ->> 'value' END AS arriving
  FROM writes
)
SELECT col,CASE
  WHEN whole AND (restarted IS NOT NULL OR json_type(op,'$.values.'||json_quote(col)) IS NULL) THEN held
  WHEN NOT whole AND (item IS NULL OR restarted IS NOT (item ->> 'on')) THEN held
  WHEN strategy='counter' THEN held + arriving
  WHEN strategy='set' THEN cast((SELECT json_group_array(elem) FROM (
    SELECT atom AS elem FROM json_each(held)
    UNION ALL SELECT atom FROM json_each(arriving) WHERE atom NOT IN (SELECT atom FROM json_each(held))
  ) WHERE elem NOT IN (SELECT atom FROM json_each(removed))) AS text)
  WHEN strategy='map' THEN cast((SELECT json_group_object(k,CASE typ
    WHEN 'true' THEN json('true') WHEN 'false' THEN json('false') ELSE val END) FROM (
    SELECT key AS k,atom AS val,type AS typ FROM json_each(held) WHERE key NOT IN (SELECT key FROM json_each(arriving))
    UNION ALL SELECT key,atom,type FROM json_each(arriving)
  ) WHERE k NOT IN (SELECT atom FROM json_each(removed))) AS text)
  ELSE arriving END AS v
FROM edits
