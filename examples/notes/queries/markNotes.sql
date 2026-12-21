-- @actor notebook
UPDATE notes SET starred = :starred
WHERE id IN (:ids)
RETURNING id, starred;
