import type { ProfileChange } from '@mofu-sync/better-auth'
import { derived } from '@mofu-sync/derived'
import {
  actor,
  arrival,
  copy,
  isVisibleTo,
  memberOf,
  reject,
  routeSync,
  SyncActor,
  type Authenticate,
  type Db,
} from '@mofu-sync/durable-objects'
import { group, inbox, members, messages, profiles, reads, summaries, user, type MessagesRow } from './generated/server.ts'

function latest(message: MessagesRow, unread: number) {
  return {
    messageId: message.id,
    author: message.author,
    preview: Array.from(message.body).slice(0, 120).join(''),
    sentAt: message.sentAt,
    unread,
  }
}

const everyone = (db: Db) => db.from(members).all()
export const views = derived(group, (d) => [
  d.materialize({
    into: summaries,
    touched: {
      members: (row) => [row],
      reads: (row) => [{ member: row.member }],
      messages: (_, db) => everyone(db),
    },
    row({ member }, db) {
      const [joined] = db.from(members).where({ member }).entries()
      if (!joined) return
      const visible = db.from(messages).where(isVisibleTo(messages, member))
      const last = visible.orderBy(arrival(messages).desc()).first()
      if (!last) return
      // Earlier history remains visible. Only messages since this membership
      // and after the read marker contribute to the badge.
      const through = db.from(reads).where({ member }).first()?.through ?? 0
      const unread = visible
        .where(arrival(messages).gt(Math.max(joined.arrival, through)))
        .where(messages.c.author.ne(member))
        .count()
      return latest(last, unread)
    },
    // A single append can update an existing summary without counting the
    // channel's history again. Edits, deletions and retries use row() above.
    added: {
      messages({ member }, held, message, db) {
        if (!db.from(messages).where({ id: message.id }).where(isVisibleTo(messages, member)).first()) return {}
        return latest(message, held.unread + Number(message.author !== member))
      },
    },
    visibility: ({ member }) => ({ visibleTo: [member] }),
    all: everyone,
  }),
])

export const toInbox = copy('group-inbox', {
  from: summaries,
  into: inbox,
  actor: 'member',
  source: 'groupId',
  columns: { messageId: 'messageId', author: 'author', preview: 'preview', sentAt: 'sentAt', unread: 'unread' },
})

type Env = {
  GROUPS: DurableObjectNamespace<Group>
  USERS: DurableObjectNamespace<User>
}

export class Group extends SyncActor<Env> {
  mofu = actor(this.ctx, group, {
    connect: memberOf(members.c.member),
    writes: {
      members: 'server',
      reads: 'server',
      summaries: 'server',
      messages({ identity, before, after }) {
        if ((before && before.author !== identity) || (after && after.author !== identity)) return reject('Wrong author')
        if (!after) return
        const body = after.body.trim()
        if (!body || body.length > 4000) return reject('Use a message between 1 and 4000 characters')
        return { values: { body, sentAt: before?.sentAt ?? Date.now() } }
      },
    },
    writers: [views],
    copies: [toInbox.with(this.env.USERS)],
  })

  // Private RPC. The application must authorize membership changes.
  join(member: string) {
    if (!this.mofu.db.from(members).where({ member }).first()) this.mofu.insert(members, { member })
  }

  leave(member: string) {
    const { db } = this.mofu
    this.mofu.transaction(() => {
      if (db.from(reads).where({ member }).first()) this.mofu.delete(reads, { member })
      if (db.from(members).where({ member }).first()) this.mofu.delete(members, { member })
    })
  }

  markRead(member: string, id: string) {
    const { db } = this.mofu
    if (!db.from(members).where({ member }).first()) return false
    const [message] = db.from(messages).where({ id }).where(isVisibleTo(messages, member)).entries()
    if (!message) return false
    const through = message.arrival
    const prior = db.from(reads).where({ member }).first()
    if (!prior) this.mofu.insert(reads, { member, through }, { visibleTo: [member] })
    else if (prior.through < through) this.mofu.update(reads, { member }, { through })
    return true
  }
}

export class User extends SyncActor<Env> {
  mofu = actor(this.ctx, user, {
    connect: (identity) => (identity === this.ctx.id.name ? 'read' : null),
    writes: { inbox: 'server', profiles: 'server' },
    copies: [toInbox.with(this.env.GROUPS)],
  })

  profile({ identity: id, revision, profile }: ProfileChange) {
    if (id !== this.ctx.id.name) throw new Error('Wrong profile recipient')
    return this.mofu.receive('accounts', revision, () => {
      const prior = this.mofu.db.from(profiles).where({ id }).first()
      if (!profile) {
        if (prior) this.mofu.delete(profiles, { id })
      } else if (prior) this.mofu.update(profiles, { id }, profile)
      else this.mofu.insert(profiles, { id, ...profile })
    })
  }
}

// Supply a Worker-side session verifier, e.g. betterAuthSync(...).authenticate.
export function sync(request: Request, env: Env, authenticate: Authenticate) {
  return routeSync(request, { actors: { group: env.GROUPS, user: env.USERS }, authenticate })
}
