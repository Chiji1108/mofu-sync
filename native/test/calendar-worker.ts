// Loopback-only credential. Refuse WebSocket upgrades even on desktop.
import worker from '../../examples/calendar/worker.ts'
export { Account } from '../../examples/calendar/worker.ts'

export default {
  fetch(request: Parameters<typeof worker.fetch>[0], env: Parameters<typeof worker.fetch>[1]) {
    if (request.method !== 'POST' || request.headers.has('upgrade')) return new Response(null, { status: 405 })
    return worker.fetch(request, { ...env, DEMO_TOKEN: 'local-calendar' })
  },
}
