import { sql } from '@mofu-sync/orm'
import { createElement, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { notes, open, queries } from '../../../examples/notes/generated/mofu.ts'
import { useQuery, useRequest } from '../src/index.ts'

export async function inlineQueries() {
  const db = await open(':memory:')
  const target = document.createElement('div')
  const root = createRoot(target)
  const history: string[] = []
  const detail = db.notebook('home')
  await detail.insert(notes, { id: 'one', title: 'Tea' })
  await db.notebook('work').insert(notes, { id: 'two', title: 'Coffee' })

  function View({ book, prefix }: { book?: string; prefix: string }) {
    const home = book ? db.notebook(book) : undefined
    const row = useRequest(home?.byKey(notes, 'one').watchFirst())
    const count = useRequest(home?.from(notes).watchCount())
    const stats = useRequest(home && queries.viewBuckets(home, { through: 0 }))
    const { data, status } = useQuery(home?.from(notes).select({
      label: sql<string>`title`.map(title => prefix + title),
    }))
    const parts = [
      row.state === 'ready' ? row.value?.title ?? 'empty' : row.state,
      count.state === 'ready' ? count.value : count.state,
      stats.state === 'ready' ? stats.value[0]!.total : stats.state,
      status === 'ready' ? data[0]?.label ?? 'empty' : status,
    ]
    history.push(book + ' ' + parts.join('/'))
    return createElement('p', null, parts.join('/'))
  }

  const render = (book?: string, prefix = '') =>
    root.render(createElement(StrictMode, null, createElement(View, { book, prefix })))
  async function expect(text: string) {
    const end = Date.now() + 5000
    while (target.textContent !== text) {
      if (Date.now() >= end) throw new Error('Expected ' + text + ', got ' + history.slice(-6).join(', '))
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }
  try {
    render('home')
    await expect('Tea/1/1/Tea')
    render('home', 'My ')
    await expect('Tea/1/1/My Tea')
    render('work')
    await expect('empty/1/1/Coffee')
    render()
    await expect('idle/idle/idle/idle')
    await detail.byKey(notes, 'one').delete()
    render('home')
    await expect('empty/0/0/empty')
    if (history.some(value => /^(work|undefined) .*Tea|^(home|undefined) .*Coffee/.test(value)))
      throw new Error('Rendered data from another scope')
  } finally {
    root.unmount()
    await db.close()
  }
}
