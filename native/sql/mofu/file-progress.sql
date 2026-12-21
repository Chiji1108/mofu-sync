-- Only advance the matching upload, exactly one part at a time.
UPDATE mofu_files SET marks=json_insert(marks,'$[#]',?5)
WHERE actor=?1 AND id=?2 AND upload=?3 AND state='unsent'
  AND json_array_length(marks)=?4-1
