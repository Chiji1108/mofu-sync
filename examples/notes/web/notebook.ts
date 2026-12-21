import { add, type Reader } from '@mofu-sync/orm'
import { comments, notes, type notebook, type open } from '../generated/mofu.ts'

export type Database = Awaited<ReturnType<typeof open>>
export type Notebook = ReturnType<Database['notebook']>

export function matchingNotes(home: Notebook | null, term: string) {
  const rows = home?.from(notes).orderBy(notes.c.title.asc())
  return term ? rows?.where(notes.search(term)) : rows
}

export async function overview(tx: Reader<typeof notebook>) {
  const total = await tx.from(notes).count()
  const replies = await tx.from(comments).count()
  return `${total} notes · ${replies} comments`
}

const noteForm = notes.insertSchema.pick('title')

export async function save(event: Pick<Event, 'preventDefault' | 'currentTarget'>, home: Notebook | null) {
  event.preventDefault()
  if (!home || !(event.currentTarget instanceof HTMLFormElement)) return
  const form = event.currentTarget
  if (form.ariaBusy === 'true') return
  const input = form.querySelector('input')!
  const button = form.querySelector('button')!
  const alert = form.querySelector('[role=alert]')!
  alert.textContent = ''
  const title = input.value.trim()
  const issue = noteForm.validate({ title }).issues?.[0]
  if (!title || issue) {
    input.setCustomValidity(issue?.message ?? 'Write a title.')
    input.addEventListener('input', () => input.setCustomValidity(''), { once: true })
    input.reportValidity()
    return
  }
  form.ariaBusy = 'true'
  button.disabled = true
  try {
    await home.insert(notes, { id: crypto.randomUUID(), title })
    if (input.value.trim() === title) input.value = ''
    if (form.isConnected && (document.activeElement === document.body || form.contains(document.activeElement))) input.focus()
  } catch (error) {
    alert.textContent = String(error)
  } finally {
    form.ariaBusy = 'false'
    button.disabled = false
  }
}

export function visit(home: Notebook | null, id: string) {
  return home?.from(notes).where({ id }).update({ views: add(1) })
}
