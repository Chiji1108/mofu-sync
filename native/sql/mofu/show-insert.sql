INSERT OR ABORT INTO {{tab}} ({{owner}}, {{names}})
SELECT substr(p.actor,length({{prefix}})+1), {{writes}}
FROM mofu_work w, mofu_pass p WHERE w."table"={{literal}} AND w.before_row IS NULL AND w.shown IS NOT NULL
