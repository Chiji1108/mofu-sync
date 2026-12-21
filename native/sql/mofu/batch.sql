-- Commit the upper bound of an outgoing batch before using the network.
-- Keep the first atomic group whole even when an individual row is large.
WITH ops AS (
  SELECT seq,coalesce(op ->> 'atomic',seq) AS grp,length(cast(op AS blob)) AS size
  FROM mofu_outbox WHERE actor=?1 ORDER BY seq
), groups AS (
  SELECT max(seq) AS last,sum(sum(size)) OVER (ORDER BY min(seq)) AS budget
  FROM ops GROUP BY grp
), next AS (
  SELECT coalesce(max(last) FILTER (WHERE budget<=1000000),min(last)) AS last FROM groups
)
UPDATE mofu_actors SET sent=last,last_batch=max(last_batch,last)
FROM next WHERE name=?1 AND sent IS NULL AND last IS NOT NULL
-- next
SELECT json_object('batch',a.sent,'own',json(a.own),'ops',json((
  SELECT json_group_array(json_set(op,'$.seq',seq,'$.table',tbl)) FROM (
    SELECT op,seq,"table" AS tbl FROM mofu_outbox WHERE actor=a.name AND seq<=a.sent ORDER BY seq
  )))) AS message
FROM mofu_actors a WHERE a.name=?1 AND a.sent IS NOT NULL
