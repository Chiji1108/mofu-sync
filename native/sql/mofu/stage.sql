-- The key has the same spelling as SQLite's json_array over the columns,
-- even if a server represented a whole-valued REAL as an integer.
INSERT INTO mofu_inbox(actor,"table","key",change)
SELECT ?1, s.name,
  (SELECT json_group_array(elem) FROM (SELECT CASE WHEN c.value ->> 'type' = 'real' THEN cast(k.atom AS real) ELSE k.atom END AS elem
   FROM json_each(v.value,'$.key') k JOIN json_each(s.spec,'$.columns') c
      ON c.value ->> 'name' = json_extract(s.spec,'$.key[' || k.key || ']') ORDER BY k.key)),
  v.value
FROM json_each(?2) v JOIN mofu_schema s ON s.name=v.value ->> 'table'
WHERE s.actor=substr(?1,1,instr(?1,'/')-1)
