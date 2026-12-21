INSERT INTO preferences (id, value)
VALUES (:id, :value)
ON CONFLICT (id) DO UPDATE SET value = excluded.value
RETURNING id, value;
