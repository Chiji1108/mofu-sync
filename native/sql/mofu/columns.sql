-- A logical definition may be larger than the projection the app holds.
-- Its primary key, placement and non-null columns must all be present.
SELECT s.name AS tbl, s.actor, c.key AS position, c.value AS col,
       c.value ->> 'name' AS name, c.value ->> 'representation' AS strategy,
       t.name IS NOT NULL AS present,
       CASE
         WHEN instr(upper(t.type), 'INT') THEN 'integer'
         WHEN upper(t.type) GLOB '*CHAR*' OR upper(t.type) GLOB '*CLOB*' OR upper(t.type) GLOB '*TEXT*' THEN 'text'
         WHEN upper(t.type) GLOB '*BLOB*' OR t.type = '' THEN 'blob'
         WHEN upper(t.type) GLOB '*REAL*' OR upper(t.type) GLOB '*FLOA*' OR upper(t.type) GLOB '*DOUB*' THEN 'real'
         ELSE 'numeric'
       END AS affinity,
       t.pk, t."notnull" AS required,
       EXISTS (SELECT 1 FROM json_each(s.spec, '$.key') k WHERE k.value = c.value ->> 'name') AS is_key,
       (c.value ->> 'name') IS (s.spec ->> 'partitionBy') OR
         EXISTS (SELECT 1 FROM json_each(s.spec, '$.parent.by') p WHERE p.value = c.value ->> 'name') AS placed
FROM mofu_schema s, json_each(s.spec, '$.columns') c
LEFT JOIN pragma_table_info(s.name) t ON t.name = c.value ->> 'name'
