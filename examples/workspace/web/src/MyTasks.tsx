import { Link } from '@tanstack/react-router'
import { useReactiveQuery } from 'sqlocal/react'
import { client, db } from './db.ts'
import './mine.ts'
import { myTasks } from './schema.ts'
import { idOf } from './workspace.ts'

// Every task assigned to this person, whichever workspace it is in, and
// whether or not this device holds that workspace.
export function MyTasks() {
  const { data } = useReactiveQuery(client, db.select().from(myTasks))

  return (
    <ul className="flex flex-col gap-1 text-sm">
      {data.map((task) => (
        <li key={`${task.workspace}/${task.taskId}`}>
          <Link to="/workspaces/$id" params={{ id: idOf(task.workspace) }}>
            {task.done ? '✓ ' : ''}
            {task.title}
          </Link>
        </li>
      ))}
    </ul>
  )
}
