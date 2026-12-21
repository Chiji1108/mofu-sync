-- @actor notebook
DELETE FROM notes WHERE id IN (:ids);
