-- Coalesce touching or overlapping page ranges, retaining the open head.
INSERT INTO mofu_partitions(actor,"table",part,touched,ranges)
WITH arriving AS (
  SELECT p.actor,p.info ->> 'table' AS tbl,json_quote(j.value ->> 'partition') AS part,
         j.value ->> 'after' AS lo,coalesce(j.value ->> 'through',9223372036854775807) AS hi
  FROM mofu_pass p, json_each(p.info,'$.ranges') j
), spans AS (
  SELECT * FROM arriving
  UNION ALL
  SELECT h.actor,h."table",h.part,j.value ->> 0,coalesce(j.value ->> 1,9223372036854775807)
  FROM mofu_partitions h,json_each(h.ranges) j WHERE h.actor=(SELECT actor FROM mofu_pass)
    AND h."table"=(SELECT info ->> 'table' FROM mofu_pass) AND h.part IN (SELECT part FROM arriving)
), edges AS (
  SELECT *,max(hi) OVER (PARTITION BY part ORDER BY lo,hi ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS prev FROM spans
), groups AS (
  SELECT *,sum(iif(prev>=lo,0,1)) OVER (PARTITION BY part ORDER BY lo,hi) AS island FROM edges
), merged AS (
  SELECT actor,tbl,part,min(lo) AS start,nullif(max(hi),9223372036854775807) AS end
  FROM groups GROUP BY part,island ORDER BY part,start
)
SELECT actor,tbl,part,unixepoch(),json_group_array(json_array(start,end)) FROM merged GROUP BY actor,tbl,part
ON CONFLICT DO UPDATE SET ranges=excluded.ranges,touched=excluded.touched
