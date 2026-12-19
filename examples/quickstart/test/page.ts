// The quickstart, done as its page says to do it: two devices side by side, each a frame with the app in it and a database
// file of its own, and the server stopped and started again under them. What is looked at is what is on the screen.

const out = document.querySelector('#out')!
// Vite's client loads a page again when its server is back: this page as much as the app's. What was said, and how far it had
// come, are kept across that.
const kept = sessionStorage.getItem('said')
if (kept) out.textContent = kept
const say = (line: string) => sessionStorage.setItem('said', (out.textContent += `\n${line}`))
const until = async (what: string, test: () => unknown, ms = 15_000) => {
  for (const end = Date.now() + ms; !test(); await new Promise((r) => setTimeout(r, 10))) if (Date.now() > end) throw new Error(`it was waited for in vain: ${what}`)
}
/** The server is stopped and started by the test that opened this page: the page's own server cannot be asked once it is down. */
const server = (what: 'stop' | 'start') => fetch(`http://127.0.0.1:${new URLSearchParams(location.search).get('control')}/${what}`)

class Device {
  frame = document.createElement('iframe')
  id: string
  constructor(id: string) {
    this.id = id
    document.querySelector('#devices')!.appendChild(this.frame)
  }
  async open() {
    if (!this.status) this.frame.src = `/?device=${this.id}`
    await until(`${this.id} shows the app`, () => this.status)
    return this
  }
  get doc() {
    return this.frame.contentDocument
  }
  /** The line under the title. */
  get status() {
    return this.doc?.querySelector('.status')?.textContent ?? ''
  }
  /** The list as it is read, the newest first. */
  get todos() {
    return [...(this.doc?.querySelectorAll('li') ?? [])].map((li) => `${li.querySelector('input')!.checked ? '☑' : '☐'} ${li.querySelector('span')!.textContent}`)
  }
  async shows(todos: string[], what: string, ms?: number) {
    await until(`${this.id} shows ${JSON.stringify(todos)}, ${what}: it shows ${JSON.stringify(this.todos)}`, () => JSON.stringify(this.todos) === JSON.stringify(todos), ms)
  }
  async add(title: string) {
    const input = this.doc!.querySelector<HTMLInputElement>('form input')!
    Object.getOwnPropertyDescriptor((this.frame.contentWindow as unknown as typeof globalThis).HTMLInputElement.prototype, 'value')!.set!.call(input, title)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((r) => setTimeout(r))
    input.form!.requestSubmit()
  }
  item(title: string) {
    return [...this.doc!.querySelectorAll('li')].find((li) => li.querySelector('span')!.textContent === title)!
  }
}

const a = new Device('a')
const b = new Device('b')
try {
  if (!sessionStorage.getItem('back')) {
    // Watch it sync.
    await a.open()
    await a.add('Buy milk')
    await a.shows(['☐ Buy milk'], 'at once')
    await until('a says the server has it', () => a.status.includes('Up to date') && !a.status.includes('changes to send'))
    say('a todo is added, and the server has it')

    await b.open()
    await b.shows(['☐ Buy milk'], 'which a added before b was opened')
    say('a second device has it')

    await b.add('Walk the dog')
    await a.shows(['☐ Walk the dog', '☐ Buy milk'], 'which b added')
    a.item('Buy milk').querySelector('input')!.click()
    await b.shows(['☐ Walk the dog', '☑ Buy milk'], 'which a checked off')
    b.item('Walk the dog').querySelector('button')!.click()
    await a.shows(['☑ Buy milk'], 'after b deleted the other')
    say('what one adds, checks off or deletes, the other shows')

    // Go offline.
    await server('stop')
    for (const d of [a, b]) await until(`${d.id} says it is offline`, () => d.status.includes('Offline: changes are kept, and sent later'))
    await a.add('Written offline')
    await a.shows(['☐ Written offline', '☑ Buy milk'], 'while offline')
    await until('a says it has changes to send', () => a.status.includes('changes to send'))
    await new Promise((r) => setTimeout(r, 300))
    await b.shows(['☑ Buy milk'], 'while a is offline')
    say('offline, a todo is kept on the device that wrote it')

    // From here this page may be loaded again at any moment, and goes on below.
    sessionStorage.setItem('back', 'asked')
    await server('start')
  }
  if (!/passed$|failed$/.test(out.textContent!)) {
    // Nobody loads a page again by hand. It was written to a's database before the server was back.
    await Promise.all([a.open(), b.open()])
    await b.shows(['☐ Written offline', '☑ Buy milk'], 'once the server is back', 60_000)
    for (const d of [a, b]) await until(`${d.id} says the server has everything`, () => d.status.includes('Up to date') && !d.status.includes('changes to send'), 60_000)
    say(`the server is back, and the todo arrives${kept ? ': Vite loaded the pages again' : ''}`)
    say('all passed')
  }
} catch (e) {
  say(String(e))
  say('failed')
}

export {}
