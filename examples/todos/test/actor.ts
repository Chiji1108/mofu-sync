import { toActor } from '../../../packages/durable-objects/src/index.ts'
import { lists, todos } from '../server/schema.ts'
import { PersonActor } from '../server/person.ts'

// The example's actor in workerd. The Worker before it has no sign-in: the name of the actor is who asks.

export class TestActor extends PersonActor {
  rows() {
    const { db } = this.mofu
    return { lists: db.select().from(lists).all(), todos: db.select().from(todos).all() }
  }
}
type Env = { ACTORS: DurableObjectNamespace<TestActor> }
export default {
  async fetch(request, env) {
    const [, what, id] = new URL(request.url).pathname.split('/').filter((x) => x !== 'person').concat('', '')
    if (what === 'up') return new Response('yes')
    const actor = env.ACTORS.getByName(id!)
    return what === 'sync' ? toActor(request, { actor, identity: id! }) : Response.json(await actor.rows())
  },
} satisfies ExportedHandler<Env>
