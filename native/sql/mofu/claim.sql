INSERT OR IGNORE INTO mofu_client(one,client,account) VALUES(1,?1,?2)
-- next
UPDATE mofu_client SET account=?1 WHERE account='' AND ?1<>''
