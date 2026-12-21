import { Button } from '@/components/ui/button'
import { Link, Outlet, createRootRoute, retainSearchParams } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { Notices } from '../Notices.tsx'
import { listen } from '../outcomes.ts'
import { signOut, useExitMessage } from '../sign-out.ts'

// The frame every screen is in.
export const Route = createRootRoute({
  component: App,
  // `?device=b` says which database file a tab opens (db.ts). It stays in
  // the address from one screen to the next.
  validateSearch: (search): { device?: string } => (typeof search.device === 'string' ? { device: search.device } : {}),
  search: { middlewares: [retainSearchParams(['device'])] },
})

function App() {
  const message = useExitMessage()
  return message ? (
    <main className="mx-auto max-w-3xl p-6" role="status">
      {message}
    </main>
  ) : (
    <Account />
  )
}

function Account() {
  useEffect(listen, [])
  const [sure, setSure] = useState(false)
  const [busy, setBusy] = useState(false)
  const exit = async () => {
    setBusy(true)
    const result = await signOut(sure)
    if (result !== 'done') {
      setSure(result === 'confirm')
      setBusy(false)
    }
  }

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 p-6">
      <header className="flex items-center justify-between">
        <Link to="/" className="font-heading text-lg font-semibold">
          Mofu Workspace
        </Link>
        <Button variant="ghost" size="sm" disabled={busy} onClick={exit}>
          {sure ? 'Sign out all the same' : 'Sign out'}
        </Button>
      </header>
      <Outlet />
      <Notices />
    </main>
  )
}
