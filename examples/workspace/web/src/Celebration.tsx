import { useEffect, useState } from 'react'
import { momentsOf } from './presence.ts'
import { useWorkspace } from './workspace.ts'

// A finished task, cheered on every screen that is looking. Someone who
// was offline sees the task done, and no cheer.
export function Celebration() {
  const workspace = useWorkspace()
  const [taskId, setTaskId] = useState<string | null>(null)

  useEffect(() => momentsOf(workspace).subscribe((moment) => setTaskId(moment.taskId)), [workspace])

  // Shown for three seconds, counted from the latest cheer.
  useEffect(() => {
    if (!taskId) return
    const timer = setTimeout(() => setTaskId(null), 3_000)
    return () => clearTimeout(timer)
  }, [taskId])

  return taskId && <p role="status" className="text-sm">🎉 A task is done</p>
}
