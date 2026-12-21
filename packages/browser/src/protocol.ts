export type Row = Record<string, unknown>
export type Job =
  | { op: 'begin'; file: string; read: boolean }
  | { op: 'run'; query: string; args: unknown[] }
  | { op: 'reads'; query: string }
  | { op: 'commit' | 'rollback' }
  | { op: 'snapshot'; bytes: Uint8Array<ArrayBuffer> }
  | { op: 'import'; file: string; bytes: Uint8Array<ArrayBuffer> }
  | { op: 'export'; file: string }
  | { op: 'exists'; file: string }

export type Reply =
  | { ok: true; rows: Row[]; changed?: string[] | '*' }
  | { ok: false; message: string; code?: number }

export function filename(file: string) {
  if (!file || !file.isWellFormed() || /[\/\\\0]/.test(file) || file === '.' || file === '..')
    throw new Error('Use a non-empty database filename without path separators, or :memory:')
  return file
}

export async function directory(file: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(file))
  return 'mofu-sqlite-' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}
