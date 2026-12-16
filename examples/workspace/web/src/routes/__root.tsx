import { Button } from '@/components/ui/button'
import { Link, Outlet, createRootRoute, retainSearchParams } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { Notices } from '../Notices.tsx'
import { warn } from '../keep.ts'
import { listen } from '../outcomes.ts'
import { signOut } from '../sign-out.ts'
import { sendWhatWaits } from '../unsent.ts'

// The frame every screen is in.
export const Route = createRootRoute({
  component: App,
  // `?device=b` says which database file a tab opens (db.ts). It stays in
  // the address from one screen to the next.
  validateSearch: (search): { device?: string } => (typeof search.device === 'string' ? { device: search.device } : {}),
  search: { middlewares: [retainSearchParams(['device'])] },
})

function App() {
  useEffect(() => {
    void warn()
    return listen()
  }, [])
  useEffect(sendWhatWaits, [])
  const [sure, setSure] = useState(false)

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 p-6">
      <header className="flex items-center justify-between">
        <Link to="/" className="font-heading text-lg font-semibold">
          Mofu Workspace
        </Link>
        <Button variant="ghost" size="sm" onClick={async () => setSure(!(await signOut(sure)))}>
          {sure ? 'Sign out all the same' : 'Sign out'}
        </Button>
      </header>
      <Outlet />
      <Notices />
    </main>
  )
}
