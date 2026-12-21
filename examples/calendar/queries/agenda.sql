-- @actor account
SELECT d.id, d.date, d.pattern, d.reminder
FROM days AS d
WHERE d.date >= :start AND d.date <= :end
ORDER BY d.date, d.id;
