-- A single read includes actors whose screens have never been opened.
-- Only a pending write or an unsent file should start another network pass.
WITH queued(actor, writes, uploads, failures, rejected) AS (
  SELECT actor, count(*), 0, 0, 0 FROM mofu_outbox GROUP BY actor
  UNION ALL
  SELECT actor, 0, sum(state = 'unsent'), 0, sum(state <> 'unsent')
    FROM mofu_files WHERE made AND state <> 'stored' GROUP BY actor
  UNION ALL
  SELECT outcome ->> 'actor', 0, 0, count(*), 0 FROM mofu_outcomes GROUP BY outcome ->> 'actor'
), filter(name) AS (VALUES (?))
SELECT substr(actor, 1, instr(actor, '/') - 1) AS kind,
       substr(actor, instr(actor, '/') + 1) AS id,
       sum(writes) AS writes, sum(uploads) AS uploads,
       sum(failures) AS failures, sum(rejected) AS rejected
FROM queued, filter
WHERE filter.name IS NULL OR actor = filter.name
GROUP BY actor ORDER BY actor
