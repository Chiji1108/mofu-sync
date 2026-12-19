import { createFileRoute, Link } from '@tanstack/react-router';
import { DynamicCodeBlock } from 'fumadocs-ui/components/dynamic-codeblock';
import { Tabs, TabsContent, TabsList, TabsTrigger } from 'fumadocs-ui/components/tabs';
import { HomeLayout } from 'fumadocs-ui/layouts/home';
import { ArrowDown, CircleCheck, Cloud, Database, Moon, ServerOff, Terminal, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import {
  siDrizzle,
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
} from 'simple-icons';
import { SyncSteps } from '@/components/simulators/sync';
import { definition, generated, screens, writes } from '@/lib/example';
import { baseOptions, homeLinks } from '@/lib/layout.shared';
import { gitConfig } from '@/lib/shared';

export const Route = createFileRoute('/')({
  component: Home,
});

const strategies: { rule: string; holds: string; use: string }[] = [
  { rule: 'none said', holds: 'the value that arrives', use: 'most columns' },
  { rule: 'resolve.rejectConflict()', holds: 'the value held; the writer is told', use: 'who a task is assigned to' },
  { rule: 'resolve.latestEdit()', holds: 'whichever was edited later', use: 'a field one person edits on two devices' },
  { rule: 'resolve.max()', holds: 'the greater', use: 'how far someone has read' },
  { rule: 'resolve.any()', holds: 'true if either is', use: 'done, once done' },
  { rule: 'counter()', holds: 'every addition, added', use: 'votes, a number in stock' },
  { rule: 'set(), map()', holds: 'each element or key on its own', use: 'tags, settings by name' },
  { rule: 'yjs()', holds: 'both people’s text, merged', use: 'notes written together' },
];

const why: { icon: LucideIcon; title: string; body: string }[] = [
  {
    icon: Cloud,
    title: 'In your own account.',
    body: 'The server is a Durable Object class in your Worker. The rows are in your Cloudflare account, beside the rest of your app.',
  },
  {
    icon: Database,
    title: 'One SQLite for each workspace.',
    body: 'A workspace, a document or a person is a sync actor: one Durable Object with a SQLite of its own, which your server code reads and writes as it does any other.',
  },
  {
    icon: Moon,
    title: 'Asleep when nothing is said.',
    body: 'An actor sleeps with its sockets open, and wakes to a message or to an alarm it set for its own upkeep. It is not kept running between them.',
  },
  {
    icon: ServerOff,
    title: 'No sync service to run.',
    body: 'No database to host and none to replicate from. Deploying your Worker deploys sync.',
  },
];

const support: { where: string; language: string; orm: string; ui: string[]; built: boolean }[] = [
  { where: 'Web', language: 'TypeScript', orm: 'Drizzle on SQLocal', ui: ['React', 'Vue', 'Svelte', 'Solid'], built: true },
  { where: 'iOS, macOS', language: 'Swift', orm: 'SQLiteData', ui: ['SwiftUI'], built: false },
  { where: 'Android', language: 'Kotlin', orm: 'Room', ui: ['Jetpack Compose'], built: false },
  { where: 'Desktop', language: 'Rust', orm: 'SeaORM', ui: ['any'], built: false },
];

// The marks of what has one in Simple Icons. SQLocal, SQLiteData, Room and SeaORM have none there, and are named in words.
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
  'Drizzle ORM': siDrizzle,
  'Drizzle on SQLocal': siDrizzle,
};

/** How light a colour is, from 0 to 1. */
function lightness(hex: string) {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** A name with its mark before it, where it has one. A mark too dark or too light to be seen on both themes takes the text's colour. */
function Named({ name, children }: { name: string; children?: ReactNode }) {
  const mark = marks[name];
  const seen = mark && lightness(mark.hex) > 0.15 && lightness(mark.hex) < 0.78;
  return (
    <span className="inline-flex items-center gap-1.5">
      {mark && (
        <svg viewBox="0 0 24 24" className="size-4 shrink-0" fill={seen ? `#${mark.hex}` : 'currentColor'} aria-hidden>
          <path d={mark.path} />
        </svg>
      )}
      {children ?? name}
    </span>
  );
}

function Heading({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 text-center">
      <h2 className="text-3xl font-semibold tracking-tight text-balance md:text-4xl">{title}</h2>
      <p className="max-w-2xl text-fd-muted-foreground text-balance">{children}</p>
    </div>
  );
}

function Box({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`flex flex-col items-center gap-1 rounded-xl border bg-fd-card p-5 text-center ${className}`}>{children}</div>;
}

function Docs({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to="/docs/$" params={{ _splat: to }} className="underline underline-offset-4">
      {children}
    </Link>
  );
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
  );
}

