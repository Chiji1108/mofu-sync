SELECT json_object(
  'count',(SELECT count(*) FROM mofu_outbox WHERE actor=?1),
  'last',coalesce((SELECT max(seq) FROM mofu_outbox WHERE actor=?1),0),
  'uploads',(SELECT count(*) FROM mofu_files WHERE actor=?1 AND made AND state<>'stored'),
  'version',(SELECT cursor FROM mofu_actors WHERE name=?1)
) AS message
