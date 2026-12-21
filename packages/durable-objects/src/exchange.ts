// A short-lived connection for a widget, a background refresh or a watch.
// One hello, then at most one command. Each frame has a big-endian uint32
// length. The messages inside are exactly the ones a socket carries.
import { exchangeType, frames, maxFrame } from '@mofu-sync/definition/exchange'
import { fromDevice, type encoder } from '@mofu-sync/definition/wire'
import type { Connection, Core, FromActor, FromDevice } from '@mofu-sync/server'

export { exchangeType }
const tooLarge = () => new Response(null, { status: 413 })

// Only the authenticated account can resume its own batch history, on
// either transport. Client names are allocated by untrusted devices.
export const clientOf = (identity: string, client: string) => JSON.stringify([identity, client])

export async function exchange(
  request: Request,
  identity: string,
  core: Core,
  wire: ReturnType<typeof encoder>,
  after: () => Promise<void>,
  installation?: string,
  valid: () => boolean = () => true,
): Promise<Response> {
  if (Number(request.headers.get('content-length')) > maxFrame) return tooLarge()
  const messages: FromDevice[] = []
  let size = 0
  try {
    if (request.body)
      for await (const data of frames(request.body)) {
        size += data.length + 4
        if (size > maxFrame || messages.length >= 2) return tooLarge()
        messages.push(fromDevice(data))
      }
  } catch {
    return new Response('expected length-prefixed Mofu messages', { status: 400 })
  }
  // A slow upload can outlive both its credential and the session that
  // authorized it. Check again just before the synchronous commit.
  if (!valid()) return new Response(null, { status: 401 })
  const [hello, command] = messages
  if (hello?.type !== 'hello' || (command && command.type !== 'push' && command.type !== 'ask' && command.type !== 'attach')) {
    return new Response('expected hello and an optional push, ask or attach', { status: 400 })
  }

  let controller: ReadableStreamDefaultController<Uint8Array> | undefined
  let finished = false
  let welcome: Extract<FromActor, { type: 'welcome' }> | undefined
  function finish() {
    if (finished) return
    finished = true
    core.closed(connection)
    controller?.close()
  }
  const client = clientOf(identity, hello.client)
  const connection: Connection = {
    client,
    identity,
    installation,
    place: null,
    send(message) {
      if (finished || message.type === 'said' || message.type === 'stored') return
      if (message.type === 'welcome') welcome = message
      const frame = wire.fromActor(message)
      const prefix = new Uint8Array(4)
      new DataView(prefix.buffer).setUint32(0, frame.length)
      controller!.enqueue(prefix)
      controller!.enqueue(frame)
    },
    close: finish,
  }
  // A pull of the response stream is the reader's next. The actor keeps
  // the same snapshot and applies the same timeout and budget as on a socket.
  // workerd can pull the next frame after the welcome has been drained
  // while start() still awaits an R2 grant. Do not treat this as the end
  // of the exchange until the command has had a chance to answer.
  const opened = Promise.withResolvers<void>()
  const stream = new ReadableStream<Uint8Array>({
    async start(output) {
      controller = output
      try {
        core.hello(connection, { ...hello, client })
        // The command was made on a previous visit. If the actor or the
        // membership changed, let the device take that in before it sends.
        // While a difference is in parts the device will ask again too.
        if (welcome && !welcome.fullResync && !finished && !connection.place) {
          if (command?.type === 'push') core.push(connection, command)
          if (command?.type === 'ask') core.ask(connection, command)
          if (command?.type === 'attach') await core.attach(connection, command)
        }
        if (!connection.place) finish()
        await after()
      } catch (error) {
        finished = true
        core.closed(connection)
        throw error
      } finally {
        opened.resolve()
      }
    },
    async pull() {
      await opened.promise
      if (finished) return
      try {
        if (!valid()) {
          connection.send({ type: 'refused', reason: 'unauthenticated' })
          return finish()
        }
        core.next(connection)
        if (!connection.place) finish()
        await after()
      } catch (error) {
        core.closed(connection)
        throw error
      }
    },
    cancel() {
      finished = true
      core.closed(connection)
      return after()
    },
  })
  return new Response(stream, { headers: { 'content-type': exchangeType, 'cache-control': 'no-store' } })
}
