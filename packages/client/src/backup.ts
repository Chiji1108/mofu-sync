/** Validate the size before touching an existing store. Work on privately
 * owned bytes so a failed open never alters or detaches the input. */
export async function backupBytes(backup: Uint8Array | Blob) {
  const bytes = backup instanceof Uint8Array ? new Uint8Array(backup) : new Uint8Array(await backup.arrayBuffer())
  if (bytes.length < 512 || new TextDecoder().decode(bytes.subarray(0, 16)) !== 'SQLite format 3\0')
    throw new Error('Expected a complete SQLite backup')
  // Reject truncated or padded files before allocating an OPFS pool. The
  // header's page count is authoritative only when both counters agree.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const pageSize = view.getUint16(16) === 1 ? 65536 : view.getUint16(16)
  const pages = view.getUint32(28)
  const current = view.getUint32(24) === view.getUint32(92)
  if (pageSize < 512 || (pageSize & (pageSize - 1)) || bytes.length % pageSize ||
      (current && pages && pages !== bytes.length / pageSize))
    throw new Error('Expected a complete SQLite backup with matching page size and length')
  // A standalone image has no WAL. Deserializing a WAL-mode header
  // otherwise fails even for a complete SQLite Online Backup.
  if (bytes[18] === 2 && bytes[19] === 2) bytes[18] = bytes[19] = 1
  if (bytes[18] !== 1 || bytes[19] !== 1) throw new Error('Unsupported SQLite file format')
  return bytes
}
