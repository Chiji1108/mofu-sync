import { createFileRoute, Link } from '@tanstack/react-router';
import { DynamicCodeBlock } from 'fumadocs-ui/components/dynamic-codeblock';
import { Tab, Tabs } from 'fumadocs-ui/components/tabs';
import { HomeLayout } from 'fumadocs-ui/layouts/home';
import { ArrowDown, CircleCheck, Cloud, Database, Moon, ServerOff, Terminal, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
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

const support: { where: string; orm: string; ui: string; built: boolean }[] = [
  { where: 'Web · TypeScript', orm: 'Drizzle on SQLocal', ui: 'React, Vue, Svelte, Solid', built: true },
  { where: 'iOS, macOS · Swift', orm: 'SQLiteData', ui: 'SwiftUI', built: false },
  { where: 'Android · Kotlin', orm: 'Room', ui: 'Jetpack Compose', built: false },
  { where: 'Desktop · Rust', orm: 'SeaORM', ui: 'any', built: false },
];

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

/** What a tab is called: a client that is not built says so where it is chosen. */
const tab = ({ language, planned }: { language: string; planned: boolean }) => (planned ? `${language} · Planned` : language);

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

        <section className="flex flex-col gap-8">
          <Heading title="Write with the ORM you have.">
            No query API of Mofu’s, and none for writes. A write to a synced table is sent, and
            what others wrote arrives in the same table. This is the example app’s own code.
          </Heading>
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
            <Tabs items={writes.map(tab)}>
              {writes.map(({ language, planned, lang, orm, file, code }) => (
                <Tab key={language} value={tab({ language, planned })}>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold">{orm}</span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${planned ? 'bg-fd-muted text-fd-muted-foreground' : 'bg-green-500/10 text-green-600 dark:text-green-400'}`}
                    >
                      {planned ? 'Planned: the client is not built' : 'Built'}
                    </span>
                  </div>
                  <DynamicCodeBlock lang={lang} code={code} codeblock={{ title: file }} />
                  <p className="mt-2 flex items-center gap-2 text-sm font-medium">
                    <CircleCheck className="size-4 text-green-500" aria-hidden /> No Mofu API calls.
                  </p>
                </Tab>
              ))}
            </Tabs>
            <p className="text-center text-sm text-fd-muted-foreground text-balance">
              The TypeScript client is built. Swift, Kotlin and Rust are designed, and their code
              here compiles against each ORM as it is today.
            </p>
          </div>
        </section>

        <section className="flex flex-col gap-8">
          <Heading title="Show it with the framework you have.">
            Three functions, the same in each: hold a sync actor while a screen shows it, hold a
            part of a table, and read a value that changes. Each package is a few lines over the
            client.
          </Heading>
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
            <Tabs items={screens.map((s) => s.framework)}>
              {screens.map(({ framework, lang, pkg, file, code }) => (
                <Tab key={framework} value={framework}>
                  <p className="mb-2 font-mono text-sm">{pkg}</p>
                  <DynamicCodeBlock lang={lang} code={code} codeblock={{ title: file }} />
                </Tab>
              ))}
            </Tabs>
            <p className="text-center text-sm text-fd-muted-foreground text-balance">
              Reading rows is your library’s too: a query that runs again when its table changes.
              SwiftUI and Jetpack Compose are to need no package: <Docs to="guides/swiftui">SwiftUI</Docs>,{' '}
              <Docs to="guides/compose">Compose</Docs>.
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
                  <span className="font-semibold">{language}</span>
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
                {support.map(({ where, orm, ui, built }) => (
                  <tr key={where} className="border-t">
                    <td className="px-4 py-2 font-medium">{where}</td>
                    <td className="px-4 py-2">{orm}</td>
                    <td className="px-4 py-2">{ui}</td>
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
