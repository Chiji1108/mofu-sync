/** A POST carries one hello and at most one command. Each message in
 * either direction is a protobuf preceded by its length in network order. */
export const exchangeType = 'application/vnd.mofu.sync'
export const maxFrame = 32 * 1024 * 1024

export function frame(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (!bytes.length || bytes.length > maxFrame) throw new Error('invalid Mofu message length')
  const out = new Uint8Array(4 + bytes.length)
  new DataView(out.buffer).setUint32(0, bytes.length)
  out.set(bytes, 4)
  return out
}

/** Back pressure applies at message boundaries. A truncated response must
 * never make its final, incomplete difference visible. */
export async function* frames(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  const reader = body.getReader()
  const prefix = new Uint8Array(4)
  let buffer = prefix
  let filled = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      for (let offset = 0; offset < value.length;) {
        const n = Math.min(buffer.length - filled, value.length - offset)
        buffer.set(value.subarray(offset, offset + n), filled)
        offset += n
        filled += n
        if (filled !== buffer.length) continue
        if (buffer === prefix) {
          const size = new DataView(prefix.buffer).getUint32(0)
          if (!size || size > maxFrame) throw new Error('invalid Mofu message length')
          buffer = new Uint8Array(size)
        } else {
          yield buffer
          buffer = prefix
        }
        filled = 0
      }
    }
    if (buffer !== prefix || filled) throw new Error('incomplete Mofu message')
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
