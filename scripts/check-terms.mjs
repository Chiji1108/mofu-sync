// Names the project used before its terms were settled. The names as
// they are now are in website/content/docs/spec/terms.md. A page or a file that uses one
// fails this check, so that a name does not come back.
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

// Each: what was said, and what is said now.
const before = [
  [/\b(the|its|her|his|device's) log\b(?! (the truth|that is only))/i, 'outbox (a device), event log (an actor)'],
  [/\bdeleted keys?\b/i, 'tombstone'],
  [/\bgo(es|ing)? with\b|\bwent with\b|\bgoesWith\b/, 'follows'],
  [/\bdivided\b/i, 'partitioned'],
  [/\bkept from\b|\bkeptFrom\b|\bkept_from\b/i, 'excludes; visibility'],
  [/\bexcluded identities\b/i, 'visibility'],
  [/\bbatch(es)? in flight\b/i, 'in-flight batch'],
  [/\bsent through\b/i, "the in-flight batch's number"],
  [/\bheld as\b|\bheldAs\b/i, 'synced identity'],
  [/\bwhat became of\b/i, 'batch result; change result; operation outcome'],
  [/\b(changes?|operations?|writes?)( of \w+)?( that)? did not hold\b/i, 'was not applied; operation outcome'],
  [/\binserts? that met\b|\bmerged insert\b/i, 'coalesced insert'],
  [/\bput back from\b|\b(is|was|been|be) put back\b|\bputBack\b/i, 'restore'],
  [/\bhand(s|ed|ing)? on\b|\bhandOn\b|\bhandedOn\b|\bhanded through\b/i, 'deliver downstream'],
  [/\bpass(es|ed|ing)? on\b(?! to Mofu)|\bpassed-on\b/i, 'relay'],
  [/\bturn(s|ed|ing)? away\b|\bturnAway\b|\bturned-away\b/i, 'access revoked; refused'],
  [/\bforgetDeletesAfter\b/, 'tombstoneRetention'],
  [/\b(a|the) restart\b(?! of a Durable)|\b`restart`/i, 'full resync; or, of a column, "a column restart" and "restarted"'],
  [/\bVerdict\b|\bTold<|name="Told"/, 'ChangeResult; OperationOutcome'],
  [/\bchange ?log\b/i, 'rows and tombstones (catch-up), event log (what must be told of each change)'],
]

const files = execSync('git ls-files -co --exclude-standard website/content website/src packages examples README.md', { encoding: 'utf8' })
  .split('\n')
  .filter((f) => /\.(md|mdx|ts|tsx|kt|swift|rs|proto)$/.test(f) && !/\.gen\.|routeTree|check-terms/.test(f))

let found = 0
for (const file of files) {
  let text
  try { text = readFileSync(file, 'utf8') } catch { continue }
  text.split('\n').forEach((line, i) => {
    for (const [was, now] of before) {
      const m = line.match(was)
      if (m) { found++; console.log(`${file}:${i + 1}: "${m[0]}" is now: ${now}`) }
    }
  })
}
if (found) { console.log(`\n${found} uses of a name from before. See website/content/docs/spec/terms.md.`); process.exit(1) }
console.log(`${files.length} files use the terms as they are now.`)
