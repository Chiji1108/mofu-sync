import { createFileRoute, Link } from '@tanstack/react-router'
import { HomeLayout } from 'fumadocs-ui/layouts/home'
import { Tab, Tabs } from 'fumadocs-ui/components/tabs'
import defaultMDXComponents from 'fumadocs-ui/mdx'
import { ArrowRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { siGithub } from 'simple-icons'
import Tutorial from '../../content/home.mdx'
import { baseOptions, homeLinks } from '@/lib/layout.shared'
import { gitConfig } from '@/lib/shared'

export const Route = createFileRoute('/')({
  component: Home,
})

const repo = `https://github.com/${gitConfig.user}/${gitConfig.repo}`

function Stage({ n, title, children }: { n: string; title: string; children: ReactNode }) {
  return (
    <section className="min-w-0" aria-labelledby={`step-${n}`}>
      <h2
        id={`step-${n}`}
        className="mb-3 flex items-baseline gap-3 text-2xl font-semibold tracking-tight text-balance sm:text-3xl"
      >
        <span className="font-mono text-base font-medium text-orange-700 dark:text-orange-400">{n}.</span>
        {title}
      </h2>
      <div className="prose min-w-0 max-w-none prose-p:leading-relaxed prose-p:text-fd-muted-foreground [&_pre]:w-full [&_pre]:wrap-anywhere [&_pre]:whitespace-pre-wrap max-sm:[&_pre]:text-xs [&_[role=tabpanel]>figure:first-child]:-mx-4 [&_[role=tabpanel]>figure:first-child]:-mt-4 [&_[role=tabpanel]>figure:first-child]:border-0">
        {children}
      </div>
    </section>
  )
}

function Home() {
  return (
    <HomeLayout {...baseOptions()} links={homeLinks}>
      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-14 px-5 pt-12 pb-16 sm:gap-16 sm:px-7 sm:pt-16">
        <header className="flex flex-col items-center gap-5 text-center">
          <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-5xl lg:text-6xl">
            Local-first sync for <span className="text-orange-700 dark:text-orange-400">SQLite.</span>
          </h1>
          <p className="max-w-xl text-lg leading-relaxed text-balance text-fd-muted-foreground">
            One schema, a typed ORM for TypeScript, Swift, Kotlin and Rust. Start with local SQLite. Add sync with Durable
            Objects in your Cloudflare account.
          </p>
          <div className="flex flex-wrap justify-center gap-3 text-sm font-medium">
            <Link
              to="/docs/$"
              params={{ _splat: 'guides/set-up' }}
              className="inline-flex items-center gap-2 rounded-lg bg-fd-primary px-5 py-2.5 text-fd-primary-foreground hover:opacity-85"
            >
              Get Started <ArrowRight className="size-4" aria-hidden />
            </Link>
            <a href={repo} className="inline-flex items-center gap-2 rounded-lg border px-5 py-2.5 hover:bg-fd-accent">
              <svg viewBox="0 0 24 24" className="size-4" fill="currentColor" aria-hidden>
                <path d={siGithub.path} />
              </svg>
              GitHub
            </a>
          </div>
        </header>
        <Tutorial components={{ ...defaultMDXComponents, Stage, Tab, Tabs }} />
        <footer className="flex flex-wrap items-center justify-center gap-x-6 gap-y-3 border-t pt-6 text-sm font-medium">
          <Link to="/docs/$" params={{ _splat: 'sdk' }} className="hover:underline">
            Run on two devices →
          </Link>
          <a href={repo + '/tree/' + gitConfig.branch + '/examples/notes'} className="hover:underline">
            Notes source
          </a>
          <Link to="/docs/$" params={{ _splat: 'spec' }} className="hover:underline">
            Protocol specification
          </Link>
        </footer>
      </main>
    </HomeLayout>
  )
}
