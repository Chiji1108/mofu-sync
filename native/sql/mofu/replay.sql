-- Rebuild what the app sees. An insert may coalesce with a row that was
-- first made elsewhere. All other writes are to a particular generation.
CREATE TRIGGER mofu_replay AFTER INSERT ON mofu_step WHEN NEW.seq IS NOT NULL
BEGIN
  -- Remove from consideration inserts that would move the row or whose
  -- parent has gone, and updates and deletes on an old generation.
  DELETE FROM mofu_step WHERE NOT EXISTS (
    SELECT 1 FROM mofu_work w JOIN mofu_schema s ON s.name=w."table"
      LEFT JOIN mofu_work parent ON parent."table"=s.spec ->> '$.parent.table' AND parent."key"=NEW.op ->> 'parentKey'
      LEFT JOIN mofu_rows r ON r.actor=(SELECT actor FROM mofu_pass) AND r."table"=s.spec ->> '$.parent.table'
        AND r."key"=NEW.op ->> 'parentKey'
    WHERE w."table"=NEW."table" AND w."key"=NEW."key"
      AND CASE WHEN NEW.kind='insert' THEN
        (s.spec ->> 'parent' IS NULL OR EXISTS (SELECT 1 FROM
          json_each(iif(parent."key" IS NULL,r.record,parent.shown),'$.gens') WHERE atom=NEW.op ->> 'parent'))
        AND (w.shown IS NULL OR NOT EXISTS (
          SELECT 1 FROM json_each(NEW.op,'$.values') v
          WHERE (v.key=s.spec ->> 'partitionBy' OR v.key IN (SELECT value FROM json_each(s.spec,'$.parent.by')))
            AND v.atom IS NOT json_extract(w.shown,'$.values.' || json_quote(v.key))))
      ELSE EXISTS (SELECT 1 FROM json_each(w.shown,'$.gens') WHERE atom=NEW.op ->> 'gen') END);
  SELECT raise(IGNORE) WHERE NOT EXISTS (SELECT 1 FROM mofu_step);

  UPDATE mofu_work SET shown=NULL WHERE NEW.kind='delete' AND ("table","key") IN (
    WITH RECURSIVE gone(tbl,k) AS (
      SELECT NEW."table",NEW."key" UNION
      SELECT w."table",w."key" FROM gone g JOIN mofu_schema s ON s.spec ->> '$.parent.table'=g.tbl
        JOIN mofu_work w ON w."table"=s.name AND w.shown ->> 'parent'=g.k
    ) SELECT * FROM gone);

  UPDATE mofu_work SET shown=json_set(shown,
    '$.gens',CASE WHEN NEW.kind='insert' AND NOT EXISTS (SELECT 1 FROM json_each(shown,'$.gens') WHERE atom=NEW.op ->> 'gen')
      THEN json_insert(shown -> 'gens','$[#]',NEW.op ->> 'gen') ELSE shown -> 'gens' END,
    '$.values',json((SELECT json_group_object(col,v) FROM mofu_writes)))
  WHERE "table"=NEW."table" AND "key"=NEW."key" AND shown IS NOT NULL AND NEW.kind<>'delete';

  UPDATE mofu_work SET shown=json_object(
    'gens',json_array(NEW.op ->> 'gen'),'arrival',NULL,'versions',json('{}'),'restarted',json('{}'),
    'values',NEW.op -> 'values','parent',NEW.op -> 'parentKey')
  WHERE NEW.kind='insert' AND "table"=NEW."table" AND "key"=NEW."key" AND shown IS NULL;
  DELETE FROM mofu_step;
END
