import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileOf, print } from '../src/vectors.ts'

/**
 * Test vectors are kept in a folder of /vectors. `VECTORS=write` writes them;
 * without it each file must be what this run makes, and no other may be there.
 */
export const keeper = (path: string) => {
  const folder = new URL(`../../../vectors/${path}`, import.meta.url)
  const write = process.env.VECTORS === 'write'
  const written = new Set<string>()
  return {
    keep(vector: { name: string }) {
      const name = fileOf(vector.name)
      const file = new URL(name, folder)
      written.add(name)
      if (write) {
        mkdirSync(folder, { recursive: true })
        return writeFileSync(file, print(vector))
      }
      assert.equal(existsSync(file) ? readFileSync(file, 'utf8') : '', print(vector), 'the vector on disk is not what the model makes: run `pnpm vectors`')
    },
    strays() {
      const stray = readdirSync(folder).filter((f) => f.endsWith('.json') && !written.has(f))
      if (write) return stray.forEach((f) => rmSync(new URL(f, folder)))
      assert.deepEqual(stray, [])
    },
  }
}
