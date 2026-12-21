-- A new contract may add columns the previous build never received.
UPDATE mofu_actors SET cursor=NULL
WHERE EXISTS (
  SELECT 1 FROM json_each(?1,'$.definitions') d,json_each(d.value,'$.manifest.tables') t
    LEFT JOIN mofu_schema s ON s.name=t.value ->> 'name'
  WHERE d.value ->> '$.manifest.actor'=substr(mofu_actors.name,1,instr(mofu_actors.name,'/')-1)
    AND (s.actor IS NOT (d.value ->> '$.manifest.actor') OR s.spec IS NOT t.value)
)
-- next
DELETE FROM mofu_schema
-- next
INSERT INTO mofu_schema
SELECT t.value ->> 'name',d.value ->> '$.manifest.actor',t.value
FROM json_each(?1,'$.definitions') d,json_each(d.value,'$.manifest.tables') t
-- next
DROP VIEW IF EXISTS mofu_columns
-- next
DROP VIEW IF EXISTS mofu_writes
