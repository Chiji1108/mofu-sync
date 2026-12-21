-- One edit at a time, in the same transaction as the row. The caller's
-- ON CONFLICT policy applies inside a SQLite trigger, so no INSERT OR
-- IGNORE or UPSERT is relied upon here.
CREATE TRIGGER mofu_capture AFTER INSERT ON mofu_edit
BEGIN
  SELECT raise(ABORT,'an actor id cannot be empty') WHERE substr(NEW.actor,-1) = '/' AND instr(NEW.actor,'/') = length(NEW.actor);
  SELECT raise(ABORT,'an atomic transaction writes to one sync actor')
    WHERE EXISTS (SELECT 1 FROM mofu_atomic WHERE actor <> NEW.actor);
  SELECT raise(ABORT,'a synced row was replaced: update it, or delete it and insert it again')
    WHERE NEW.kind = 'insert' AND EXISTS (SELECT 1 FROM mofu_rows
      WHERE actor=NEW.actor AND "table"=NEW."table" AND "key"=NEW."key" AND record ->> '$.gens[0]' IS NOT NULL);
  SELECT raise(ABORT,'the row this one follows is not here')
    WHERE NEW.parent_key IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM mofu_rows r JOIN mofu_schema s ON s.name=NEW."table"
      WHERE r.actor=NEW.actor AND r."table"=s.spec ->> '$.parent.table' AND r."key"=NEW.parent_key
        AND r.record ->> '$.gens[0]' IS NOT NULL);
  SELECT raise(ABORT,'an update or delete has no synced row: run migrations before starting Mofu')
    WHERE NEW.kind <> 'insert' AND NOT EXISTS (
      SELECT 1 FROM mofu_rows WHERE actor=NEW.actor AND "table"=NEW."table" AND "key"=NEW."key");
  SELECT raise(ABORT,'a synced integer must be between -9007199254740991 and 9007199254740991')
    WHERE EXISTS (SELECT 1 FROM json_each(NEW.after_row) WHERE type='integer' AND atom NOT BETWEEN -9007199254740991 AND 9007199254740991);
  SELECT raise(ABORT,'a set is a JSON array of distinct numbers and strings')
    WHERE EXISTS (SELECT 1 FROM mofu_schema s, json_each(s.spec,'$.columns') c
      JOIN json_each(NEW.after_row) v ON v.key=c.value ->> 'name'
      WHERE s.name=NEW."table" AND c.value ->> 'representation'='set' AND
        (json_type(v.atom) IS NOT 'array' OR EXISTS (SELECT 1 FROM json_each(v.atom) WHERE type NOT IN ('text','integer','real'))
          OR (SELECT count(DISTINCT atom) FROM json_each(v.atom)) <> json_array_length(v.atom)));
  SELECT raise(ABORT,'a map is a JSON object of scalar values')
    WHERE EXISTS (SELECT 1 FROM mofu_schema s, json_each(s.spec,'$.columns') c
      JOIN json_each(NEW.after_row) v ON v.key=c.value ->> 'name'
      WHERE s.name=NEW."table" AND c.value ->> 'representation'='map' AND
        (json_type(v.atom) IS NOT 'object' OR EXISTS (SELECT 1 FROM json_each(v.atom) WHERE type IN ('array','object'))));
  SELECT raise(ABORT,'an operation changed or disappeared: read and edit the latest value in a transaction')
    WHERE NEW.kind='update' AND EXISTS (
      SELECT 1 FROM mofu_schema s, json_each(s.spec,'$.columns') c
      JOIN json_each(NEW.after_row) a ON a.key=c.value ->> 'name'
      JOIN json_each(NEW.before_row) b ON b.key=a.key
      WHERE s.name=NEW."table" AND c.value ->> 'format' GLOB 'mofu/operations/*' AND b.atom IS NOT a.atom AND EXISTS (
        SELECT key,atom,type FROM json_each(b.atom) EXCEPT SELECT key,atom,type FROM json_each(a.atom)));
  SELECT raise(ABORT,'a document cannot be written in an atomic transaction')
    WHERE EXISTS (SELECT 1 FROM mofu_atomic) AND EXISTS (
      SELECT 1 FROM mofu_schema s, json_each(s.spec,'$.columns') c JOIN json_each(NEW.after_row) v ON v.key=c.value ->> 'name'
      WHERE s.name=NEW."table" AND c.value ->> 'representation'='payload' AND length(v.atom)>0
        AND v.atom IS NOT json_extract(NEW.before_row,'$.' || json_quote(v.key)));

  INSERT INTO mofu_actors(name,last_batch)
    SELECT NEW.actor,seq FROM mofu_client WHERE NOT EXISTS (SELECT 1 FROM mofu_actors WHERE name=NEW.actor);

  INSERT INTO mofu_delta
    SELECT col, strategy, json_set(write, '$.on', generation) FROM (
      SELECT col, strategy, generation, CASE strategy
        WHEN 'counter' THEN json_object('amount', after_value - before_value)
        WHEN 'set' THEN json_object(
          'added', json((SELECT json_group_array(atom) FROM (SELECT atom FROM json_each(after_value) EXCEPT SELECT atom FROM json_each(before_value)))),
          'removed', json((SELECT json_group_array(atom) FROM (SELECT atom FROM json_each(before_value) EXCEPT SELECT atom FROM json_each(after_value)))))
        WHEN 'map' THEN json_object(
          'set', json((SELECT json_group_object(a.key, CASE a.type WHEN 'true' THEN json('true') WHEN 'false' THEN json('false') ELSE a.atom END)
            FROM json_each(after_value) a WHERE NOT EXISTS (SELECT 1 FROM json_each(before_value) b
              WHERE a.key=b.key AND a.atom IS b.atom AND (a.type IN ('integer','real') AND b.type IN ('integer','real') OR a.type=b.type)))),
          'removed', json((SELECT json_group_array(key) FROM (SELECT key FROM json_each(before_value) EXCEPT SELECT key FROM json_each(after_value)))))
        WHEN 'payload' THEN json_object('payload', after_value)
        ELSE json_object('value', after_value, 'base', version)
      END AS write FROM (
        SELECT a.key AS col, a.atom AS after_value, b.atom AS before_value,
          c.value ->> 'representation' AS strategy,
          coalesce(json_extract(r.record, '$.versions.' || json_quote(a.key)), r.arrival, 0) AS version,
          json_extract(r.record, '$.restarted.' || json_quote(a.key)) AS generation
        FROM mofu_rows r JOIN mofu_schema s ON s.name=r."table", json_each(s.spec,'$.columns') c
          JOIN json_each(NEW.after_row) a ON a.key=c.value ->> 'name' JOIN json_each(NEW.before_row) b ON a.key=b.key
        WHERE NEW.kind='update' AND r.actor=NEW.actor AND r."table"=NEW."table" AND r."key"=NEW."key" AND a.atom IS NOT b.atom
      )
    ) WHERE (strategy <> 'set' OR json_array_length(write,'$.added') + json_array_length(write,'$.removed') > 0)
        AND (strategy <> 'map' OR write ->> 'set' <> '{}' OR json_array_length(write,'$.removed') > 0);

  INSERT INTO mofu_outbox(seq,actor,"table","key",op)
    SELECT seq+1,NEW.actor,NEW."table",NEW."key",
      json_set(CASE NEW.kind
        WHEN 'insert' THEN json_object('kind','insert','gen',lower(hex(randomblob(8))),
          'values',json(NEW.after_row),'seen',(SELECT seen FROM mofu_actors WHERE name=NEW.actor),
          'after',(SELECT op ->> 'gen' FROM mofu_outbox WHERE actor=NEW.actor AND "table"=NEW."table"
            AND "key"=NEW."key" AND op ->> 'kind'='delete' ORDER BY seq DESC LIMIT 1),
          'parentKey',json(NEW.parent_key),'parent',(SELECT record ->> '$.gens[0]' FROM mofu_rows WHERE actor=NEW.actor
            AND "table"=(SELECT spec ->> '$.parent.table' FROM mofu_schema WHERE name=NEW."table") AND "key"=NEW.parent_key))
        WHEN 'update' THEN json_object('kind','update','gen',r.record ->> '$.gens[0]',
          'values',json((SELECT json_group_object(name,json(write)) FROM mofu_delta WHERE strategy='value')),
          'amounts',json((SELECT json_group_object(name,json(write)) FROM mofu_delta WHERE strategy='counter')),
          'elements',json((SELECT json_group_object(name,json(write)) FROM mofu_delta WHERE strategy='set')),
          'entries',json((SELECT json_group_object(name,json(write)) FROM mofu_delta WHERE strategy='map')),
          'payloads',json((SELECT json_group_object(name,json(write)) FROM mofu_delta WHERE strategy='payload')))
        ELSE json_object('kind','delete','gen',r.record ->> '$.gens[0]') END,
        '$.atomic',(SELECT id FROM mofu_atomic), '$.key',json(NEW."key"),
        '$.at',cast((julianday('now') - 2440587.5) * 86400000 AS integer))
    FROM mofu_client LEFT JOIN mofu_rows r ON r.actor=NEW.actor AND r."table"=NEW."table" AND r."key"=NEW."key"
    WHERE quiet=0 AND (NEW.kind <> 'update' OR EXISTS (SELECT 1 FROM mofu_delta));

  UPDATE mofu_client SET seq=seq+1 WHERE quiet=0 AND (NEW.kind <> 'update' OR EXISTS (SELECT 1 FROM mofu_delta));
  UPDATE mofu_atomic SET bytes=bytes+(SELECT length(cast(op AS blob)) FROM mofu_outbox WHERE seq=(SELECT seq FROM mofu_client))
    WHERE (SELECT quiet FROM mofu_client)=0 AND (NEW.kind <> 'update' OR EXISTS (SELECT 1 FROM mofu_delta));
  SELECT raise(ABORT,'one atomic transaction exceeds 1,000,000 bytes') WHERE (SELECT bytes FROM mofu_atomic)>1000000;

  -- Before the first edit, the confirmed values were in the app's row.
  UPDATE mofu_rows SET pending=1,
    record=json_set(record, '$.was', json_set(record, '$.arrival',arrival,'$.values',json(NEW.before_row)))
    WHERE actor=NEW.actor AND "table"=NEW."table" AND "key"=NEW."key" AND pending IS NULL
      AND (NEW.kind <> 'update' OR EXISTS (SELECT 1 FROM mofu_delta));
  UPDATE mofu_rows SET arrival=NULL, record=json_object('gens',json('[]'),'versions',json('{}'),'restarted',json('{}'),'was',record -> 'was','parent',record -> 'parent')
    WHERE NEW.kind='delete' AND actor=NEW.actor AND "table"=NEW."table" AND "key"=NEW."key";
  UPDATE mofu_rows SET record=json_set(record, '$.gens',json_array((SELECT op ->> 'gen' FROM mofu_outbox WHERE seq=(SELECT seq FROM mofu_client))))
    WHERE NEW.kind='insert' AND actor=NEW.actor AND "table"=NEW."table" AND "key"=NEW."key";
  INSERT INTO mofu_rows
    SELECT NEW.actor,NEW."table",NEW."key",NULL,1,json_object('gens',json_array(op ->> 'gen'),'versions',json('{}'),'restarted',json('{}'),'was',NULL)
    FROM mofu_outbox WHERE NEW.kind='insert' AND seq=(SELECT seq FROM mofu_client)
      AND NOT EXISTS (SELECT 1 FROM mofu_rows WHERE actor=NEW.actor AND "table"=NEW."table" AND "key"=NEW."key");
  DELETE FROM mofu_delta;
  DELETE FROM mofu_edit;
END
