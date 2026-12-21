SELECT id,size,type,state,upload,marks FROM mofu_files
WHERE actor=?1 AND made AND state<>'stored' ORDER BY touched,id