function Home() {
  return (
    <HomeLayout {...baseOptions()} links={homeLinks}>
      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-24 px-6 py-16 md:py-24">
        <section className="flex flex-col items-center gap-6 text-center">
          <p className="text-sm text-fd-muted-foreground">Open source · Not released yet · The web client is built; Swift, Kotlin and Rust are next</p>
          <h1 className="text-5xl font-semibold tracking-tight text-balance md:text-7xl">
            Local-first sync for SQLite.
            <br />
            <span className="text-[#e8913a]">Powered by Durable Objects.</span>
          </h1>
          <p className="max-w-2xl text-lg text-fd-muted-foreground text-balance">
            Your app reads and writes the SQLite on the device, with the ORM it already uses.
            Mofu keeps it in sync with the SQLite in your own Durable Objects.
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            <Link
              to="/docs/$"
              params={{ _splat: 'quickstart' }}
              className="rounded-full bg-fd-primary px-5 py-2.5 text-sm font-medium text-fd-primary-foreground transition-opacity hover:opacity-90"
            >
              Run the quickstart →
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
          <Heading title="Your ORM for data. Mofu for sync.">
            Rows are read and written with the library your app already has. Mofu is called for
            what only a sync engine knows: what is connected, what is still to send, and what a
            device keeps.
          </Heading>

          <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
            <Step n={1} title="Read and write with your ORM.">
              Mofu brings no ORM and no query language of its own. Keep reading and writing SQLite
              the way you already do: a write to a synced table is sent, and what others wrote
              arrives in the same table.
            </Step>
            <Tabs defaultValue="TypeScript">
              <TabsList>
                {writes.map(({ language, planned }) => (
                  <TabsTrigger key={language} value={language}>
                    <Named name={language}>{planned ? `${language} · Planned` : language}</Named>
                  </TabsTrigger>
                ))}
              </TabsList>
              {writes.map(({ language, planned, lang, orm, file, code, read }) => (
                <TabsContent key={language} value={language}>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold">
                      <Named name={orm} />
                    </span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${planned ? 'bg-fd-muted text-fd-muted-foreground' : 'bg-green-500/10 text-green-600 dark:text-green-400'}`}
                    >
                      {planned ? 'Planned: the client is not built' : 'Built'}
                    </span>
                  </div>
                  <p className="mb-1 text-sm font-medium text-fd-muted-foreground">Read</p>
                  <DynamicCodeBlock lang={read.lang} code={read.code} codeblock={{ title: read.file }} />
                  <p className="mt-3 mb-1 text-sm font-medium text-fd-muted-foreground">Write</p>
                  <DynamicCodeBlock lang={lang} code={code} codeblock={{ title: file }} />
                  <p className="mt-2 flex items-center gap-2 text-sm font-medium">
                    <CircleCheck className="size-4 text-green-500" aria-hidden /> No new ORM. No query language to learn.
                  </p>
                </TabsContent>
              ))}
            </Tabs>
            <p className="text-center text-sm text-fd-muted-foreground text-balance">
              This is the example app’s own code. A read runs again when its table changes, whoever
              changed it, by the library’s own means. The native reads order their rows by a column
              helper of Mofu’s: the order they reached the server. Swift, Kotlin and Rust are
              designed, and their code here compiles against each ORM as it is today.
            </p>
          </div>

          <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
            <Step n={2} title="Use Mofu for sync.">
              The same three things in each framework: hold a sync actor while a screen shows it,
              hold a part of a table, and read a value that changes, such as the connection or what
              is still to send.
            </Step>
            <Tabs defaultValue="React">
              <TabsList>
                {screens.map(({ framework, planned }) => (
                  <TabsTrigger key={framework} value={framework}>
                    <Named name={framework}>{planned ? `${framework} · Planned` : framework}</Named>
                  </TabsTrigger>
                ))}
              </TabsList>
              {screens.map(({ framework, planned, lang, pkg, file, code }) => (
                <TabsContent key={framework} value={framework}>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className={planned ? 'text-sm' : 'font-mono text-sm'}>{pkg}</span>
                    {planned && (
                      <span className="rounded-full bg-fd-muted px-2.5 py-0.5 text-xs font-medium text-fd-muted-foreground">
                        Planned: the client is not built
                      </span>
                    )}
                  </div>
                  <DynamicCodeBlock lang={lang} code={code} codeblock={{ title: file }} />
                </TabsContent>
              ))}
            </Tabs>
            <p className="text-center text-sm text-fd-muted-foreground text-balance">
              Each web package is a few lines over the client. In SwiftUI and Jetpack Compose the
              screen’s own means do the same, and the code is the example apps’:{' '}
              <Docs to="guides/swiftui">SwiftUI</Docs>, <Docs to="guides/compose">Compose</Docs>.
            </p>
          </div>
        </section>

        <section className="flex flex-col gap-8">
          <Heading title="Settle conflicts a column at a time.">
            Two people change one row while apart. What becomes of it is said beside the table,
            in a line for each column that needs one, and the server applies it.
          </Heading>
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
            <DynamicCodeBlock lang="ts" code={definition.code} codeblock={{ title: definition.file }} />
            <div className="overflow-x-auto rounded-xl border">
              <table className="w-full text-left text-sm">
                <thead className="bg-fd-muted text-fd-muted-foreground">
                  <tr>
                    <th className="px-4 py-2 font-medium">Said of a column</th>
                    <th className="px-4 py-2 font-medium">What holds</th>
                    <th className="px-4 py-2 font-medium">For</th>
                  </tr>
                </thead>
                <tbody>
                  {strategies.map(({ rule, holds, use }) => (
                    <tr key={rule} className="border-t">
                      <td className="px-4 py-2 font-mono text-xs whitespace-nowrap">{rule}</td>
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
            Step through two edits of one row, or press Try it yourself. What runs here is the
            model the protocol is checked with. <Docs to="concepts/conflicts">Conflicts</Docs>
          </p>
        </section>

        <section className="flex flex-col gap-8">
          <Heading title="Define once. Generate for every client.">
            What is synced, and how, is written once beside the server’s tables. One command
            writes it out for each client, and nothing else is generated: your tables stay in the
            library you chose.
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
              The command is built, and writes all four. <code>mofu breaking</code> says whether an
              app already released could go on with a change. <Docs to="reference/cli">The command</Docs>
            </p>
          </div>
        </section>

        <section className="flex flex-col gap-8">
          <Heading title="Why Durable Objects.">
            A sync engine needs one place where the writes to a thing are put in order. A Durable
            Object is that place, with a database in it.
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
          <Heading title="Where it runs.">
            The server and the web client are built and tested. The native clients are designed,
            and come next.
          </Heading>
          <div className="mx-auto w-full max-w-3xl overflow-x-auto rounded-xl border">
            <table className="w-full text-left text-sm">
              <thead className="bg-fd-muted text-fd-muted-foreground">
                <tr>
                  <th className="px-4 py-2 font-medium">Where</th>
                  <th className="px-4 py-2 font-medium">SQLite through</th>
                  <th className="px-4 py-2 font-medium">Screens in</th>
                  <th className="px-4 py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {support.map(({ where, language, orm, ui, built }) => (
                  <tr key={where} className="border-t">
                    <td className="px-4 py-2 font-medium">
                      <Named name={language}>
                        {where} · {language}
                      </Named>
                    </td>
                    <td className="px-4 py-2">
                      <Named name={orm} />
                    </td>
                    <td className="px-4 py-2">
                      <span className="flex flex-wrap gap-x-3 gap-y-1">
                        {ui.map((name) => (
                          <Named key={name} name={name} />
                        ))}
                      </span>
                    </td>
                    <td className="px-4 py-2">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${built ? 'bg-green-500/10 text-green-600 dark:text-green-400' : 'bg-fd-muted text-fd-muted-foreground'}`}
                      >
                        {built ? 'Built' : 'Planned'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-col items-center gap-4 text-center">
            <p className="max-w-2xl text-fd-muted-foreground text-balance">
              The protocol is written down, and the server and the client are checked against a model
              of it on random histories. <Docs to="spec">The specification</Docs>
            </p>
            <div className="flex flex-wrap justify-center gap-3">
              <Link
                to="/docs/$"
                params={{ _splat: 'quickstart' }}
                className="rounded-full bg-fd-primary px-5 py-2.5 text-sm font-medium text-fd-primary-foreground transition-opacity hover:opacity-90"
              >
                Run the quickstart →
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
  );
}
