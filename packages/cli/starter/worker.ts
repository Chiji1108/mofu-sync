import { copyFileSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { definitions } from '@mofu-sync/definition/schema'
import type { Project } from '../src/index.ts'
import { actorSchema } from '../src/migrations.ts'
import { distinct, pascal, q, upper } from '../src/names.ts'
import { actorName, sdkFiles } from '../src/project.ts'
import { note, ok } from '../src/say.ts'

const root = join(import.meta.dirname, '../../..')
const tools = ['cf', '@cloudflare/vite-plugin', '@cloudflare/workers-types', 'vite', 'typescript', '@types/node']
function packageFiles(dir: string) {
  const runtime = relative(dir, join(root, 'packages/durable-objects')).split(sep).join('/')
  const installed = join(root, 'examples/notes/node_modules')
  const devDependencies = Object.fromEntries(tools.map(pkg => {
    const file = join(installed, pkg, 'package.json')
    if (!existsSync(file)) throw new Error('Run `pnpm install --frozen-lockfile` in the Mofu checkout first.')
    return [pkg, JSON.parse(readFileSync(file, 'utf8')).version]
  }))
  return JSON.stringify({
    name: 'sync-worker', type: 'module', private: true,
    packageManager: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).packageManager,
    scripts: {
      dev: 'node key.ts local && cf dev --host 127.0.0.1 --port 8787 --strictPort',
      check: 'tsc --noEmit',
      build: 'pnpm check && cf deploy --dry-run',
      key: 'node key.ts cloud',
    },
    dependencies: { '@mofu-sync/durable-objects': 'link:' + runtime },
    devDependencies,
  }, null, 2) + '\n'
}

// This is an editable, one-time scaffold. Regeneration must never reset
// authorization rules or rename an existing Durable Object class.
export function worker(dir: string, project: Project, name: string, preview: boolean) {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(name))
    throw new Error('Choose a workers.dev name of 1–63 letters, digits or hyphens. Start and end with a letter or digit.')
  const out = join(dir, 'worker')
  if (!preview && existsSync(out)) throw new Error('worker already exists. Use `--dry-run` to preview new bindings and edit your files in place.')
  const { schema, generate } = project
  const actors = definitions(schema).map(({ manifest: { actor } }) => {
    const tables = actorSchema(schema, actor).tables
    const attachments = tables.some(t => t.columns.some(c => c.kind === 'attachment'))
    const writes = tables.map(t => {
      if (t.columns.some(c => c.payload)) throw new Error('Configure your binary formats by hand for ' + t.name)
      // Escrow requires verified installation identities. No private token
      // shared across devices may authorize consumption on its own.
      const restricted = t.columns.some(c => c.extension?.root)
      if (restricted) note(t.name + ' is server-only. Supply installation credentials before allowing device writes.')
      return `      [${q(t.name)}]: '${restricted ? 'server' : 'anyone'}',`
    }).join('\n')
    return {
      actor, exported: actorName(project, actor), binding: 'ACTOR_' + upper(actor),
      className: pascal(actor) + 'Actor', writes, attachments,
    }
  })
  if (!actors.length) throw new Error('Declare sync on a table and run `mofu migrate --name share` first.')
  if (!generate.server) throw new Error("Add server: './generated/server.ts' under generate in mofu.config.ts and run `mofu generate`.")
  distinct(actors.map(a => a.className), 'Worker classes')
  distinct(actors.map(a => a.binding), 'Worker bindings')
  const expected = sdkFiles(project, dir).get(generate.server)
  const server = resolve(dir, generate.server)
  if (!existsSync(server) || expected !== readFileSync(server, 'utf8'))
    throw new Error('The server SDK is missing or stale. Run `mofu generate` first.')
  const path = relative(out, server).split(sep).join('/')
  const files = actors.some(a => a.attachments)
  for (const a of actors) note(`${a.actor} → ${a.className} (${a.binding})`)
  if (files && (name.length > 57 || name !== name.toLowerCase()))
    throw new Error('The R2 bucket appends -files to your Worker name. Use up to 57 lowercase letters, digits or hyphens.')
  if (files) note('Attachments use R2. Review the bucket and file size limit before deploying.')
  const source = `import { actor, routeSync, SyncActor as Base, type ActorBindings } from '@mofu-sync/durable-objects/orm'
import * as schema from ${q(path)}
import { identify } from './auth.ts'

type Env = {
  MOFU_TOKEN: string
${actors.map(a => `  ${a.binding}: DurableObjectNamespace<${a.className}>`).join('\n')}${files ? '\n  FILES: R2Bucket' : ''}
}

// Only the private account can connect. Review each table's write policy
// before accepting other accounts. Keep the class names stable on deploy.
${actors.map(a => `export class ${a.className} extends Base<Env> {
  protected mofu = actor(this.ctx, schema.${a.exported}, {
    connect: identity => identity === 'owner' ? 'write' : null,
    writes: {
${a.writes}
    },${a.attachments ? '\n    attachments: { bucket: this.env.FILES, maxBytes: 20 * 1024 ** 2 },' : ''}
  })
}`).join('\n\n')}

export default {
  fetch(request, env) {
    if (!new URL(request.url).pathname.startsWith('/sync/')) return new Response(null, { status: 404 })
    return routeSync(request, {
      identity: identify(request, env.MOFU_TOKEN),
      actors: {
${actors.map(a => `        [${q(a.actor)}]: env.${a.binding},`).join('\n')}
      } satisfies ActorBindings<typeof schema>,${files ? '\n      bucket: env.FILES,' : ''}
    })
  },
} satisfies ExportedHandler<Env>
`
  const config = `import { bindings, defineConfig, exports } from 'cf/config'

const name = ${q(name)}
export default defineConfig({
  worker: {
    name,
    entrypoint: './worker.ts',
    compatibilityDate: '2026-12-01',
    workersDev: true,
    exports: {
${actors.map(a => `      ${a.className}: exports.durableObject({ storage: 'sqlite' }),`).join('\n')}
    },
    env: {
      MOFU_TOKEN: bindings.secret(),
${actors.map(a => `      ${a.binding}: bindings.durableObject({ worker: name, exportName: '${a.className}' }),`).join('\n')}${files ? "\n      FILES: bindings.r2({ name: name + '-files' })," : ''}
    },
  },
})
`
  const pkg = packageFiles(out)
  if (preview) {
    console.log(source + '\n' + config)
    return ok('Dry run complete. No files or Cloudflare resources were created.')
  }
  const stage = mkdtempSync(join(dir, '.mofu-worker-'))
  try {
    for (const file of ['auth.ts', 'key.ts', 'tsconfig.json', 'vite.config.ts'])
      copyFileSync(join(import.meta.dirname, 'worker', file), join(stage, file))
    const write = (file: string, text: string) => writeFileSync(join(stage, file), text, { flag: 'wx' })
    write('.gitignore', 'node_modules/\ndist/\n.wrangler/\n.cloudflare/\n.env*\n.dev.vars*\n')
    // Use the platform package that ships workerd. No postinstall needs
    // access to the developer's environment or deployment credentials.
    write('pnpm-workspace.yaml', 'packages: []\nallowBuilds:\n  workerd: false\n')
    write('package.json', pkg)
    write('cloudflare.config.ts', config)
    write('worker.ts', source)
    if (existsSync(out)) throw new Error('worker already exists.')
    renameSync(stage, out)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
  ok('Created worker/ for one private account. Nothing was deployed.')
  note('Run `pnpm --dir worker install` and `pnpm --dir worker dev` for localhost.')
  note('Read worker/auth.ts and worker/worker.ts before deployment. Keep the token off public clients.')
}
