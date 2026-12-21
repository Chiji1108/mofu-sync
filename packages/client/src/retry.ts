/** Retry-After may be a delta in seconds or an HTTP date. Ignore malformed
 * dates instead of treating a signed decimal as a year via Date.parse. */
export function retryDelay(header: string | null, now: number) {
  const value = header?.trim()
  if (!value) return 0
  const delay = /^\d+$/.test(value) ? Number(value) * 1_000
    : /^[a-z]{3}, /i.test(value) ? Date.parse(value) - now : 0
  return delay > 0 ? Math.min(delay, 2_147_483_647) : 0
}
