import { RouterProvider, createRouter } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { say } from './notices.ts'
import { routeTree } from './routeTree.gen.ts'
import './styles.css'

// The routes are the files of src/routes. The plugin writes routeTree.gen.ts from them.
const router = createRouter({ routeTree })

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}

// A browser may clear a site's storage, and what was not sent yet with it.
void navigator.storage.persist().then((kept) => kept || say('Changes made offline may be lost if the browser clears this site'))

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
)
