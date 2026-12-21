// A partially replicated relationship round-tripped through four native
// data models. The loopback Worker accepts POST requests only.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { testLink } from '../../packages/testing/src/index.ts'
import { calendar, notes } from './host.ts'
import { dateOnly, timeOnly, instant } from '../../packages/orm/src/logical.ts'
import { sqlite } from '../../packages/orm/src/node.ts'
import { days, DayID, patterns, PatternID, relations, open } from '../../examples/calendar/generated/mofu.ts'

const host = await calendar()
const link = await testLink(host.server)
const database = sqlite()
const appleEnvironment: Record<string, string> = {}
async function run(program: string, ...args: string[]) {
  link.clear()
  const child = spawn(program, args, {
    env: { ...process.env, MOFU_CALENDAR: link.url, ...(program === 'xcodebuild' && appleEnvironment) },
    stdio: 'inherit',
    timeout: program === 'xcodebuild' ? 600_000 : 180_000,
  })
  const [code] = await once(child, 'exit')
  assert.equal(code, 0, program + ' failed')
  assert.equal(link.upgrades, 0)
  const exchanges = link.events.map((event) => event.kind)
  assert.deepEqual(exchanges, ['pull', 'ask', 'pull', 'push'], program + ' should fetch all missing references in one POST')
  console.log(program, exchanges.join(','))
}
// Run the same Swift step on iOS or watchOS. Include the other local
// actors so the complete package suite runs without skipping HTTP cases.
async function apple() {
  const destination = process.env.MOFU_APPLE_UDID
  if (!destination) return run('swift', 'test', '--filter', 'calendarRoundTrip')
  const notebook = await notes()
  try {
    const field = await notes(true)
    try {
      appleEnvironment.TEST_RUNNER_MOFU_TEST_SERVER = notebook.server
      appleEnvironment.TEST_RUNNER_MOFU_TEST_FIELD = field.server
      appleEnvironment.TEST_RUNNER_MOFU_CALENDAR = link.url
      const path = process.env.MOFU_DERIVED_DATA
      await run(
        'xcodebuild',
        'test',
        '-quiet',
        '-scheme',
        'MofuSync-Package',
        '-destination',
        'id=' + destination,
        '-parallel-testing-enabled',
        'NO',
        ...(path ? ['-derivedDataPath', path] : []),
      )
    } finally {
      await field.close()
    }
  } finally {
    await notebook.close()
  }
}

try {
  const db = await open({
    database,
    identity: 'demo',
    server: host.server,
    token: async () => 'local-calendar',
    pollInterval: false,
  })
  try {
    const account = db.account('demo')
    const id = PatternID('morning')
    const key = DayID('day')
    const sync = () => account.sync({ signal: AbortSignal.timeout(10_000) })
    await account.atomic(async (tx) => {
      await tx.insert(patterns, { id, label: 'Morning', start: timeOnly('08:30:00') })
      await tx.insert(days, {
        id: key,
        pattern: id,
        date: dateOnly('2024-02-29'),
        updatedAt: instant(-123),
        reminder: timeOnly('06:15:00'),
      })
    })
    await sync()
    const joined = account.from(days).include(relations.days.pattern)
    await apple()
    await sync()
    assert.equal((await joined.first())?.row.date, '2024-03-01')
    await run('gradle', '-p', 'native/kotlin', ':test', '--tests', 'dev.mofusync.CalendarTest.calendarRoundTrip', '--console=plain')
    await sync()
    assert.equal((await joined.first())?.row.updatedAt, 123)
    await run(
      'cargo',
      'test',
      '--manifest-path',
      'native/Cargo.toml',
      '-p',
      'mofu-sync',
      '--test',
      'calendar',
      'calendar_round_trip',
    )
    await account.actor.partition(patterns).loadNewest({ signal: AbortSignal.timeout(10_000) })
    const row = await joined.first()
    assert.deepEqual(row, {
      row: { account: 'demo', id: key, pattern: id, date: '2024-03-01', updatedAt: 123, reminder: '06:15:00' },
      related: { state: 'loaded', value: { account: 'demo', id, label: '休暇', start: '13:15:00', kind: 'leave' } },
    })
    console.log(
      'TS → Swift → Kotlin → Rust → TS. Calendar date, wall time, instant, enum, id, partial join and device-only reminder OK.',
    )
  } finally {
    db.close()
  }
} finally {
  await database.close()
  await link.stop()
  await host.close()
}
