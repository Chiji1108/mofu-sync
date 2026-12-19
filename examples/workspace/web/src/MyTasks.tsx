import { useActor } from '@mofu-sync/react'
import { Link } from '@tanstack/react-router'
import { useReactiveQuery } from 'sqlocal/react'
import { client, db } from './db.ts'
import { myTasks } from './schema.ts'
import { me } from './session.ts'
import { person } from './sync.gen.ts'
import { sync } from './sync.ts'

// Every task assigned to this person, whichever workspace it is in, and
// whether or not this device holds that workspace.
export function MyTasks() {
  useActor(sync.actor(person, me))
  const { data } = useReactiveQuery(client, db.select().from(myTasks))

  return (
    <ul className="flex flex-col gap-1 text-sm">
      {data.map((task) => (
        <li key={`${task.workspace}/${task.taskId}`}>
          <Link to="/workspaces/$id" params={{ id: task.workspace }}>
            {task.done ? '✓ ' : ''}
            {task.title}
          </Link>
        </li>
      ))}
    </ul>
  )
}
