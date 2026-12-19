// The app as it is, with nothing of it replaced: its sign-in page, its session, its own `sync.ts` and its signing out, against
// its own Worker. One person in one tab, who does what a person does and reads what is on the screen.

const out = document.querySelector('#out')!
const say = (line: string) => (out.textContent += `\n${line}`)
const until = async (what: string, test: () => unknown, ms = 20_000) => {
  for (const end = Date.now() + ms; !test(); await new Promise((r) => setTimeout(r, 10))) if (Date.now() > end) throw new Error(`it was waited for in vain: ${what}. The page is ${path()}, and says: ${text().replace(/\s+/g, ' ').slice(0, 300)}`)
}

const frame = document.querySelector('iframe')!
const doc = () => frame.contentDocument
const path = () => frame.contentWindow?.location.pathname ?? ''
const text = () => doc()?.body?.innerText ?? ''
const button = (name: string) => [...(doc()?.querySelectorAll<HTMLElement>('button, a') ?? [])].find((b) => b.innerText.trim() === name)
const press = async (name: string) => {
  await until(`there is "${name}"`, () => button(name))
  button(name)!.click()
}
const type = async (words: string, box: string) => {
  await until(`there is ${box}`, () => doc()?.querySelector(box))
  const input = doc()!.querySelector<HTMLInputElement>(box)!
  Object.getOwnPropertyDescriptor((frame.contentWindow as unknown as typeof globalThis).HTMLInputElement.prototype, 'value')!.set!.call(input, words)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  return input
}
/** Goes to an address. What was on the screen before is marked, so that it is not taken for what comes. */
const go = (to: string) => {
  if (frame.contentWindow) (frame.contentWindow as unknown as { left?: true }).left = true
  frame.src = to
}
const arrived = () => !(frame.contentWindow as unknown as { left?: true } | null)?.left
const signInPage = (title: string) => arrived() && path() === '/sign-in.html' && button(title)

// An account of this run alone, on this machine.
const email = 'ann@example.test'
const password = crypto.randomUUID()

try {
  go('/')
  await until('with nobody signed in, the sign-in page is shown', () => signInPage('Sign in'))
  await type(email, '[name="email"]')
  await type(password, '[name="password"]')
  await press('Sign in')
  await until('an account that is not there is refused, and it is said', () => doc()!.querySelector('[role="alert"]')?.textContent)
  say('nobody signed in is shown the sign-in page, and an account that is not there is refused')

  await press('I have no account yet')
  await type('Ann', '[name="name"]')
  await type(email, '[name="email"]')
  await type(password, '[name="password"]')
  await press('Make an account')
  await until('the app opens', () => path() === '/' && text().includes('My tasks'))
  await press('New workspace')
  await until('the workspace is made and synced', () => path().startsWith('/workspaces/') && text().includes('Up to date'))
  const workspace = path()
  const task = await type('Ship it', '[placeholder="A task"]')
  await new Promise((r) => setTimeout(r, 50))
  task.form!.requestSubmit()
  await until('the task is shown', () => text().includes('Ship it'))
  // No screen says that the server has answered everything, and signing out asks first whether it has: the app's own module is asked.
  const app = <T>(name: string) => (frame.contentWindow as unknown as { eval(code: string): Promise<T> }).eval(`import('/src/${name}')`)
  const { sync } = await app<{ sync: { actor(of: unknown, id: string): { waitForPendingWrites(): Promise<void> } } }>('sync.ts')
  await sync.actor((await app<{ workspace: unknown }>('sync.gen.ts')).workspace, workspace.split('/')[2]!).waitForPendingWrites()
  say('an account is made, and a workspace and a task in it reach the server')

  await press('Sign out')
  await until('signed out, the sign-in page is shown', () => signInPage('Sign in'))
  go(workspace)
  await until('the workspace is not shown to nobody', () => signInPage('Sign in'))
  say('signed out, the workspace is not shown')

  await type(email, '[name="email"]')
  await type(password, '[name="password"]')
  await press('Sign in')
  await until('the app opens again', () => path() === '/' && text().includes('My tasks'))
  go(workspace)
  // The database was deleted with the signing out: the task is here because the server had it.
  await until('the task is back from the server', () => arrived() && text().includes('Ship it') && text().includes('Up to date'))
  say('signed in again, the task is back from the server')
  say('all passed')
} catch (e) {
  say(String(e))
  say('failed')
}

export {}
