import { dateOnly, enumeration, id, instant, integer, local, ref, schema, table, text, timeOnly } from '@mofu-sync/orm/schema'

export default schema({
  patterns: table(
    {
      id: id('PatternID'),
      label: text().min(1).max(80),
      start: timeOnly(),
      kind: enumeration('ShiftKind', ['work', 'leave'], { default: 'work' }),
    },
    { key: 'id', sync: { actor: 'account', paged: true } },
  ),
  days: table(
    {
      id: id('DayID'),
      date: dateOnly(),
      pattern: ref('patterns', { nullable: true }),
      updatedAt: instant(),
      reminder: local(timeOnly({ nullable: true })),
    },
    { key: 'id', sync: 'account', indexes: { days_by_date: ['account', 'date'], days_by_pattern: ['account', 'pattern'] } },
  ),
  patternOrder: table({ pattern: ref('patterns'), position: integer() }, { key: 'pattern', sync: 'account' }),
  repeats: table(
    { id: id('RepeatID'), pattern: ref('patterns'), first: dateOnly(), intervalDays: integer().positive() },
    { key: 'id', sync: 'account' },
  ),
  assignments: table(
    { account: text(), day: ref('days'), coworker: ref('coworkers'), role: text() },
    {
      key: ['account', 'day', 'coworker'],
      sync: 'account',
      indexes: { by_coworker: ['account', 'coworker'] },
    },
  ),
  coworkers: table({ id: id('CoworkerID'), name: text() }, { key: 'id', sync: 'account' }),
})
