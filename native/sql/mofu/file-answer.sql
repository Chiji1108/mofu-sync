-- An interrupted completion can be answered with 'stored' on the next
-- handshake. A new upload grant invalidates every receipt for the old one.
UPDATE mofu_files SET state=?3,upload=?4,
  marks=CASE WHEN upload=?4 THEN marks ELSE '[]' END
WHERE actor=?1 AND id=?2 AND state='unsent'
  AND (state<>?3 OR upload IS NOT ?4)
