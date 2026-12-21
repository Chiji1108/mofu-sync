-- The account can own a local file before it has any shared tables.
-- Assign the replica identity once, on the first shared migration.
INSERT INTO mofu_client(one,client,account) VALUES(1,?1,?2)
ON CONFLICT(one) DO UPDATE SET client=excluded.client
WHERE mofu_client.client='' AND excluded.client<>''
-- next
UPDATE mofu_client SET account=?1 WHERE account='' AND ?1<>''
