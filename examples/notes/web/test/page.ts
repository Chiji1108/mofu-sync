import '../../../../packages/browser/test/report.ts'
import { comments, notes, open, queries } from '../../generated/mofu.ts'

const out = document.querySelector('#out')!
const frameworks = ['React', 'Vue', 'Svelte', 'Solid']
const pages = frameworks.map(name => {
  const frame = document.createElement('iframe')
  frame.src = '/?framework=' + name
  document.body.append(frame)
  const element = <T extends keyof HTMLElementTagNameMap>(tag: T) => frame.contentDocument?.querySelector(tag)
  const rows = () => Array.from(frame.contentDocument?.querySelectorAll('li') ?? [], li => li.textContent!.trim())
  const status = () => element('ul')?.dataset.status
  const summary = () => element('output')?.textContent
  return {
    name,
    text: () => frame.contentDocument?.body?.innerText,
    matches: (expected: string[], count = 0) =>
      JSON.stringify(rows()) === JSON.stringify(expected) && status() === 'ready' &&
      summary() === `${expected.length} notes · ${count} comments`,
    filtered: (expected: string[]) => JSON.stringify(rows()) === JSON.stringify(expected) && status() === 'ready',
    search: (term: string) => {
      const input = frame.contentDocument!.querySelector<HTMLInputElement>('input[type=search]')!
      // Use the browser setter, even for a React-controlled input.
      const view = frame.contentDocument!.defaultView!
      Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, 'value')!.set!.call(input, term)
      input.dispatchEvent(new view.Event('input', { bubbles: true }))
    },
    idle: () => !rows().length && status() === 'idle' && summary() === 'idle',
    add: (title: string, twice = false) => {
      element('input')!.value = title
      element('form')!.requestSubmit()
      if (twice) element('form')!.requestSubmit()
    },
    draft: (title: string) => { element('input')!.value = title },
    cleared: () => Array.from(frame.contentDocument!.querySelectorAll('input')).every(input => !input.value && !input.validity.customError),
    visit: () => element('li')!.querySelector('button')!.click(),
    select: (book: string) => {
      const select = element('select')!
      select.value = book
      select.dispatchEvent(new Event('change', { bubbles: true }))
    },
  }
})

async function until(label: string, check: () => boolean) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > 20_000)
      throw Error(label + ' ' + JSON.stringify(pages.map(page => [page.name, page.text()])))
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  out.textContent += label + '\n'
}

async function run() {
  await until('four live notebooks', () => pages.every(page => page.matches([])))
  for (const page of pages) page.add(page.name, true)
  const all = frameworks.toSorted().map(name => name + ' 0')
  await until('one insert per double submit in each tab', () => pages.every(page => page.matches(all)))
  for (const page of pages) page.visit()
  all[0] = 'React 4'
  await until('all increments survive', () => pages.every(page => page.matches(all)))
  const db = await open('notes.sqlite')
  try {
    const home = db.notebook('home')
    // A mistake in one callback must not hold the transaction lock for all tabs.
    for (const action of [
      () => home.transaction(() => home.find(notes, '1')),
      () => home.request(() => home.from(notes).all()).get(),
      () => home.atomic(() => db.export()),
      () => db.transaction(() => db.close()),
    ]) {
      const rejected = await action().then(() => false, error => /transaction callback.*tx.*reader/i.test(error.message))
      if (!rejected) throw Error('A transaction queued work on itself')
    }
    await db.sql`INSERT INTO notes(id, title, notebook) VALUES (${'1'}, ${'Apple'}, ${home.id})`
    await home.insert(comments, { id: 'c1', note: '1', body: 'Good' })
    const selections = queries.pickedNotes(home, { ids: ['1', ...Array<string>(50_000).fill('other')], minimum: 0, maximum: 5 })
    if ((await selections.all()).map(row => row.title).join() !== 'Apple') throw Error('IN list binding failed')
    for await (const rows of selections.watch()) {
      if (rows[0]?.title !== 'Apple') throw Error('Async SQL subscription failed')
      break
    }
    const other = db.notebook('HOME')
    await other.insert(notes, { id: '2', title: 'Pear' })
    const ids = ['1', '2']
    const marked = await queries.markNotes(home, { ids, starred: true })
    if (marked.length !== 1 || marked[0]?.id !== '1' || !marked[0].starred) throw Error('Scoped UPDATE failed')
    await queries.deleteNotes(other, { ids })
    if (await other.find(notes, '2') || !(await home.find(notes, '1'))?.starred) throw Error('Scoped DELETE failed')
    all.unshift('Apple 0')
    await until('raw SQL and a second table', () => pages.every(page => page.matches(all, 1)))
    for (const page of pages) page.search('ppl')
    await until('FTS5 search on each tab', () => pages.every(page => page.filtered(['Apple 0'])))
    for (const page of pages) page.search('東京')
    await until('short search starts empty', () => pages.every(page => page.filtered([])))
    await db.sql`UPDATE notes SET draft = ${'東京駅前'} WHERE id = ${'1'}`
    await until('local draft updates short matches', () => pages.every(page => page.filtered(['Apple 0'])))
    for (const page of pages) page.search('東京駅')
    await db.sql`UPDATE notes SET draft = NULL WHERE id = ${'1'}`
    await until('trigram removal in all views', () => pages.every(page => page.filtered([])))
    for (const page of pages) page.search('')
    await until('clear search', () => pages.every(page => page.matches(all, 1)))
    for (const page of pages) {
      page.draft('Only for Home')
      page.search('ppl')
      await until(page.name + ' private query', () => page.filtered(['Apple 0']))
      page.select('work')
      await until(page.name + ' changes scope', () => page.matches([]))
      if (!page.cleared()) throw Error(page.name + ' kept private form state across notebooks')
      page.draft('Only for Work')
      page.search('private')
      page.select('')
      await until(page.name + ' pauses', () => page.idle())
      if (!page.cleared()) throw Error(page.name + ' kept private fields after closing')
    }
    await db.sql`UPDATE notes SET views = 3 WHERE id = ${'1'}`
    all[0] = 'Apple 3'
    for (const page of pages) page.select('home')
    await until('all re-subscribe to the latest commit', () => pages.every(page => page.matches(all, 1)))
    const backup = new Blob([await db.export()])
    if ((await backup.slice(0, 15).text()) !== 'SQLite format 3') throw Error('missing SQLite export')
  } finally {
    await db.close()
  }
}

run().then(
  () => out.textContent += 'all passed',
  error => out.textContent += String(error) + ' failed',
)
