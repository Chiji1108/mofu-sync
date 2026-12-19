// Every code block on the site that names a file of the example is taken
// from that file: ```ts title="server/workspace.ts". `todos/` and `quickstart/` are the other examples. A ```diff block is checked
// as the file is after it. This fails when one is not.

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const docs = join(import.meta.dirname, '../../website/content/docs')
const lines = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean).join('\n')
let blocks = 0
let bad = 0
for (const name of readdirSync(docs, { recursive: true }) as string[]) {
  if (!/\.mdx?$/.test(name)) continue
  const text = readFileSync(join(docs, name), 'utf8')
  for (const [, lang, file, body] of text.matchAll(/^ *```(tsx|ts|rust|swift|kotlin|diff) title="([^"]+)"\n([\s\S]*?)^ *```$/gm)) {
    blocks++
    // Of a diff, what is checked is the file as it is after: the lines put in and those left alone.
    const code = lang === 'diff' ? body!.split('\n').filter((l) => !l.startsWith('-')).map((l) => l.slice(1)).join('\n') : body
    const at = join(import.meta.dirname, '../../examples', /^(todos|quickstart)\//.test(file!) ? '' : 'workspace', file!)
    const source = existsSync(at) ? lines(readFileSync(at, 'utf8')) : ''
    for (const part of code!.split(/^\s*\/\/ \.\.\.\s*$/m)) {
      if (source.includes(lines(part))) continue
      bad++
      console.error(`${name}: a block is not in ${at}:\n${part}`)
    }
  }
}
console.log(`${blocks} blocks checked`)
process.exit(bad ? 1 : 0)
