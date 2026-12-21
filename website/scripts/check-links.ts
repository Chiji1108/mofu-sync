// Match Fumadocs route groups, index paths and GitHub-style heading ids.
// Checking the files directly also catches a page removed from navigation.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import Slugger from 'github-slugger'

const docs = join(import.meta.dirname, '../content/docs')
const pages = new Map<string, Set<string>>()
const links: { name: string; path: string; id?: string }[] = []
const errors: string[] = []
for (const name of ['../home.mdx', ...readdirSync(docs, { recursive: true, encoding: 'utf8' })]) {
  if (name.endsWith('meta.json')) {
    const { pages = [] } = JSON.parse(readFileSync(join(docs, name), 'utf8')) as { pages?: string[] }
    for (const item of pages) {
      if (item.startsWith('---') || item === '...') continue
      const target = join(docs, dirname(name), item.replace(/^\.\.\./, ''))
      if (!['', '.md', '.mdx'].some((suffix) => existsSync(target + suffix))) errors.push(name + ' → ' + item)
    }
    continue
  }
  if (!/\.mdx?$/.test(name)) continue
  const path =
    name === '../home.mdx'
      ? '/'
      : '/docs/' +
        name
          .replace(/\([^/]+\)\//g, '')
          .replace(/\.mdx?$/, '')
          .replace(/(?:^|\/)index$/, '')
  const source = readFileSync(join(docs, name), 'utf8').replace(/^ *```.*?^ *```[^\n]*$/gmsu, '')
  const slugger = new Slugger()
  const ids = new Set<string>()
  for (const [, heading] of source.matchAll(/^#{1,6} +(.+)$/gm)) {
    const plain = heading.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[`*]/g, '')
    ids.add(/\[#([\w-]+)\]$/.exec(heading)?.[1] ?? slugger.slug(plain))
  }
  if (pages.has(path)) errors.push('Duplicate page ' + path)
  pages.set(path.replace(/\/$/, '') || '/', ids)
  for (const [, href] of source.matchAll(/\]\(((?:\/docs\b|#)[^\s)]*)\)/g)) {
    const [address, id] = href.split('#')
    links.push({ name, path: (address || path).replace(/\/$/, ''), id })
  }
}
for (const { name, path, id } of links) {
  const ids = pages.get(path)
  if (!ids || (id && !ids.has(id))) errors.push(name + ' → ' + path + (id ? '#' + id : ''))
}
console.log(pages.size + ' pages, ' + links.length + ' links checked')
if (errors.length) {
  console.error([...new Set(errors)].join('\n'))
  process.exitCode = 1
}
