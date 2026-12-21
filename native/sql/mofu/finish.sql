DELETE FROM mofu_rows WHERE actor=(SELECT actor FROM mofu_pass)
  AND ("table","key") IN (SELECT "table","key" FROM mofu_work)
-- next
INSERT INTO mofu_rows
WITH kept AS (
  SELECT p.actor,w.*,EXISTS (SELECT 1 FROM mofu_outbox o WHERE o.actor=p.actor
    AND o."table"=w."table" AND o."key"=w."key") AS mine
  FROM mofu_work w,mofu_pass p
)
SELECT actor,"table","key",shown ->> 'arrival',CASE WHEN mine OR shown IS NULL THEN 1 END,
  json_object('gens',json(coalesce(shown ->> 'gens','[]')),
    'versions',json(coalesce(shown ->> 'versions','{}')),'restarted',json(coalesce(shown ->> 'restarted','{}')),
    'parent',base -> 'parent','was',CASE WHEN mine OR shown IS NULL THEN json(base) END)
FROM kept WHERE mine OR shown IS NOT NULL OR base IS NOT NULL
-- next
UPDATE mofu_actors SET
  cursor=CASE WHEN p.mode IN ('full','changes') THEN p.info ->> 'version' WHEN p.mode='page' THEN cursor END,
  seen=max(iif(p.info ->> 'replaced',0,seen),coalesce(p.info ->> 'version',0)),
  id=iif(p.mode='full',p.info ->> 'actor',id),
  synced_identity=iif(p.mode='full',p.info ->> 'identity',synced_identity)
FROM mofu_pass p WHERE name=p.actor
-- next
DELETE FROM mofu_inbox WHERE actor=(SELECT actor FROM mofu_pass)
-- next
DELETE FROM mofu_actors WHERE name=(SELECT actor FROM mofu_pass WHERE mode='remove')
-- next
DELETE FROM mofu_files WHERE actor=(SELECT actor FROM mofu_pass WHERE mode='remove')
-- next
DELETE FROM mofu_dirty
-- next
DELETE FROM mofu_results
-- next
DELETE FROM mofu_work
-- next
DELETE FROM mofu_pass
-- next
UPDATE mofu_client SET quiet=0
