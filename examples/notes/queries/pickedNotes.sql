-- @actor notebook
SELECT id, title, views, preview FROM notes
WHERE id IN (:ids) AND views BETWEEN :minimum AND :maximum
ORDER BY id;
