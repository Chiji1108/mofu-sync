import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'

type Namespace = { name: string; binding: string; className: string; exported: string }

// Collect only the generated server projects. A module can also export
// tables and enums. Actor names need not be valid JavaScript identifiers.
async function namespaces(file: string): Promise<Namespace[]> {
  if (!existsSync(file))
    throw new Error(`No server SDK at ${file}. Set generate.server in mofu.config.ts, then run mofu generate.`)
  const exports: Record<string, unknown> = await import(pathToFileURL(file).href)
  const found: Namespace[] = []
  for (const [exported, value] of Object.entries(exports)) {
    if (!value || typeof value !== 'object' || !('definition' in value) || !('tables' in value) ||
        !('migrations' in value) || !Array.isArray(value.migrations)) continue
    const name = (value.definition as { manifest?: { actor?: unknown } } | null)?.manifest?.actor
    if (typeof name !== 'string' || !name) continue
    if (found.some(x => x.name === name)) throw new Error('Duplicate generated actor ' + name)
    const index = found.length
    found.push({ name, exported, binding: 'ACTOR_' + index, className: 'Actor' + index })
  }
  if (!found.length)
    throw new Error(`No generated actors in ${file}. Declare sync on a table and pass the generated server module.`)
  return found
}

// Build in memory. The local test policy and its credentials never become
// part of the app's Worker or its production configuration.
async function bundle(file: string, actors: Namespace[]) {
  const classes = actors.map(({ exported, className }) => `
export class ${className} extends SyncActor {
  mofu = make(this, schema[${JSON.stringify(exported)}])
}`)
  const bindings = actors.map(({ name, binding }) => `[${JSON.stringify(name)}]: env.${binding}`)
  const source = `
import { actor, credentials, routeSync, SyncActor } from '@mofu-sync/durable-objects/orm'
import * as schema from ${JSON.stringify(file)}
function make(instance, project) {
  return actor(instance.ctx, project, {
    connect: user => user === 'test' ? 'write' : null,
    writes: Object.fromEntries(Object.keys(project.tables).map(name => [name, 'anyone'])),
    attachments: { bucket: instance.env.FILES, maxBytes: 20 * 1024 ** 2 },
  })
}
${classes.join('\n')}
export default {
  fetch(request, env) {
    if (!new URL(request.url).pathname.startsWith('/sync/')) return new Response(null, { status: 404 })
    const auth = credentials(request).get('authorization')
    return routeSync(request, {
      actors: { ${bindings.join(', ')} },
      identity: auth === 'Bearer ' + env.TOKEN ? 'test' : null,
      bucket: env.FILES,
    })
  }
}`
  const { outputFiles } = await build({
    stdin: { contents: source, resolveDir: import.meta.dirname, sourcefile: 'mofu-test-worker.js' },
    bundle: true, format: 'esm', target: 'es2024', write: false,
    external: ['cloudflare:workers'],
    loader: { '.sql': 'text' },
  })
  return outputFiles[0]!.text
}

/**
 * Run a trusted generated server module in a private, temporary workerd.
 * This tests the schema and sync protocol. It uses one synthetic account
 * with write access and does not run your production access policies.
 */
export async function testWorker(entry: string | URL = 'generated/server.ts') {
  const file = typeof entry === 'string' ? resolve(entry) : fileURLToPath(entry)
  const actors = await namespaces(file)
  const script = await bundle(file, actors)
  const secret = crypto.randomUUID()
  const options = convertV4MiniflareOptions({
    script, modules: true, compatibilityDate: '2026-12-01',
    host: '127.0.0.1', port: 0, cf: false,
    bindings: { TOKEN: secret },
    r2Buckets: ['FILES'],
    durableObjects: Object.fromEntries(actors.map(({ binding, className }) => [binding, { className, useSQLite: true }])),
  })
  const worker = new Miniflare({ ...options, enableDevRegistry: false, logRequests: false, telemetry: { enabled: false } })
  let closing: Promise<void> | undefined
  const close = () => closing ??= worker.dispose()
  try {
    const server = new URL('/sync', await worker.ready).href
    return {
      server,
      /** Pass to the generated open(). Every call opens its own in-memory SQLite database. */
      device() {
        if (closing) throw new Error('This test Worker is closed')
        return { file: ':memory:', identity: 'test', server, token: async () => secret, pollInterval: false } as const
      },
      close,
      [Symbol.asyncDispose]: close,
    }
  } catch (error) {
    await close()
    throw error
  }
}
