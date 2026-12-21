import { open, todos, type TodosRow } from './generated/mofu.ts'

export const db = await open('tasks.sqlite')
export const tasks = db.from(todos).orderBy(todos.c.createdAt.asc())
const error = document.querySelector('[role=alert]')!
if (import.meta.hot) import.meta.hot.dispose(() => db.close())

export async function add(event: Pick<Event, 'preventDefault' | 'currentTarget'>) {
  event.preventDefault()
  if (!(event.currentTarget instanceof HTMLFormElement)) return
  const input = event.currentTarget.querySelector('input')!
  if (input.disabled) return
  const title = input.value.trim()
  error.textContent = ''
  input.disabled = true
  try {
    await db.insert(todos, { id: crypto.randomUUID(), title, createdAt: Date.now() })
    input.value = ''
  } catch (cause) {
    error.textContent = String(cause)
  } finally {
    input.disabled = false
    input.focus()
  }
}

export async function toggle(task: TodosRow) {
  error.textContent = ''
  try {
    await db.byKey(todos, task.id).update({ done: !task.done })
  } catch (cause) {
    error.textContent = String(cause)
  }
}
