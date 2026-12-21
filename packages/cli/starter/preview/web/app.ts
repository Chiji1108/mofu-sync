import { open } from './generated/mofu.ts'
import { show } from './view'

const file = document.querySelector<HTMLInputElement>('#file')!
const reset = document.querySelector<HTMLButtonElement>('#reset')!
const label = document.querySelector('#source')!
const target = document.querySelector<HTMLElement>('#app')!
const alert = document.querySelector('[role=alert]')!
let close: (() => Promise<void>) | undefined
let disposed = false

async function load(source?: File) {
  file.disabled = reset.disabled = true
  file.value = ''
  alert.textContent = ''
  label.textContent = 'Opening…'
  reset.hidden = !source
  try {
    await close?.()
    close = undefined
    target.replaceChildren()
    const db = await open(source ? { snapshot: source } : ':memory:')
    if (disposed) return db.close()
    try {
      const stop = show(target, db)
      close = async () => {
        try { await stop() } finally { await db.close() }
      }
      label.textContent = source?.name ?? 'Empty schema'
    } catch (error) {
      await db.close()
      throw error
    }
  } catch (error) {
    label.textContent = 'No file open'
    alert.textContent = String(error)
  } finally {
    file.disabled = reset.disabled = false
  }
}

file.onchange = () => { if (file.files?.[0]) void load(file.files[0]) }
reset.onclick = () => void load()
if (import.meta.hot) import.meta.hot.dispose(() => { disposed = true; return close?.() })
void load()
