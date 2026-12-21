SELECT json_object(
  'version',cursor,'lastBatch',last_batch,'client',client,'account',account,
  'actor',id,'identity',synced_identity,'sent',sent
) AS message FROM mofu_actors,mofu_client WHERE name=?1
