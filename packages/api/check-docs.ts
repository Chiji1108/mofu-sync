// Every code block on the site that names a file of the example is taken
// from that file: ```ts title="server/workspace.ts". This fails when one is not.

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const docs = join(import.meta.dirname, '../../website/content/docs')
const lines = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean).join('\n')
let blocks = 0
let bad = 0
for (const name of readdirSync(docs, { recursive: true }) as string[]) {
  if (!name.endsWith('.md')) continue
  const text = readFileSync(join(docs, name), 'utf8')
  for (const [, file, code] of text.matchAll(/^ *```(?:ts|rust|swift|kotlin) title="([^"]+)"\n([\s\S]*?)^ *```$/gm)) {
    blocks++
    const source = lines(readFileSync(join(import.meta.dirname, '../../examples/workspace', file!), 'utf8'))
    for (const part of code!.split(/^\s*\/\/ \.\.\.\s*$/m)) {
      if (source.includes(lines(part))) continue
      bad++
      console.error(`${name}: a block is not in examples/workspace/${file}:\n${part}`)
    }
  }
}
console.log(`${blocks} blocks checked`)
process.exit(bad ? 1 : 0)
