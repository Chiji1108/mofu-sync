-- @actor notebook
SELECT n.id, n.title, count(*) AS replies
FROM notes AS n
JOIN comments AS c ON c.note = n.id
WHERE n.views >= :minimum
GROUP BY n.id, n.title
ORDER BY replies DESC, n.id
LIMIT :limit;
