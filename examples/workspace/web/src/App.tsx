import { useEffect } from 'react'
import { SyncStatus } from './SyncStatus.tsx'
import { Tasks } from './Tasks.tsx'
import { warn } from './keep.ts'
import { listen } from './told.ts'

export function App() {
  useEffect(() => {
    void warn()
    return listen()
  }, [])

  return (
    <main>
      <SyncStatus />
      <Tasks />
    </main>
  )
}
