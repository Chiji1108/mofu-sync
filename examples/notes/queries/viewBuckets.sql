-- @actor notebook
-- @param through integer
-- @result bucket integer
WITH RECURSIVE series(bucket) AS (
  SELECT 0
  UNION ALL
  SELECT bucket + 1 FROM series WHERE bucket < :through
)
SELECT series.bucket, count(n.id) AS total
FROM series
LEFT JOIN notes AS n ON n.views = series.bucket
GROUP BY series.bucket
ORDER BY series.bucket;
