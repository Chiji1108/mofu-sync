SELECT 1 FROM {{tab}} t WHERE t.{{owner}} IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM mofu_rows r WHERE r.actor={{prefix}} || t.{{owner}}
 AND r."table"={{literal}} AND r."key"={{t_key}}) LIMIT 1
