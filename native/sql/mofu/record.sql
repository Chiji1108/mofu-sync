-- Use SQLite's own key representation, including REAL affinity. Never
-- interpret a missing row on a partial replica as confirmation of a delete.
WITH wanted(actor,tbl,k) AS (SELECT ?1,?2,json_array({{keys}}))
SELECT json_object(
  'pending', (SELECT count(*) FROM mofu_outbox o WHERE o.actor=w.actor AND o."table"=w.tbl AND o."key"=w.k),
  'arrival', (SELECT arrival FROM mofu_rows r WHERE r.actor=w.actor AND r."table"=w.tbl AND r."key"=w.k),
  'failures', json((SELECT json_group_array(json_set(outcome,'$.id',id)) FROM (
    SELECT id,outcome FROM mofu_outcomes
    WHERE outcome ->> 'actor'=w.actor AND outcome ->> 'table'=w.tbl
      AND NOT EXISTS (
        SELECT 1 FROM mofu_schema s, json_each(s.spec,'$.key') c
        WHERE s.name=w.tbl AND json_extract(outcome,'$.key.' || json_quote(c.value))
          IS NOT json_extract(w.k,'$[' || c.key || ']')
      )
    ORDER BY id
  )))
) AS message FROM wanted w
