INSERT INTO mofu_step
SELECT 1,i."table",i."key",i.change ->> 'kind',i.change,NULL
FROM mofu_inbox i JOIN mofu_pass p USING(actor)
WHERE p.mode IN ('changes','full','page') ORDER BY i.n
-- next
-- A child is held where its parent is. Children of untouched parents
-- may reference a confirmed row that a pending local delete has hidden.
UPDATE mofu_work SET base=NULL WHERE ("table","key") IN (
  WITH RECURSIVE gone(tbl,k) AS (
    SELECT w."table",w."key" FROM mofu_work w JOIN mofu_schema s ON s.name=w."table"
      LEFT JOIN mofu_work parent ON parent."table"=s.spec ->> '$.parent.table' AND parent."key"=w.base ->> 'parent'
      LEFT JOIN mofu_rows r ON r.actor=(SELECT actor FROM mofu_pass) AND r."table"=s.spec ->> '$.parent.table'
        AND r."key"=w.base ->> 'parent'
    WHERE w.base ->> 'parent' IS NOT NULL AND
      CASE WHEN parent."key" IS NOT NULL THEN parent.base WHEN r.pending THEN r.record ->> 'was' ELSE r.record END IS NULL
    UNION
    SELECT w."table",w."key" FROM gone g JOIN mofu_schema s ON s.spec ->> '$.parent.table'=g.tbl
      JOIN mofu_work w ON w."table"=s.name AND w.base ->> 'parent'=g.k
  ) SELECT * FROM gone
)
-- next
UPDATE mofu_work SET shown=base
-- next
INSERT INTO mofu_step
SELECT 1,o."table",o."key",o.op ->> 'kind',o.op,o.seq
FROM mofu_outbox o JOIN mofu_pass p USING(actor) JOIN mofu_work w USING("table","key")
ORDER BY o.seq
