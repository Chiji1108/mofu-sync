-- Fold server changes in wire order. A page is a snapshot of its rows.
-- For partial tables the actor also announces edits outside the device's
-- ranges. For a whole table a missing generation requires a new snapshot.
CREATE TRIGGER mofu_confirm AFTER INSERT ON mofu_step WHEN NEW.seq IS NULL
BEGIN
  SELECT raise(ABORT,'mofu: out of step')
  FROM mofu_work w, mofu_schema s, mofu_pass p
  WHERE w."table"=NEW."table" AND w."key"=NEW."key" AND s.name=w."table" AND p.mode<>'page'
    AND CASE WHEN NEW.kind='insert' THEN w.base IS NOT NULL
      ELSE NOT (s.spec ->> 'paged') AND s.spec ->> 'partitionBy' IS NULL AND s.spec ->> 'parent' IS NULL
        AND NOT EXISTS (SELECT 1 FROM json_each(w.base,'$.gens') WHERE atom=NEW.op ->> 'gen') END;

  UPDATE mofu_work SET base=json_object(
    'gens',json((SELECT json_group_array(gen) FROM (
      SELECT NEW.op ->> 'gen' AS gen UNION ALL SELECT atom FROM json_each(NEW.op,'$.gens')))),
    'arrival',NEW.op ->> 'arrival','values',NEW.op -> 'values',
    'versions',json(coalesce(NEW.op ->> 'versions','{}')),
    'restarted',json(coalesce(NEW.op ->> 'restarted','{}')),
    'parent',CASE WHEN s.spec ->> 'parent' IS NOT NULL THEN
      json((SELECT json_group_array(json_extract(NEW.op,'$.values.' || json_quote(b.value)))
        FROM json_each(s.spec,'$.parent.by') b)) END)
  FROM mofu_schema s, mofu_pass p
  WHERE NEW.kind='insert' AND "table"=NEW."table" AND "key"=NEW."key" AND s.name=NEW."table"
    AND (p.mode='page' OR (NOT (s.spec ->> 'paged') AND s.spec ->> 'partitionBy' IS NULL) OR EXISTS (
      SELECT 1 FROM mofu_partitions h, json_each(h.ranges) r
      WHERE h.actor=p.actor AND h."table"=NEW."table"
        AND h.part=json_quote(json_extract(NEW.op,'$.values.' || json_quote(s.spec ->> 'partitionBy')))
        AND NEW.op ->> 'arrival' > r.value ->> 0
        AND NEW.op ->> 'arrival' <= coalesce(r.value ->> 1,9007199254740991)));

  UPDATE mofu_work SET base=CASE WHEN NEW.kind='update' THEN json_set(base,
    '$.gens',json((SELECT json_group_array(DISTINCT gen) FROM (
      SELECT atom AS gen FROM json_each(base,'$.gens') UNION ALL SELECT atom FROM json_each(NEW.op,'$.gens')))),
    '$.versions',json_patch(base -> 'versions',coalesce(NEW.op ->> 'versions','{}')),
    '$.restarted',json_patch(base -> 'restarted',coalesce(NEW.op ->> 'restarted','{}')),
    '$.values',json((SELECT json_group_object(col,v) FROM (
      SELECT a.key AS col,a.atom AS v FROM json_each(base,'$.values') a
        WHERE NOT EXISTS (SELECT 1 FROM json_each(NEW.op,'$.values') b WHERE b.key=a.key)
      UNION ALL SELECT key,atom FROM json_each(NEW.op,'$.values'))))) END
  WHERE NEW.kind<>'insert' AND "table"=NEW."table" AND "key"=NEW."key"
    AND EXISTS (SELECT 1 FROM json_each(base,'$.gens') WHERE atom=NEW.op ->> 'gen');
  DELETE FROM mofu_step;
END
