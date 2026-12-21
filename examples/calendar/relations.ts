import assert from 'node:assert/strict'
import { dateOnly, instant, timeOnly } from '@mofu-sync/orm'
import { assignments, coworkers, CoworkerID, days, DayID, open, patterns, PatternID, relations } from './generated/mofu.ts'

await using db = await open(':memory:')
const home = db.account('home')
const pattern = PatternID('morning')
const day = DayID('monday')
const coworker = CoworkerID('ada')
await home.insert(patterns, { id: pattern, label: 'Morning', start: timeOnly('07:30:00') })
await home.insert(days, { id: day, date: dateOnly('2028-01-03'), pattern, updatedAt: instant(Date.now()) })
await home.insert(assignments, { day, coworker, role: 'Lead' })

const shifts = await home.from(patterns).includeMany(relations.days.pattern).all()
assert.equal(shifts[0]?.children[0]?.id, day)

const crew = relations.assignments.day.including(relations.assignments.coworker)
const schedule = home.from(patterns).orderBy(patterns.c.start.asc()).limit(7)
  .includeMany(relations.days.pattern.includingMany(crew))

const live = schedule.watch()
const stop = live.subscribe(() => {
  if (live.current.state === 'ready') {
    for (const pattern of live.current.value) {
      for (const shift of pattern.children) {
        for (const { row, related } of shift.children) {
          console.log(shift.row.date, row.role, related.state === 'loaded' ? related.value.name : row.coworker)
        }
      }
    }
  }
})
assert.equal((await schedule.first())?.children[0]?.children[0]?.related.state, 'unavailable')
await home.insert(coworkers, { id: coworker, name: 'Ada' })
const lead = (await schedule.first())?.children[0]?.children[0]
assert.equal(lead?.row.role, 'Lead')
assert.equal(lead?.related.state === 'loaded' && lead.related.value.name, 'Ada')
stop()
