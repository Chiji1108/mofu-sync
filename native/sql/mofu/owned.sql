SELECT 'DROP TRIGGER "' || replace(name,'"','""') || '"' AS statement
FROM sqlite_schema WHERE type='trigger' AND (
  name IN ('mofu_capture','mofu_confirm','mofu_replay')
  OR name GLOB 'mofu_observe_*' OR name GLOB 'mofu_insert_*' OR name GLOB 'mofu_update_*' OR name GLOB 'mofu_delete_*'
)
