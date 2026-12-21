DELETE FROM {{tab}} WHERE {{owner}} COLLATE BINARY = substr((SELECT actor FROM mofu_pass),length({{prefix}})+1)
AND ({{keys}}) IN (SELECT {{key_values}} FROM mofu_work w WHERE w."table"={{literal}} AND w.shown IS NULL AND w.before_row IS NOT NULL)
