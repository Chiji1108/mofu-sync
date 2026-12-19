import { createFileRoute, Link } from '@tanstack/react-router';
import { DynamicCodeBlock } from 'fumadocs-ui/components/dynamic-codeblock';
import { Tab, Tabs } from 'fumadocs-ui/components/tabs';
import { HomeLayout } from 'fumadocs-ui/layouts/home';
import {
  ArrowRight,
  ArrowDown,
  CircleCheck,
  Cloud,
  Code,
  Database,
  Gauge,
  Layers,
  Terminal,
  WifiOff,
  type LucideIcon,
} from 'lucide-react';
import { motion, useInView, useReducedMotion } from 'motion/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { SyncSteps } from '@/components/simulators/sync';
import { definition, generated, writes } from '@/lib/example';
import { baseOptions, homeLinks } from '@/lib/layout.shared';
import { gitConfig } from '@/lib/shared';

export const Route = createFileRoute('/')({
  component: Home,
});

const clients = [
  { language: 'TypeScript', where: 'Web', library: 'Drizzle · SQLocal' },
  { language: 'Swift', where: 'iOS / macOS', library: 'SQLiteData' },
  { language: 'Kotlin', where: 'Android', library: 'Room' },
  { language: 'Rust', where: 'Desktop', library: 'SeaORM' },
];

const objects = ['Workspace A', 'Workspace B', 'Personal'];

const features: { icon: LucideIcon; title: string; body: string }[] = [
  {
    icon: Database,
    title: 'Your tables stay yours.',
    body: 'Keep your SQLite tables, your ORM and your queries. Mofu brings no database and no query API, and adds no column to a table on the device.',
  },
  {
    icon: WifiOff,
    title: 'Local-first by design.',
    body: 'Reads and writes go to the SQLite on the device, with or without a connection. Changes are sent when there is one.',
  },
  {
    icon: Code,
    title: 'Define sync once.',
    body: 'What is synced, and how, is written once beside the server’s tables, and generated for TypeScript, Swift, Kotlin and Rust.',
  },
  {
    icon: Layers,
    title: 'Sync only what you need.',
    body: 'A table is partitioned into partitions and held by the page. A device takes the channels it has open, not the whole database.',
  },
  {
    icon: Cloud,
    title: 'Built for Durable Objects.',
    body: 'The server is your own Durable Object and its SQLite. There is no sync service to run beside it.',
  },
  {
    icon: Gauge,
    title: 'Cost-conscious by design.',
    body: 'Designed to write few rows, keep little, and sleep when nothing is said. Nothing has been measured yet.',
  },
];

const checked: { title: string; body: string; to: string }[] = [
  {
    title: 'A specification',
    body: 'The protocol, written before the code: state, messages, versions.',
    to: 'spec',
  },
  {
    title: 'A model that runs',
    body: 'The rules as a small program, run on random histories until everyone agrees.',
    to: 'architecture/confirmed-and-pending',
  },
  {
    title: 'Invariants',
    body: 'What must hold at every step, and which failures are covered.',
    to: 'architecture/invariants',
  },
  {
    title: 'Test vectors',
    body: 'Histories every client must end the same way, written by the model.',
    to: 'spec/test-vectors',
  },
];

function Heading({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 text-center">
      <h2 className="text-3xl font-semibold tracking-tight text-balance md:text-4xl">{title}</h2>
      <p className="max-w-2xl text-fd-muted-foreground text-balance">{children}</p>
    </div>
  );
}

/** Lights a box once: `at` is the turn it belongs to, so that each turn lights it again. */
type Lit = { at: number; delay: number; tone: string };

function Box({ children, className = '', lit }: { children: ReactNode; className?: string; lit?: Lit }) {
  return (
    <div className={`relative flex flex-col items-center gap-1 overflow-hidden rounded-xl border bg-fd-card p-5 text-center ${className}`}>
      {lit && (
        <motion.span
          key={lit.at}
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{ backgroundColor: lit.tone }}
          initial={{ opacity: 0 }}
          animate={{ opacity: [0, 1, 0] }}
          transition={{ delay: lit.delay, duration: 1.1, times: [0, 0.2, 1] }}
        />
      )}
      {children}
    </div>
  );
}

const amber = 'rgba(232, 145, 58, 0.28)';
const green = 'rgba(34, 197, 94, 0.22)';
/** One turn, in seconds: a write, down to the object, and back up to the others. */
const down = 0.25;
const leg = 0.55;
const up = down + leg * 2 + 0.35;
const every = 4200;

/** The line between two rows, and what travels on it this turn. */
function Wire({ turn, first }: { turn: number | null; first: boolean }) {
  return (
    <div className="relative h-8" aria-hidden>
      <div className="absolute inset-y-0 left-1/2 border-l-2 border-dashed border-(--mofu)" />
      {turn !== null && (
        <>
          <motion.span
            key={`${turn}-down`}
            className="absolute left-1/2 -ml-[3px] size-2 rounded-full bg-(--mofu)"
            initial={{ top: '0%', opacity: 0 }}
            animate={{ top: '100%', opacity: [0, 1, 1, 0] }}
            transition={{ delay: down + (first ? 0 : leg), duration: leg, ease: 'linear' }}
          />
          <motion.span
            key={`${turn}-up`}
            className="absolute left-1/2 -ml-[3px] size-2 rounded-full bg-green-500"
            initial={{ top: '100%', opacity: 0 }}
            animate={{ top: '0%', opacity: [0, 1, 1, 0] }}
            transition={{ delay: up + (first ? leg : 0), duration: leg, ease: 'linear' }}
          />
        </>
      )}
    </div>
  );
}

