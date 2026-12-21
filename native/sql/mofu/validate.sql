-- Return the first mismatch with a column or table the developer can find.
SELECT error FROM (
  SELECT '"' || s.name || '" has no TEXT column "' || s.actor || '" for the sync actor' AS error
    FROM mofu_schema s WHERE NOT EXISTS (
      SELECT 1 FROM pragma_table_info(s.name) WHERE name = s.actor AND upper(type) = 'TEXT')
  UNION ALL
  SELECT '"' || s.name || '" has a different primary key. Expected ' || (s.spec -> 'key') || ' with or without "' || s.actor || '"'
    FROM mofu_schema s WHERE s.spec -> 'key' <> (
      SELECT json_group_array(name) FROM (SELECT p.name FROM pragma_table_info(s.name) p WHERE pk AND p.name <> s.actor ORDER BY pk))
  UNION ALL
  SELECT '"' || tbl || '"."' || name || '" ' || CASE
    WHEN NOT present THEN 'is missing'
    WHEN affinity <> col ->> 'type' THEN 'must be ' || (col ->> 'type')
    ELSE CASE WHEN required THEN 'must allow NULL' ELSE 'must be NOT NULL' END END
    FROM mofu_columns WHERE (NOT present AND (NOT (col ->> 'nullable') OR placed OR is_key))
      OR (present AND (affinity <> col ->> 'type' OR (NOT is_key AND required = col ->> 'nullable')))
  UNION ALL
  SELECT '"' || s.name || '" follows "' || (s.spec ->> '$.parent.table') || '". Include its parent too'
    FROM mofu_schema s WHERE s.spec ->> '$.parent.table' IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM mofu_schema p WHERE p.name = s.spec ->> '$.parent.table' AND p.actor = s.actor)
  UNION ALL
  SELECT '"' || s.name || '"."' || p.name || '" needs a local default or must allow NULL'
    FROM mofu_schema s, pragma_table_info(s.name) p
    WHERE p.name <> s.actor AND p."notnull" AND p.dflt_value IS NULL
      AND NOT EXISTS (SELECT 1 FROM json_each(s.spec, '$.columns') c WHERE c.value ->> 'name' = p.name)
  UNION ALL
  SELECT '"' || s.name || '" has a column with the same name as its actor "' || s.actor || '"'
    FROM mofu_schema s, json_each(s.spec, '$.columns') c WHERE c.value ->> 'name' = s.actor
) LIMIT 1
