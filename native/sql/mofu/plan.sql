-- Only identifiers and literals from the local schema are substituted in
-- SQL. Actor ids, keys and values from the network are always bound.
WITH RECURSIVE ordered(name, depth) AS (
  SELECT name,0 FROM mofu_schema WHERE spec ->> '$.parent.table' IS NULL
  UNION ALL
  SELECT s.name,depth+1 FROM mofu_schema s JOIN ordered o ON s.spec ->> '$.parent.table'=o.name
), cols AS (
  SELECT tbl, position, name, '"' || replace(name, '"', '""') || '"' AS q,
    col ->> 'type' AS type, is_key, placed
  FROM mofu_columns WHERE present
), parts AS (
  SELECT tbl, position, name, q, is_key, placed,
    CASE WHEN type = 'blob' THEN 'iif(@.' || q || ' IS NULL, NULL, lower(hex(@.' || q || ')))'
         ELSE '@.' || q END AS read,
    CASE WHEN type = 'blob' THEN 'unhex(' ELSE '' END ||
      'json_extract(w.shown, ' || quote('$.values.' || json_quote(name)) || ')' ||
      CASE WHEN type = 'blob' THEN ')' ELSE '' END AS write
  FROM cols
), keys AS (
  SELECT s.name AS tbl, k.key AS n, c.q, c.type
  FROM mofu_schema s, json_each(s.spec, '$.key') k JOIN cols c ON c.tbl = s.name AND c.name = k.value
), plan AS (
SELECT
  depth,s.name AS tbl, s.actor AS kind, s.spec,
  '"' || replace(s.name, '"', '""') || '"' AS tab,
  '"' || replace(s.actor, '"', '""') || '"' AS owner,
  quote(s.name) AS literal, quote(s.actor || '/') AS prefix,
  (SELECT group_concat(q || ' COLLATE BINARY', ', ') FROM (SELECT * FROM keys WHERE tbl = s.name ORDER BY n)) AS keys,
  (SELECT group_concat('json_extract(w."key", ''$[' || n || ']'')', ', ') FROM (SELECT * FROM keys WHERE tbl = s.name ORDER BY n)) AS key_values,
  (SELECT group_concat('t.' || q || ' COLLATE BINARY = json_extract(w."key", ''$[' || n || ']'')', ' AND ') FROM (SELECT * FROM keys WHERE tbl = s.name ORDER BY n)) AS matches,
  (SELECT group_concat(q, ', ') FROM (SELECT * FROM parts WHERE tbl = s.name ORDER BY position)) AS names,
  (SELECT group_concat(write, ', ') FROM (SELECT * FROM parts WHERE tbl = s.name ORDER BY position)) AS writes,
  (SELECT group_concat(q || ' = ' || write, ', ') FROM (SELECT * FROM parts WHERE tbl = s.name AND NOT is_key ORDER BY position)) AS updates,
  (SELECT 'json_object(' || group_concat(quote(name) || ', ' || read, ', ') || ')' FROM (SELECT * FROM parts WHERE tbl = s.name ORDER BY position)) AS vals,
  (SELECT 'json_array(' || group_concat('@.' || q, ', ') || ')' FROM (SELECT * FROM keys WHERE tbl = s.name ORDER BY n)) AS row_key,
  (SELECT group_concat('t.' || q || ' COLLATE BINARY = json_extract(d."key", ''$[' || n || ']'')', ' AND ') FROM (SELECT * FROM keys WHERE tbl = s.name ORDER BY n)) AS lookup,
  (SELECT group_concat('OLD.' || q || ' COLLATE BINARY IS NOT NEW.' || q, ' OR ') FROM parts WHERE tbl = s.name AND (is_key OR placed)) AS fixed,
  (SELECT group_concat('NEW.' || q || ' IS NULL', ' OR ') FROM (SELECT * FROM keys WHERE tbl = s.name ORDER BY n)) AS missing,
  (SELECT group_concat('CASE typeof(NEW.' || q || ') WHEN ''integer'' THEN 8 WHEN ''real'' THEN 8 ELSE coalesce(length(cast(NEW.' || q || ' AS blob)),0) END', ' + ') FROM (SELECT * FROM parts WHERE tbl = s.name ORDER BY position)) AS size,
  coalesce((SELECT 'json_array(' || group_concat('NEW."' || replace(value, '"', '""') || '"', ', ') || ')' FROM json_each(s.spec, '$.parent.by')), 'NULL') AS parent_key,
  coalesce((SELECT group_concat('DELETE FROM "' || replace(f.name, '"', '""') || '" WHERE "' || s.actor || '" COLLATE BINARY = OLD."' || s.actor || '" AND ' ||
    (SELECT group_concat('"' || replace(b.value, '"', '""') || '" COLLATE BINARY = OLD.' || k.q, ' AND ')
     FROM json_each(f.spec, '$.parent.by') b JOIN keys k ON k.n = b.key AND k.tbl = s.name) || ';', ' ')
    FROM mofu_schema f WHERE f.spec ->> '$.parent.table' = s.name), '') AS cascade
FROM mofu_schema s JOIN ordered ON ordered.name=s.name
)
SELECT *,
  replace(row_key, '@.', 'NEW.') AS new_key, replace(row_key, '@.', 'OLD.') AS old_key,
  replace(row_key, '@.', 't.') AS t_key, replace(vals, '@.', 't.') AS t_values,
  replace(vals, '@.', 'NEW.') AS new_values, replace(vals, '@.', 'OLD.') AS old_values,
  '"mofu_update_' || substr(tab,2) AS update_trigger,
  '"mofu_insert_' || substr(tab,2) AS insert_trigger,
  '"mofu_delete_' || substr(tab,2) AS delete_trigger,
  iif(cascade = '', '', 'UPDATE mofu_client SET quiet=quiet+2; ' || cascade || ' UPDATE mofu_client SET quiet=quiet-2;') AS cascade_body
FROM plan ORDER BY depth,tbl
