-- @actor notebook
-- @param term text?
SELECT id, title, rating FROM notes
WHERE :term IS NULL OR title = :term
ORDER BY title, id;
