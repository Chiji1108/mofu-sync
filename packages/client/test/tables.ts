import { table, text, counter } from '@mofu-sync/definition/schema'
import { serverTable } from '../../orm/src/table.ts'

// The device side of the low-level protocol fixture. These tests change
// contracts and DDL independently, so they use explicit models.
const sync = 'workspace'
type Task = { id: string; title: string; state: string; votes: number; workspace: string | null }
export function tasksWithDefault(state: string) {
  return serverTable<Task, 'state' | 'votes' | 'workspace', 'tasks'>({
    name: 'tasks',
    ...table({ id: text(), title: text(), state: text({ default: state }), votes: counter() }, { key: 'id', sync }),
  })
}
export const tasks = tasksWithDefault('open')
export const lines = serverTable<{ id: string; room: string; body: string; workspace: string | null }, 'workspace', 'lines'>({
  name: 'lines',
  ...table({ id: text(), room: text(), body: text() }, { key: 'id', sync: { actor: sync, partitionBy: 'room', paged: true } }),
})
export const marks = serverTable<{ line: string; who: string; workspace: string | null }, 'workspace', 'marks'>({
  name: 'marks',
  ...table({ line: text(), who: text() }, { key: ['line', 'who'], sync }),
})
export const schema = { tasks, lines, marks }
