import { randomBytes } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'

// Never print the token or reuse the local key in a deployment.
const target = process.argv[2]
if (target !== 'local' && target !== 'cloud') throw new Error('Choose local or cloud')
const local = target === 'local'
const file = local ? '.env.local' : '.env.cloud.json'
if (!existsSync(file)) {
  const MOFU_TOKEN = randomBytes(32).toString('hex')
  writeFileSync(file, local ? 'MOFU_TOKEN=' + MOFU_TOKEN + '\n' : JSON.stringify({ MOFU_TOKEN }) + '\n', {
    flag: 'wx', mode: 0o600,
  })
  console.log('Created ' + file + '. Keep it private.')
} else if (!local) {
  console.log('Kept your existing ' + file + '.')
}
