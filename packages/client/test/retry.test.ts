import assert from 'node:assert/strict'
import { test } from 'node:test'
import { retryDelay } from '../src/retry.ts'

test('Retry-After supports delta seconds and HTTP dates within the timer range', () => {
  for (const header of [null, '', 'bad date', '-3', '1.5', '0'])
    assert.equal(retryDelay(header, 0), 0)
  assert.equal(retryDelay(' 3 ', 0), 3000)
  assert.equal(retryDelay('Thu, 01 Jan 1970 00:00:12 GMT', 0), 12000)
  assert.equal(retryDelay('Thu, 01 Jan 1970 00:00:12 GMT', 12001), 0)
  assert.equal(retryDelay('999999999999999999999999', 0), 2_147_483_647)
})
