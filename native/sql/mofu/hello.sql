INSERT OR IGNORE INTO mofu_actors(name,last_batch) SELECT ?1,seq FROM mofu_client
-- next
DELETE FROM mofu_inbox WHERE actor=?1
-- next
SELECT json_object('client',c.client,'account',c.account,'actor',a.id,
  'cursor',a.cursor,'syncedIdentity',a.synced_identity,'lastBatch',a.last_batch) AS message
FROM mofu_client c,mofu_actors a WHERE a.name=?1
