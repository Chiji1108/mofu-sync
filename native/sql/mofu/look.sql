INSERT INTO mofu_work("table","key",before_row,base)
SELECT d."table",d."key",
  CASE WHEN t.{{owner}} IS NOT NULL THEN {{t_values}} END,
  CASE WHEN p.mode IN ('full','remove') THEN NULL
    WHEN r.pending THEN r.record ->> 'was'
    WHEN r.record IS NOT NULL THEN json_set(r.record,'$.values',{{t_values}},'$.arrival',r.arrival)
  END
FROM mofu_dirty d CROSS JOIN mofu_pass p
LEFT JOIN mofu_rows r ON r.actor=p.actor AND r."table"=d."table" AND r."key"=d."key"
LEFT JOIN {{tab}} t ON t.{{owner}} COLLATE BINARY = substr(p.actor,length({{prefix}})+1) AND {{lookup}}
WHERE d."table"={{literal}}
