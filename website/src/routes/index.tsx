import { createFileRoute, Link } from '@tanstack/react-router';
import { HomeLayout } from 'fumadocs-ui/layouts/home';
import type { ReactNode } from 'react';
import { SyncDiagram } from '@/components/sync-diagram';
import { baseOptions, homeLinks } from '@/lib/layout.shared';
import { gitConfig } from '@/lib/shared';

export const Route = createFileRoute('/')({
  component: Home,
});

const points: { title: string; body: ReactNode }[] = [
  {
    title: 'No new data layer',
    body: 'Mofu is not a database and not an ORM. It sits inside SeaORM, SQLiteData or Room, and your models and your queries stay as they are.',
  },
  {
    title: 'Your tables stay yours',
    body: 'No column is added to them. What Mofu keeps lives in a few tables of its own. A synced table follows a few rules, such as a key made on the device.',
  },
  {
    title: 'Local-first',
    body: 'Reads and writes go to the SQLite on the device, with or without a connection. Changes are sent when there is one.',
  },
  {
    title: 'Cost-efficient by design',
    body: 'Designed to write few rows, keep little, and sleep when nothing is said. The numbers will be published once they are measured.',
  },
];

function Home() {
  return (
    <HomeLayout {...baseOptions()} links={homeLinks}>
      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-16 px-6 py-16 md:py-24">
        <section className="flex flex-col items-center gap-6 text-center">
          <p className="text-sm text-fd-muted-foreground">Open source · In development</p>
          <h1 className="text-5xl font-semibold tracking-tight text-balance md:text-7xl">
            Keep your data library. Add sync.
          </h1>
          <p className="max-w-2xl text-lg text-fd-muted-foreground text-balance">
            Sync for apps built on SeaORM, SQLiteData or Room, with sync actors on Cloudflare
            Durable Objects. Mofu brings no database and no query API of its own: it sits inside
            the library you chose.
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            <Link
              to="/docs/$"
              params={{ _splat: '' }}
              className="rounded-full bg-fd-primary px-5 py-2.5 text-sm font-medium text-fd-primary-foreground transition-opacity hover:opacity-90"
            >
              Explore the design →
            </Link>
            <a
              href={`https://github.com/${gitConfig.user}/${gitConfig.repo}`}
              className="rounded-full border px-5 py-2.5 text-sm font-medium transition-colors hover:bg-fd-accent"
            >
              GitHub
            </a>
          </div>
        </section>

        <SyncDiagram />

        <section className="grid gap-4 sm:grid-cols-2">
          {points.map(({ title, body }) => (
            <div key={title} className="rounded-xl border bg-fd-card p-6">
              <h2 className="mb-2 font-semibold">{title}</h2>
              <p className="text-sm leading-relaxed text-fd-muted-foreground">{body}</p>
            </div>
          ))}
        </section>

        <p className="mx-auto max-w-2xl text-center text-sm text-fd-muted-foreground">
          Nothing is implemented yet. What is here is{' '}
          <Link to="/docs/$" params={{ _splat: '' }} className="underline underline-offset-4">
            the design
          </Link>{' '}
          and a draft of{' '}
          <Link to="/docs/$" params={{ _splat: 'spec' }} className="underline underline-offset-4">
            the protocol
          </Link>
          , written down before the first line of code so that they can be read and argued with.{' '}
          <Link
            to="/docs/$"
            params={{ _splat: 'project/roadmap' }}
            className="underline underline-offset-4"
          >
            The roadmap
          </Link>{' '}
          says what comes first.
        </p>
      </main>
    </HomeLayout>
  );
}
