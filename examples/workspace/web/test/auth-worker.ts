import { instrument } from '../../../../packages/better-auth/test/count.ts'
// A local test fixture. These fault injection and inspection routes must
// never be exported by the example application's production Worker.
import { betterAuthSync } from '@mofu-sync/better-auth'
import { routeSync } from '@mofu-sync/durable-objects'
import { actor, SyncActor } from '@mofu-sync/durable-objects/orm'
import { Escrow } from '@mofu-sync/escrow'
import { space, stock } from '../../../fieldbook/generated/server.ts'
import { auth, access, Sessions as WorkspaceSessions } from '../../server/auth.ts'
import app, { PersonActor as Person, WorkspaceActor as Workspace } from '../../server/local.ts'
import { profiles } from '../../server/schema.ts'
import type { Env } from '../../server/worker.ts'
export { LocalStream, MeaningIndex } from '../../server/local.ts'

type TestEnv = Env & { SPACES: DurableObjectNamespace<Inventory> }

export class Sessions extends WorkspaceSessions {
  protected override targets() {
    return { ...super.targets(), space: (this.env as TestEnv).SPACES }
  }
}

// The Fieldbook generated schema, restricted to an actor named for its owner.
export class Inventory extends SyncActor {
  protected mofu = actor(this.ctx, space, {
    connect: (identity) => (this.ctx.id.name === identity ? 'write' : null),
    writes: { pages: 'server', stock: 'anyone' },
  })
  prepareStock() {
    this.mofu.insert(stock, { id: 'coffee', quantity: Escrow.create(4).grant('phone', 4, 'grant') })
  }
}

export class PersonActor extends Person {
  current() {
    return this.mofu.db.from(profiles).first() ?? null
  }
}
export class WorkspaceActor extends Workspace {
  failNext() {
    this.ctx.storage.kv.put('fail', true)
  }
  closes() {
    return this.ctx.storage.kv.get<number>('calls') ?? 0
  }
  override endSession(identity: string, id: string, until: number) {
    this.ctx.storage.kv.put('calls', this.closes() + 1)
    if (this.ctx.storage.kv.get('fail')) {
      this.ctx.storage.kv.delete('fail')
      throw new Error('simulated temporary RPC failure')
    }
    super.endSession(identity, id, until)
  }
}

export default {
  async fetch(request: Request, env: TestEnv, ctx: ExecutionContext) {
    const { origin, pathname, searchParams } = new URL(request.url)
    if (!pathname.startsWith('/test/')) return app.fetch(request, env, ctx)
    const id = searchParams.get('id') ?? 'unknown'
    const people = env.PEOPLE as DurableObjectNamespace<PersonActor>
    const workspaces = env.WORKSPACES as DurableObjectNamespace<WorkspaceActor>
    switch (pathname) {
      case '/test/stock':
        await env.SPACES.getByName(id).prepareStock()
        return Response.json(true)
      case '/test/fail':
        await workspaces.getByName(id).failNext()
        return Response.json(true)
      case '/test/closes':
        return Response.json(await workspaces.getByName(id).closes())
      case '/test/current':
        return Response.json(await people.getByName(id).current())
      case '/test/replay':
        return Response.json(
          await people.getByName(id).profile({
            identity: id,
            revision: Number(searchParams.get('revision')),
            profile: { name: 'stale', image: null, suspended: false },
          }),
        )
      case '/test/drain':
        return Response.json(await access(env).drain(Number(searchParams.get('limit') ?? 64)))
      case '/test/suspend':
        return Response.json(await access(env).suspend(id, searchParams.get('enabled') !== 'true'))
      case '/test/fail-profile':
        return Response.json(
          await betterAuthSync({
            database: env.DB,
            sessions: env.SESSIONS,
            issuer: 'workspace',
            secret: env.SYNC_SECRET,
            profile: async (event) => {
              if (searchParams.has('lost-ack')) await env.PEOPLE.getByName(event.identity).profile(event)
              throw new Error('simulated failed profile delivery')
            },
          }).drain(),
        )
    }
    let calls = 0
    const measured = {
      ...env,
      DB: instrument(env.DB, (n) => {
        calls += n
      }),
    }
    const authn = auth(measured, origin, pathname.startsWith('/test/validate/'))
    let response: Response
    if (pathname === '/test/installation') {
      response = await betterAuthSync({
        database: measured.DB,
        sessions: env.SESSIONS,
        issuer: 'workspace',
        secret: env.SYNC_SECRET,
        installation: ({ identity, session }) =>
          measured.DB.prepare('SELECT installation FROM verified_devices WHERE owner=? AND sid=?')
            .bind(identity, session.id)
            .first<string>('installation'),
      }).issue(request, authn)
    } else if (pathname === '/test/issue') {
      response = await betterAuthSync({
        database: measured.DB,
        sessions: env.SESSIONS,
        issuer: 'workspace',
        secret: env.SYNC_SECRET,
        lifetimeSeconds: Number(searchParams.get('ttl') ?? '180'),
      }).issue(request, authn)
    } else {
      const actors = { workspace: env.WORKSPACES, person: env.PEOPLE, space: env.SPACES }
      response =
        pathname.startsWith('/test/validate/') || pathname.startsWith('/test/session/')
          ? await routeSync(request, {
              actors,
              identity: (await authn.api.getSession({ headers: request.headers }))?.user.id ?? null,
            })
          : await routeSync(request, { actors, authenticate: access(measured).authenticate })
    }
    const result = new Response(response.body, response)
    result.headers.set('x-d1-statements', String(calls))
    return result
  },
}