/**
 * The drawing at the top of the page. What moves in it is for show: one
 * app writes, the change goes to a Durable Object, and comes to the other
 * apps. It runs while the drawing is on screen, and not at all for a
 * reader who asked for less motion. The figure further down runs the model.
 */
function Architecture() {
  const ref = useRef<HTMLElement>(null);
  const seen = useInView(ref, { amount: 0.4 });
  const still = useReducedMotion();
  const [turn, setTurn] = useState<number | null>(null);
  useEffect(() => {
    if (!seen || still) return;
    setTurn((t) => (t ?? -1) + 1);
    const timer = setInterval(() => setTurn((t) => (t ?? -1) + 1), every);
    return () => clearInterval(timer);
  }, [seen, still]);
  const writer = turn === null ? -1 : turn % clients.length;
  const object = turn === null ? -1 : turn % 2;

  return (
    <figure ref={ref} className="mx-auto flex w-full max-w-3xl flex-col items-center [--mofu:#e8913a]">
      <div className="flex w-full flex-col items-center gap-4 rounded-xl border p-5">
        <div className="text-center">
          <p className="text-sm text-fd-muted-foreground">On the device</p>
          <p className="text-2xl font-semibold">Your apps</p>
        </div>
        <div className="grid w-full grid-cols-2 gap-3 md:grid-cols-4">
        {clients.map(({ language, where, library }, i) => (
          <Box
            key={language}
            lit={turn === null ? undefined : i === writer ? { at: turn, delay: 0, tone: amber } : { at: turn, delay: up + leg * 2, tone: green }}
          >
            <Database className="mb-1 size-6 text-(--mofu)" aria-hidden />
            <span className="font-semibold">{language}</span>
            <span className="text-sm text-fd-muted-foreground">{where}</span>
            <span className="text-xs text-fd-muted-foreground">{library}</span>
          </Box>
        ))}
        </div>
        <p className="text-sm text-fd-muted-foreground">Each app keeps its own SQLite database.</p>
      </div>
      <Wire turn={turn} first />
      <span className="rounded-full border border-(--mofu)/40 bg-(--mofu)/10 px-5 py-1.5 text-sm font-semibold text-(--mofu)">
        Mofu Sync
      </span>
      <Wire turn={turn} first={false} />
      <div className="flex w-full flex-col items-center gap-4 rounded-xl border border-(--mofu) p-5">
        <div className="text-center">
          <p className="text-sm text-(--mofu)">Cloudflare</p>
          <p className="text-2xl font-semibold">Durable Objects</p>
        </div>
        <div className="grid w-full grid-cols-3 gap-3">
          {objects.map((name, i) => (
            <Box
              key={name}
              className="p-4"
              lit={turn !== null && i === object ? { at: turn, delay: down + leg * 2, tone: amber } : undefined}
            >
              <Database className="mb-1 size-5 text-(--mofu)" aria-hidden />
              <span className="text-sm font-medium">{name}</span>
              <span className="text-xs text-fd-muted-foreground">SQLite</span>
            </Box>
          ))}
        </div>
        <p className="text-sm text-fd-muted-foreground">Each Durable Object has its own SQLite database.</p>
      </div>
      <figcaption className="sr-only">
        Apps in TypeScript, Swift, Kotlin and Rust each keep their own SQLite database. Mofu Sync
        connects them to Durable Objects, each of which has a SQLite database of its own.
      </figcaption>
    </figure>
  );
}

