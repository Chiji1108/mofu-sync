import { createRootRoute, HeadContent, Outlet, Scripts } from '@tanstack/react-router'
import * as React from 'react'
import appCss from '@/styles/app.css?url'
import { Banner } from 'fumadocs-ui/components/banner'
import { RootProvider } from 'fumadocs-ui/provider/tanstack'
import { appName, homeImagePath, imageMeta } from '@/lib/shared'

const description =
  'Generate typed SQLite SDKs for TypeScript, Swift, Kotlin and Rust. Query offline and sync over HTTPS through Cloudflare Durable Objects.'

export const Route = createRootRoute({
  head: () => ({
    meta: [
      {
        charSet: 'utf-8',
      },
      {
        name: 'viewport',
        content: 'width=device-width, initial-scale=1',
      },
      { title: appName },
      { name: 'description', content: description },
      // How a link to the site is shown elsewhere. A page of the docs says
      // its own title, description and picture over these.
      { property: 'og:site_name', content: appName },
      { property: 'og:type', content: 'website' },
      { property: 'og:title', content: appName },
      { property: 'og:description', content: description },
      ...imageMeta(homeImagePath, 'Mofu Sync: a sync layer for SQLite in Durable Objects.'),
    ],
    links: [
      { rel: 'stylesheet', href: appCss },
      { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
    ],
  }),
  component: RootComponent,
})

function RootComponent() {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body className="flex flex-col min-h-screen">
        <RootProvider>
          {/* Said on every page: the site describes a design. Closing it is remembered. */}
          <Banner id="design-stage">Mofu Sync is pre-release. Try the SDKs from the repository. APIs may change.</Banner>
          <Outlet />
        </RootProvider>
        <Scripts />
      </body>
    </html>
  )
}
