SELECT c.bytes FROM mofu_file_chunks c JOIN mofu_files f USING(actor,id)
WHERE c.actor=?1 AND c.id=?2 AND f.size=?3 AND f.type=?4 ORDER BY c.part
