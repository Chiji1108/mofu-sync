// Verify each named excerpt against its runnable example. Workspace paths are relative to examples/workspace.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const docs = join(import.meta.dirname, '../content/docs')
const lines = (s: string) =>
  s
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n')
let blocks = 0
let bad = 0
for (const name of ['../home.mdx', ...readdirSync(docs, { recursive: true, encoding: 'utf8' })]) {
  if (!/\.mdx?$/.test(name)) continue
  const text = readFileSync(join(docs, name), 'utf8')
  for (const [, lang, file, body] of text.matchAll(/^ *```(tsx|ts|rust|swift|kotlin|vue|svelte|sql|diff) title="([^"]+)"\n([\s\S]*?)^ *```$/gm)) {
    blocks++
    // Of a diff, what is checked is the file as it is after: the lines put in and those left alone.
    const code =
      lang === 'diff'
        ? body!
            .split('\n')
            .filter((l) => !l.startsWith('-'))
            .map((l) => l.slice(1))
            .join('\n')
        : body
    const at = join(
      import.meta.dirname,
      file!.startsWith('starter/') ? '../../packages/cli' : '../../examples',
      /^(starter|todos|quickstart|notes|fieldbook|inbox|calendar)\//.test(file!) ? '' : 'workspace',
      file!,
    )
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
