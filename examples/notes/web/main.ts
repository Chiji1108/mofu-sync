import { open } from '../generated/mofu.ts'

const frameworks = {
  React: () => import('./react/main.tsx'),
  Vue: () => import('./vue/main.ts'),
  Svelte: () => import('./svelte/main.ts'),
  Solid: () => import('./solid/main.tsx'),
}
const selected = new URL(location.href).searchParams.get('framework')
const names = Object.keys(frameworks) as (keyof typeof frameworks)[]
const current = names.find(name => name === selected) ?? 'React'
const nav = document.querySelector('nav')!
for (const name of names) {
  const link = document.createElement('a')
  link.href = '?framework=' + name
  link.textContent = name
  if (name === current) link.setAttribute('aria-current', 'page')
  nav.append(link)
}

const target = document.querySelector('main')!
async function start() {
  const { mount } = await frameworks[current]()
  const db = await open('notes.sqlite')
  try {
    const unmount = mount(target, db)
    import.meta.hot?.dispose(async () => {
      await unmount()
      await db.close()
    })
  } catch (error) {
    await db.close()
    throw error
  }
}
start().catch(error => {
  target.setAttribute('role', 'alert')
  target.textContent = String(error)
})
