// K2's stream as it is consumed, as its pages say it answers: a subscription made by its name, a batch leased to one reader at a
// time and given again to the same one, an acknowledgement, and records given again where a lease was let go. It stands in for
// K2, which cannot run on one's own machine.

type Lease = { worker: string; records: number[] }

export class K2 {
  records: string[] = []
  private subscriptions = new Map<string, { name: string; from: number; leases: Map<string, Lease>; again: number[]; next: number }>()
  /** The paths asked for, and what the next answers are to be instead of the true ones. */
  asked: string[] = []
  failing: { path: RegExp; code: number }[] = []

  produce(...contents: (Uint8Array | string)[]) {
    for (const c of contents) this.records.push(Buffer.from(c).toString('base64'))
  }
  /** Every lease runs out. */
  expire() {
    for (const s of this.subscriptions.values()) {
      for (const lease of s.leases.values()) s.again.push(...lease.records)
      s.leases.clear()
    }
  }

  fetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const path = new URL(String(url)).pathname
    this.asked.push(path)
    const ok = (result: unknown) => Response.json({ result, success: true, errors: [], messages: [] })
    const no = (status: number, code: number, message: string) => Response.json({ result: null, success: false, errors: [{ code, message }], messages: [] }, { status })
    if ((init?.headers as Record<string, string>)?.authorization !== 'Bearer token') return no(401, 10209, 'The Authorization header is malformed or the API token is invalid')
    const failing = this.failing.findIndex((f) => f.path.test(path))
    if (failing >= 0) return no(503, this.failing.splice(failing, 1)[0]!.code, 'K2 is temporarily unavailable')
    const body = JSON.parse(String(init?.body ?? '{}'))
    if (path === '/subscriptions') {
      const start = body.start_at.type === 'earliest' ? 0 : this.records.length
      for (const [id, s] of this.subscriptions) if (s.name === body.name) return s.from === start || body.start_at.type === 'latest' ? ok({ id }) : no(422, 10201, 'A subscription with this name exists with different settings')
      const id = `s${this.subscriptions.size + 1}`
      this.subscriptions.set(id, { name: body.name, from: start, leases: new Map(), again: [], next: start })
      return ok({ id })
    }
    const [, id, what, batch, verb] = /^\/subscriptions\/([^/]+)\/(consume|batches)(?:\/([^/]+)\/(ack|nack))?$/.exec(path) ?? []
    const s = this.subscriptions.get(id!)
    if (!s) return no(404, 10215, 'The subscription does not exist')
    if (what === 'consume') {
      // Asked again while it holds a lease, a reader is given the same batch.
      let [batchId, lease] = [...s.leases].find(([, l]) => l.worker === body.worker_id) ?? []
      if (!lease) {
        const records: number[] = []
        while (records.length < body.max_records && (s.again.length > 0 || s.next < this.records.length)) records.push(s.again.length > 0 ? s.again.shift()! : s.next++)
        if (records.length === 0) return ok({ batch_id: null, leased_until_ms: null, records: [] })
        batchId = `b${Math.random().toString(36).slice(2)}`
        s.leases.set(batchId, (lease = { worker: body.worker_id, records }))
      }
      return ok({ batch_id: batchId, leased_until_ms: Date.now() + 300_000, records: lease.records.map((n) => ({ timestamp_ms: 0, content: this.records[n] })) })
    }
    const lease = s.leases.get(batch!)
    if (lease && verb === 'nack') s.again.push(...lease.records)
    s.leases.delete(batch!)
    return ok({})
  }
}
