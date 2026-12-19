import { opfs } from '../src/index.ts'

// What only a browser has: its own file system. `pnpm test`, or `pnpm open` to look at it in a browser.

const out = document.querySelector('#out')!
const say = (line: string) => (out.textContent += `\n${line}`)
const is = (found: unknown, wanted: unknown, what: string) => {
  if (JSON.stringify(found) !== JSON.stringify(wanted)) throw new Error(`${what}: ${JSON.stringify(found)}, not ${JSON.stringify(wanted)}`)
}
const bytes = (length: number) => Uint8Array.from({ length }, (_, i) => (i * 7 + (i >> 8)) % 251)
const directory = `test-${crypto.randomUUID().slice(0, 8)}`

const tests: Record<string, () => Promise<void>> = {
  'a file is written, read, listed and removed': async () => {
    const files = opfs({ directory, maxBytes: 1000 })
    is(files.maxBytes, 1000, 'the room')
    is(await files.read('a'), null, 'what was never written')
    is(await files.list(), [], 'nothing yet')
    await files.write('a', new Blob([bytes(70_000)]))
    await files.write('b', new Blob([bytes(5)]))
    const a = await files.read('a')
    is([...new Uint8Array(await a!.arrayBuffer())], [...bytes(70_000)], 'the bytes')
    is((await files.list()).map((f) => [f.id, f.size]).sort(), [['a', 70_000], ['b', 5]], 'what is kept')
    // Another tab, or this one opened again, finds them.
    const again = opfs({ directory })
    is((await again.read('b'))!.size, 5, 'found anew')
    is((await again.list()).every((f) => f.read instanceof Date && f.read.getTime() > Date.now() - 60_000), true, 'when they were read')
    await files.remove('a')
    await files.remove('a')
    is(await files.read('a'), null, 'removed')
    is((await files.list()).map((f) => f.id), ['b'], 'what is left')
  },
  'written again, a file is the later bytes': async () => {
    const files = opfs({ directory })
    await files.write('c', new Blob([bytes(100)]))
    await files.write('c', new Blob([bytes(40)]))
    is((await files.read('c'))!.size, 40, 'the later')
  },
  'the one read last is the newest': async () => {
    const files = opfs({ directory: `${directory}-order` })
    await files.write('x', new Blob([bytes(1)]))
    await new Promise((r) => setTimeout(r, 5))
    await files.write('y', new Blob([bytes(1)]))
    await new Promise((r) => setTimeout(r, 5))
    await files.read('x')
    is((await files.list()).sort((p, q) => p.read.getTime() - q.read.getTime()).map((f) => f.id), ['y', 'x'], 'by when they were read')
  },
}

let failed = 0
for (const [name, run] of Object.entries(tests)) {
  try {
    await run()
    say(`ok   ${name}`)
  } catch (e) {
    failed++
    say(`FAIL ${name}\n     ${(e as Error).message}`)
  }
}
say(failed ? `${failed} failed` : 'all passed')
