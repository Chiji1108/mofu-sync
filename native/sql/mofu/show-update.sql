UPDATE OR ABORT {{tab}} AS t SET {{updates}}
FROM mofu_work w, mofu_pass p
WHERE w."table"={{literal}} AND t.{{owner}} COLLATE BINARY = substr(p.actor,length({{prefix}})+1) AND {{matches}}
 AND w.before_row IS NOT NULL AND w.shown IS NOT NULL AND w.before_row <> w.shown ->> 'values'