function Home() {
  return (
    <HomeLayout {...baseOptions()} links={homeLinks}>
      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-24 px-6 py-16 md:py-24">
        <section className="flex flex-col items-center gap-10">
          <div className="flex flex-col items-center gap-6 text-center">
            <p className="text-sm text-fd-muted-foreground">Open source · Not released yet · The server and the browser’s client are built</p>
            <h1 className="text-5xl font-semibold tracking-tight text-balance md:text-7xl">
              A sync layer for SQLite in Durable Objects.
            </h1>
            <p className="max-w-2xl text-lg text-fd-muted-foreground text-balance">
              Local-first sync between the SQLite in your Durable Objects and the SQLite on the
              device. Keep Drizzle, SQLiteData, Room or SeaORM.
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
          </div>
          <Architecture />
        </section>

        <section className="flex flex-col gap-8">
          <Heading title="Write to SQLite, not to a sync engine.">
            No query API of Mofu’s, and none for writes. Keep writing with Drizzle, SQLiteData,
            Room or SeaORM the way you already do. This is the example app’s own code.
          </Heading>
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
            <Tabs items={writes.map((w) => w.language)}>
              {writes.map(({ language, lang, orm, file, code }) => (
                <Tab key={language} value={language}>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold">{orm}</span>
                    <span className="rounded-full bg-green-500/10 px-2.5 py-0.5 text-xs font-medium text-green-600 dark:text-green-400">
                      The ORM’s own API
                    </span>
                  </div>
                  <DynamicCodeBlock lang={lang} code={code} codeblock={{ title: file }} />
                  <p className="mt-2 flex items-center gap-2 text-sm font-medium">
                    <CircleCheck className="size-4 text-green-500" aria-hidden /> No Mofu API calls.
                  </p>
                </Tab>
              ))}
            </Tabs>
            <p className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-sm">
              <span className="rounded-md border px-2.5 py-1">Your write</span>
              <ArrowRight className="size-4 text-fd-muted-foreground" aria-hidden />
              <span className="rounded-md border px-2.5 py-1">SQLite on the device</span>
              <ArrowRight className="size-4 text-[#e8913a]" aria-hidden />
              <span className="rounded-md border border-[#e8913a]/40 bg-[#e8913a]/10 px-2.5 py-1 font-medium text-[#e8913a]">
                Mofu Sync
              </span>
              <ArrowRight className="size-4 text-[#e8913a]" aria-hidden />
              <span className="rounded-md border border-[#e8913a] px-2.5 py-1">SQLite in a Durable Object</span>
            </p>
            <p className="text-center text-sm text-fd-muted-foreground text-balance">
              Mofu is called to set up and to connect to a workspace. Reading and writing rows is your
              ORM’s. The TypeScript client is built; Swift, Kotlin and Rust are designed, and their code compiles against each ORM as it is today.
            </p>
          </div>
        </section>

        <section className="flex flex-col gap-8">
          <Heading title="See sync in action.">
            Two devices and the server. Step through an edit made offline, then press Try it
            yourself; switch to Sync to watch what is sent, or to Internals for what each side
            holds. What runs here is the model the protocol is checked with, not the product.
          </Heading>
          <SyncSteps scene="offline-edit" view="sync" />
        </section>

        <section className="flex flex-col gap-8">
          <Heading title="Define once. Generate for every platform.">
            What is synced, and how, is written once beside the server’s tables. One command
            writes it out for each client, and nothing else is generated: your tables stay in the
            library you chose.
          </Heading>
          <div className="mx-auto flex w-full max-w-3xl flex-col items-center gap-3">
            <div className="w-full">
              <DynamicCodeBlock lang="ts" code={definition.code} codeblock={{ title: definition.file }} />
            </div>
            <ArrowDown className="size-4 text-fd-muted-foreground" aria-hidden />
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
            <p className="text-center text-sm text-fd-muted-foreground">
              This command is built, and the example’s four files are what it writes. The clients
              that read them are not.{' '}
              <Link
                to="/docs/$"
                params={{ _splat: 'architecture/definition' }}
                className="underline underline-offset-4"
              >
                The sync definition
              </Link>
            </p>
          </div>
        </section>

        <section className="grid gap-4 sm:grid-cols-2">
          {features.map(({ icon: Icon, title, body }) => (
            <div key={title} className="rounded-xl border bg-fd-card p-6">
              <Icon className="mb-4 size-6" aria-hidden />
              <h2 className="mb-2 font-semibold">{title}</h2>
              <p className="text-sm leading-relaxed text-fd-muted-foreground">{body}</p>
            </div>
          ))}
        </section>

        <section className="flex flex-col gap-8">
          <Heading title="Designed to be checked.">
            The design and the protocol are written down, so that they can be read and argued
            with, and the code is checked against a model of them.
          </Heading>
          <div className="grid gap-4 sm:grid-cols-2 md:grid-cols-4">
            {checked.map(({ title, body, to }) => (
              <Link
                key={title}
                to="/docs/$"
                params={{ _splat: to }}
                className="rounded-xl border bg-fd-card p-5 transition-colors hover:bg-fd-accent"
              >
                <h3 className="mb-2 font-semibold">{title}</h3>
                <p className="text-sm leading-relaxed text-fd-muted-foreground">{body}</p>
              </Link>
            ))}
          </div>
          <div className="flex flex-col items-center gap-4 text-center">
            <p className="max-w-2xl text-fd-muted-foreground text-balance">
              The course builds one app, Mofu Workspace, a chapter at a time: tasks, channels,
              notes edited together. Its code compiles against the proposed API and does not run
              yet.
            </p>
            <div className="flex flex-wrap justify-center gap-3">
              <Link
                to="/docs/$"
                params={{ _splat: 'build' }}
                className="rounded-full bg-fd-primary px-5 py-2.5 text-sm font-medium text-fd-primary-foreground transition-opacity hover:opacity-90"
              >
                Build Mofu Workspace →
              </Link>
              <Link
                to="/docs/$"
                params={{ _splat: 'project/roadmap' }}
                className="rounded-full border px-5 py-2.5 text-sm font-medium transition-colors hover:bg-fd-accent"
              >
                The roadmap
              </Link>
            </div>
          </div>
        </section>
      </main>
    </HomeLayout>
  );
}
