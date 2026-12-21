-- Decisions and writes leave the outbox together. A command from an
-- actor that replaced this one cannot answer anything about its rows.
INSERT INTO mofu_results
SELECT j.value ->> 0, j.value ->> 1, j.value ->> 2
FROM mofu_pass p, json_each(p.info,'$.results') j
WHERE NOT (p.info ->> 'replaced')
-- next
INSERT OR IGNORE INTO mofu_dirty
  SELECT i."table",i."key" FROM mofu_inbox i JOIN mofu_pass p USING(actor) WHERE p.mode IN ('full','changes','page')
-- next
INSERT OR IGNORE INTO mofu_dirty
  SELECT r."table",r."key" FROM mofu_rows r JOIN mofu_pass p USING(actor) WHERE p.mode IN ('full','remove')
-- next
INSERT OR IGNORE INTO mofu_dirty
  SELECT o."table",o."key" FROM mofu_outbox o JOIN mofu_pass p USING(actor)
  WHERE (p.info ->> 'reset') OR o.seq <= p.info ->> '$.batch.number'
    OR EXISTS (SELECT 1 FROM mofu_schema s WHERE s.spec ->> '$.parent.table'=o."table")
-- next
-- A parent may be removed and made again before the device hears
-- anything. A confirmed child and a local insert both depend on it.
INSERT OR IGNORE INTO mofu_dirty
WITH RECURSIVE affected(tbl,k) AS (
  SELECT "table","key" FROM mofu_dirty
  UNION
  SELECT s.name, r."key" FROM affected a JOIN mofu_schema s ON s.spec ->> '$.parent.table'=a.tbl
    JOIN mofu_rows r ON r."table"=s.name AND json_extract(r.record,'$.parent')=a.k
    WHERE r.actor=(SELECT actor FROM mofu_pass)
  UNION
  SELECT s.name, o."key" FROM affected a JOIN mofu_schema s ON s.spec ->> '$.parent.table'=a.tbl
    JOIN mofu_outbox o ON o."table"=s.name AND o.op ->> 'parentKey'=a.k
    WHERE o.actor=(SELECT actor FROM mofu_pass)
)
SELECT * FROM affected
-- next
INSERT INTO mofu_outcomes
SELECT o.seq,json_object('actor',o.actor,'table',o."table",'change',o.op ->> 'kind',
  'key',json((SELECT json_group_object(k.value, json_extract(o."key",'$[' || k.key || ']')) FROM json_each(s.spec,'$.key') k)),
  'values',CASE o.op ->> 'kind' WHEN 'delete' THEN NULL WHEN 'insert' THEN o.op -> 'values'
    ELSE json((SELECT json_group_object(col,v) FROM (
      SELECT key AS col,value ->> 'value' AS v FROM json_each(o.op,'$.values')
      UNION ALL SELECT key,value ->> 'amount' FROM json_each(o.op,'$.amounts')
      UNION ALL SELECT key,value ->> 'added' FROM json_each(o.op,'$.elements')
      UNION ALL SELECT key,value ->> 'set' FROM json_each(o.op,'$.entries')
      UNION ALL SELECT key,value ->> 'payload' FROM json_each(o.op,'$.payloads')
    ))) END,
  'failure',CASE
    WHEN p.mode='copy' THEN 'unknown'
    WHEN p.info ->> 'replaced' OR o.seq > coalesce(p.info ->> '$.batch.number',0)
      THEN iif(o.seq <= a.sent AND NOT (p.mode='full' AND NOT (p.info ->> 'replaced')), 'unknown','notSent')
    WHEN r.outcome='rejected' THEN 'rejected' WHEN r.outcome='gone' THEN 'rowDeleted'
    WHEN r.outcome='reset' THEN 'notSent' ELSE 'unknown' END,
  'reason',r.reason)
FROM mofu_outbox o JOIN mofu_pass p USING(actor) JOIN mofu_actors a ON a.name=o.actor
LEFT JOIN mofu_results r USING(seq) LEFT JOIN mofu_schema s ON s.name=o."table"
WHERE ((p.info ->> 'reset') OR o.seq <= p.info ->> '$.batch.number') AND r.outcome IS NOT 'applied'
-- next
DELETE FROM mofu_outbox WHERE actor=(SELECT actor FROM mofu_pass)
 AND ((SELECT info ->> 'reset' FROM mofu_pass) OR seq <= (SELECT info ->> '$.batch.number' FROM mofu_pass))
-- next
UPDATE mofu_actors AS a SET sent=NULL,own=CASE WHEN p.info ->> 'reset' THEN '[]' ELSE (
  SELECT json_group_array(json(span)) FROM (
    SELECT value AS span FROM json_each(a.own)
    UNION ALL SELECT json_array(p.info ->> '$.batch.after',p.info ->> '$.batch.version',(SELECT seq FROM mofu_client))
  ) WHERE span ->> 2 >= (SELECT min(seq) FROM mofu_outbox WHERE actor=a.name)
) END FROM mofu_pass p WHERE a.name=p.actor AND (p.info ->> 'reset' OR a.sent <= p.info ->> '$.batch.number')
-- next
DELETE FROM mofu_partitions WHERE actor=(SELECT actor FROM mofu_pass WHERE mode IN ('full','remove'))
-- next
UPDATE mofu_files SET state='unsent',upload=NULL,marks='[]'
  WHERE made AND state<>'restored' AND actor=(SELECT actor FROM mofu_pass WHERE info ->> 'replaced')
