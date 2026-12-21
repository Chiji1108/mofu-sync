import { createFileRoute, Link } from '@tanstack/react-router'
import { DynamicCodeBlock } from 'fumadocs-ui/components/dynamic-codeblock'
import { Tabs, TabsContent, TabsList, TabsTrigger } from 'fumadocs-ui/components/tabs'
import { HomeLayout } from 'fumadocs-ui/layouts/home'
import { ArrowDown, CircleCheck, Cloud, Database, Moon, ServerOff, Terminal, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import {
  siJetpackcompose,
  siKotlin,
  siReact,
  siRust,
  siSolid,
  siSvelte,
  siSwift,
  siTypescript,
  siVuedotjs,
  type SimpleIcon,
} from 'simple-icons'
import { SyncSteps } from '@/components/simulators/sync'
import { definition, generated, screens, writes } from '@/lib/example'
import { baseOptions, homeLinks } from '@/lib/layout.shared'
import { gitConfig } from '@/lib/shared'

export const Route = createFileRoute('/')({
  component: Home,
})

const strategies: { rule: string; holds: string; use: string }[] = [
  { rule: 'Default', holds: 'the last write to arrive wins', use: 'most columns' },
  { rule: 'resolve.rejectConflict()', holds: 'keeps the current value and tells the writer', use: 'a task’s assignee' },
  { rule: 'resolve.latestEdit()', holds: 'the later edit wins', use: 'a field one person edits on two devices' },
  { rule: 'resolve.max()', holds: 'the larger value wins', use: 'read position' },
  { rule: 'resolve.any()', holds: 'true if either side is true', use: 'a “done” flag' },
  { rule: 'counter()', holds: 'increments add up', use: 'votes, visits' },
  { rule: 'set(), map()', holds: 'each element or key merges on its own', use: 'tags, named settings' },
  { rule: 'escrow()', holds: 'each installation spends only its allocation', use: 'stock, quotas' },
  { rule: 'richText()', holds: 'edits merge by character and mark', use: 'shared notes' },
  { rule: 'orderedList()', holds: 'moves keep a stable item id', use: 'playlists' },
  { rule: 'point()', holds: 'coordinates move together', use: 'places near you' },
]

const why: { icon: LucideIcon; title: string; body: string }[] = [
  {
    icon: Cloud,
    title: 'In your own account.',
    body: 'The server is a Durable Object class in your Worker. Your data stays in your Cloudflare account, next to the rest of your app.',
  },
  {
    icon: Database,
    title: 'One SQLite per workspace.',
    body: 'A workspace, a document or a person is a sync actor: one Durable Object with its own SQLite, which your server code reads and writes like any other.',
  },
  {
    icon: Moon,
    title: 'Sleeps when idle.',
    body: 'An actor sleeps with its sockets open, and wakes for a message or for an alarm it set for its own maintenance. It does not run in between.',
  },
  {
    icon: ServerOff,
    title: 'No sync service to run.',
    body: 'No database to host or replicate. Deploying your Worker deploys sync.',
  },
]

const support = [
  { where: 'Web, Node', language: 'TypeScript', storage: 'SQLocal, node:sqlite', ui: ['React', 'Vue', 'Svelte', 'Solid'] },
  { where: 'iOS, macOS, watchOS', language: 'Swift', storage: 'System SQLite', ui: ['SwiftUI', 'WidgetKit'] },
  { where: 'Android, JVM', language: 'Kotlin', storage: 'AndroidX SQLite', ui: ['Jetpack Compose', 'App widgets'] },
  { where: 'Desktop', language: 'Rust', storage: 'rusqlite', ui: ['Tokio subscriptions'] },
]

const marks: Record<string, SimpleIcon> = {
  TypeScript: siTypescript,
  Swift: siSwift,
  Kotlin: siKotlin,
  Rust: siRust,
  React: siReact,
  Vue: siVuedotjs,
  Svelte: siSvelte,
  Solid: siSolid,
  SwiftUI: siSwift,
  'Jetpack Compose': siJetpackcompose,
}

/** How light a colour is, from 0 to 1. */
function lightness(hex: string) {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** A name with its mark before it, where it has one. A mark too dark or too light to be seen on both themes takes the text's colour. */
function Named({ name, children }: { name: string; children?: ReactNode }) {
  const mark = marks[name]
  const seen = mark && lightness(mark.hex) > 0.15 && lightness(mark.hex) < 0.78
  return (
    <span className="inline-flex items-center gap-1.5">
      {mark && (
        <svg viewBox="0 0 24 24" className="size-4 shrink-0" fill={seen ? `#${mark.hex}` : 'currentColor'} aria-hidden>
          <path d={mark.path} />
        </svg>
      )}
      {children ?? name}
    </span>
  )
}

function Heading({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 text-center">
      <h2 className="text-3xl font-semibold tracking-tight text-balance md:text-4xl">{title}</h2>
      <p className="max-w-2xl text-fd-muted-foreground text-balance">{children}</p>
    </div>
  )
}

function Box({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div className={`flex flex-col items-center gap-1 rounded-xl border bg-fd-card p-5 text-center ${className}`}>{children}</div>
  )
}

function Docs({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to="/docs/$" params={{ _splat: to }} className="underline underline-offset-4">
      {children}
    </Link>
  )
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="flex items-center gap-3 text-2xl font-semibold tracking-tight">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[#e8913a] text-base text-white">{n}</span>
        {title}
      </h3>
      <p className="text-fd-muted-foreground">{children}</p>
    </div>
  )
}

function Home() {
  return (
    <HomeLayout {...baseOptions()} links={homeLinks}>
      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-24 px-6 py-16 md:py-24">
        <section className="flex flex-col items-center gap-6 text-center">
          <p className="text-sm text-fd-muted-foreground">Open source · Pre-release · TypeScript, Swift, Kotlin and Rust</p>
          <h1 className="text-5xl font-semibold tracking-tight text-balance md:text-7xl">
            Local-first sync for SQLite.
            <br />
            <span className="text-[#e8913a]">Powered by Durable Objects.</span>
          </h1>
          <p className="max-w-2xl text-lg text-fd-muted-foreground text-balance">
            Define one schema. Generate typed queries, live subscriptions and offline sync for four languages. Your data stays in
            your own Cloudflare account.
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            <Link
              to="/docs/$"
              params={{ _splat: 'sdk' }}
              className="rounded-full bg-fd-primary px-5 py-2.5 text-sm font-medium text-fd-primary-foreground transition-opacity hover:opacity-90"
            >
              Try two devices →
            </Link>
            <a
              href={`https://github.com/${gitConfig.user}/${gitConfig.repo}`}
              className="rounded-full border px-5 py-2.5 text-sm font-medium transition-colors hover:bg-fd-accent"
            >
              GitHub
            </a>
          </div>
        </section>

        <section className="flex flex-col gap-12">
          <Heading title="Local queries. Shared data.">
            Run the same schema on a laptop, phone or watch. Mofu records each edit in SQLite and sends it when the device can reach
            the actor.
          </Heading>

          <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
            <Step n={1} title="Read and write locally.">
              Use the generated models or write SQL. Both paths record changes in the same transaction.
            </Step>
            <Tabs defaultValue="TypeScript">
              <TabsList>
                {writes.map(({ language }) => (
                  <TabsTrigger key={language} value={language}>
                    <Named name={language}>{language}</Named>
                  </TabsTrigger>
                ))}
              </TabsList>
              {writes.map(({ language, lang, orm, file, code, read }) => (
                <TabsContent key={language} value={language}>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold">
                      <Named name={orm} />
                    </span>
                  </div>
                  <p className="mb-1 text-sm font-medium text-fd-muted-foreground">Read</p>
                  <DynamicCodeBlock lang={read.lang} code={read.code} codeblock={{ title: read.file }} />
                  <p className="mt-3 mb-1 text-sm font-medium text-fd-muted-foreground">Write</p>
                  <DynamicCodeBlock lang={lang} code={code} codeblock={{ title: file }} />
                  <p className="mt-2 flex items-center gap-2 text-sm font-medium">
                    <CircleCheck className="size-4 text-green-500" aria-hidden /> Works offline with local SQLite.
                  </p>
                </TabsContent>
              ))}
            </Tabs>
            <p className="text-center text-sm text-fd-muted-foreground text-balance">
              These snippets come from the Notes app and its tests.{' '}
              <Docs to="sdk/clients">See the complete setup for each SDK</Docs>
            </p>
          </div>

          <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
            <Step n={2} title="Observe a query or sync status.">
              A local commit or an incoming change updates the screen. Hold an actor while a screen is active, or call sync once for
              a short refresh.
            </Step>
            <Tabs defaultValue="React">
              <TabsList>
                {screens.map(({ framework }) => (
                  <TabsTrigger key={framework} value={framework}>
                    <Named name={framework}>{framework}</Named>
                  </TabsTrigger>
                ))}
              </TabsList>
              {screens.map(({ framework, lang, pkg, file, code }) => (
                <TabsContent key={framework} value={framework}>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-sm">{pkg}</span>
                  </div>
                  <DynamicCodeBlock lang={lang} code={code} codeblock={{ title: file }} />
                </TabsContent>
              ))}
            </Tabs>
            <p className="text-center text-sm text-fd-muted-foreground text-balance">
              Use HTTPS for the entire sync cycle. Enable WebSockets for optional realtime updates.{' '}
              <Docs to="sdk/widgets">Widgets and watchOS</Docs>
            </p>
          </div>
        </section>

        <section className="flex flex-col gap-8">
          <Heading title="Conflict rules per column.">
            When two people edit the same row while offline, each column resolves by its own rule. Declare the rule next to the
            table, and the server applies it.
          </Heading>
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
            <DynamicCodeBlock lang="ts" code={definition.code} codeblock={{ title: definition.file }} />
            <div className="overflow-x-auto rounded-xl border">
              <table className="w-full text-left text-sm">
                <thead className="bg-fd-muted text-fd-muted-foreground">
                  <tr>
                    <th className="px-4 py-2 font-medium">Strategy</th>
                    <th className="px-4 py-2 font-medium">Behavior</th>
                    <th className="px-4 py-2 font-medium">Use case</th>
                  </tr>
                </thead>
                <tbody>
                  {strategies.map(({ rule, holds, use }) => (
                    <tr key={rule} className="border-t">
                      <td
                        className={rule.includes('(') ? 'px-4 py-2 font-mono text-xs whitespace-nowrap' : 'px-4 py-2 font-medium'}
                      >
                        {rule}
                      </td>
                      <td className="px-4 py-2">{holds}</td>
                      <td className="px-4 py-2 text-fd-muted-foreground">{use}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <SyncSteps scene="edit-together" view="sync" />
          <p className="text-center text-sm text-fd-muted-foreground text-balance">
            Step through two edits to one row, or press Try it yourself. This runs the same model the protocol is tested against.{' '}
            <Docs to="concepts/conflicts">Conflicts</Docs>
          </p>
        </section>

        <section className="flex flex-col gap-8">
          <Heading title="Define once. Generate for every client.">
            One TypeScript declaration produces migrations, client models and a server contract. You can also import the tables in
            an existing SQLite file.
          </Heading>
          <div className="mx-auto flex w-full max-w-3xl flex-col items-center gap-3">
            <div className="flex w-full items-center justify-center gap-2 rounded-xl border bg-fd-muted px-4 py-3 font-mono text-sm">
              <Terminal className="size-4" aria-hidden /> mofu generate
            </div>
            <ArrowDown className="size-4 text-fd-muted-foreground" aria-hidden />
            <div className="grid w-full grid-cols-2 gap-3 md:grid-cols-4">
              {generated.map(({ language, library, file }) => (
                <Box key={language} className="p-4">
                  <span className="font-semibold">
                    <Named name={language} />
                  </span>
                  <span className="text-sm text-fd-muted-foreground">{library}</span>
                  <span className="font-mono text-xs text-fd-muted-foreground">{file}</span>
                </Box>
              ))}
            </div>
            <p className="text-center text-sm text-fd-muted-foreground text-balance">
              The command is built and generates all four. <code>mofu breaking</code> checks whether a released app still works
              after a change. <Docs to="reference/cli">CLI reference</Docs>
            </p>
          </div>
        </section>

        <section className="flex flex-col gap-8">
          <Heading title="Why Durable Objects.">
            A sync engine needs one place that orders the writes to each thing. A Durable Object is that place, with a database
            built in.
          </Heading>
          <div className="grid gap-4 sm:grid-cols-2">
            {why.map(({ icon: Icon, title, body }) => (
              <div key={title} className="rounded-xl border bg-fd-card p-6">
                <Icon className="mb-4 size-6 text-[#e8913a]" aria-hidden />
                <h3 className="mb-2 font-semibold">{title}</h3>
                <p className="text-sm leading-relaxed text-fd-muted-foreground">{body}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="flex flex-col gap-8">
          <Heading title="Platforms.">The four SDKs use a shared sync protocol and platform-specific SQLite drivers.</Heading>
          <div className="mx-auto w-full max-w-3xl overflow-x-auto rounded-xl border">
            <table className="w-full text-left text-sm">
              <thead className="bg-fd-muted text-fd-muted-foreground">
                <tr>
                  <th className="px-4 py-2 font-medium">Platform</th>
                  <th className="px-4 py-2 font-medium">SQLite driver</th>
                  <th className="px-4 py-2 font-medium">UI</th>
                  <th className="px-4 py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {support.map(({ where, language, storage, ui }) => (
                  <tr key={where} className="border-t">
                    <td className="px-4 py-2 font-medium">
                      <Named name={language}>
                        {where} · {language}
                      </Named>
                    </td>
                    <td className="px-4 py-2">
                      <Named name={storage} />
                    </td>
                    <td className="px-4 py-2">
                      <span className="flex flex-wrap gap-x-3 gap-y-1">
                        {ui.map((name) => (
                          <Named key={name} name={name} />
                        ))}
                      </span>
                    </td>
                    <td className="px-4 py-2">
                      <Docs to="sdk/clients">SDK guide</Docs>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-col items-center gap-4 text-center">
            <p className="max-w-2xl text-fd-muted-foreground text-balance">
              The protocol is specified, and the server and client are tested against a model of it with random histories.{' '}
              <Docs to="spec">Read the specification</Docs>
            </p>
            <div className="flex flex-wrap justify-center gap-3">
              <Link
                to="/docs/$"
                params={{ _splat: 'sdk' }}
                className="rounded-full bg-fd-primary px-5 py-2.5 text-sm font-medium text-fd-primary-foreground transition-opacity hover:opacity-90"
              >
                Try two devices →
              </Link>
              <Link
                to="/docs/$"
                params={{ _splat: 'build' }}
                className="rounded-full border px-5 py-2.5 text-sm font-medium transition-colors hover:bg-fd-accent"
              >
                Build Mofu Workspace
              </Link>
              <Link
                to="/docs/$"
                params={{ _splat: 'concepts/sync-actors' }}
                className="rounded-full border px-5 py-2.5 text-sm font-medium transition-colors hover:bg-fd-accent"
              >
                Concepts
              </Link>
            </div>
          </div>
        </section>
      </main>
    </HomeLayout>
  )
}
