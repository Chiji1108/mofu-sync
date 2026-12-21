import { inbox, open } from './generated/client.ts'

type Database = Awaited<ReturnType<typeof open>>

// The inbox screen holds only one actor, even for a member of many groups.
export function watchInbox(db: Database, identity: string, render: (rows: (typeof inbox.$inferSelect)[]) => void) {
  const me = db.user(identity)
  const release = me.hold()
  const rows = me.from(inbox).orderBy(inbox.c.sentAt.desc(), inbox.c.groupId.asc()).watch()
  const update = () => {
    const result = rows.current
    if (result.state === 'ready') render(result.value)
  }
  const unsubscribe = rows.subscribe(update)
  update()
  return () => {
    unsubscribe()
    release()
  }
}
