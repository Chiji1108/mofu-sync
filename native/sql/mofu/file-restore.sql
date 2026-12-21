-- An upload can exist before the first row in an actor. Keep its bytes
-- available for review, but never publish it on behalf of a restored copy.
UPDATE mofu_files SET state='restored',upload=NULL,marks='[]'
  WHERE made AND state='unsent'
