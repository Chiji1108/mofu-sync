UPDATE mofu_client SET quiet=1
-- next
INSERT INTO mofu_pass
SELECT 1,name,?2,json_set(?3,
  '$.replaced',coalesce(?2='full' AND id IS NOT NULL AND id IS NOT json_extract(?3,'$.actor'),0),
  '$.reset',coalesce(?2 IN ('reset','remove','copy') OR (?2='full' AND id IS NOT NULL AND
    (id IS NOT json_extract(?3,'$.actor') OR synced_identity IS NOT json_extract(?3,'$.identity'))),0))
FROM mofu_actors WHERE name=?1
