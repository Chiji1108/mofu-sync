import { createRootRoute, HeadContent, Outlet, Scripts } from '@tanstack/react-router';
import * as React from 'react';
import appCss from '@/styles/app.css?url';
import { Banner } from 'fumadocs-ui/components/banner';
import { RootProvider } from 'fumadocs-ui/provider/tanstack';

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
      { title: 'Mofu Sync' },
      {
        name: 'description',
        content:
          'Mofu Sync is a local-first sync layer for Cloudflare Durable Objects. On the device it sits inside SeaORM, SQLiteData or Room, so your models and your queries stay as they are.',
      },
    ],
    links: [
      { rel: 'stylesheet', href: appCss },
      { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
    ],
  }),
  component: RootComponent,
});

function RootComponent() {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body className="flex flex-col min-h-screen">
        <RootProvider>
          {/* Said on every page: the site describes a design. Closing it is remembered. */}
          <Banner id="design-stage">
            Mofu Sync is being designed. Nothing here is implemented yet.
          </Banner>
          <Outlet />
        </RootProvider>
        <Scripts />
      </body>
    </html>
  );
}
