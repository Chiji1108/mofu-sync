import { call, type Core, type Entry } from './index.ts'
import { first, type Sql } from './sql.ts'

/**
 * The event log, and `changed` on top of it: an extension. The core tells it what each transaction changed, and it tells
 * the app. Nothing is written for that, until `changed` throws: what it was to be told is then kept, and all that follows
 * is added behind it, until `changed` has taken each in its order.
 */
export class Events {
  private sql: Sql
  private core: () => Core
  private changed: (entry: Entry) => void | undefined
  private failed: (error: unknown) => void
  /** Whether anything waits. Read once as the actor starts, so that a change costs no reading. */
  waits = false

  constructor(options: { sql: Sql; core: () => Core; changed: (entry: Entry) => void | undefined; failed?: (error: unknown) => void }) {
    this.sql = options.sql
    this.core = options.core
    this.changed = options.changed
    this.failed = options.failed ?? ((e) => console.error(e))
  }

  start() {
    this.sql.run('create table if not exists mofu_events (seq integer primary key, entry text not null)')
    this.waits = !!first(this.sql.run('select 1 as x from mofu_events limit 1'))
  }

  /** The core's `extension`: in the transaction that changed something. */
  told = (entry: Entry) => {
    if (!this.waits && this.tell(entry)) return
    this.sql.run('insert into mofu_events (entry) values (?)', JSON.stringify(entry))
    this.waits = true
  }

  /** Tells what waits, oldest first, each in a transaction that removes it. Stops at one that `changed` throws on. */
  drain() {
    while (this.waits) {
      const next = first(this.sql.run('select seq, entry from mofu_events order by seq limit 1'))
      if (!next) return void (this.waits = false)
      let took = false
      this.core().transaction(() => {
        took = this.tell({ ...(JSON.parse(next.entry as string) as Entry), late: true })
        if (took) this.sql.run('delete from mofu_events where seq = ?', next.seq!)
      })
      if (!took) return
    }
  }

  private tell(entry: Entry): boolean {
    const undone = this.core().attemptInside(() => call(this.changed, entry))
    if (undone) this.failed(undone.error)
    return !undone
  }
}
