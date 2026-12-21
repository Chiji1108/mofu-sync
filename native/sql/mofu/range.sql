SELECT coalesce((SELECT ranges FROM mofu_partitions
  WHERE actor=?1 AND "table"=?2 AND part=json_quote(json_extract(?3,'$'))),'[]') AS message
