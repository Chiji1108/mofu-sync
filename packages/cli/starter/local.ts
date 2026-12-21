import { open, todos } from './generated/mofu.ts'

await using db = await open('tasks.sqlite')
const task = await db.upsert(todos, { id: 'a', title: 'Buy tea', createdAt: Date.now() })
console.log(task.done)

const pending = db.from(todos).where({ done: false }).orderBy(todos.c.createdAt.asc())
console.table(await pending.all())
