import type { Manifest } from '@mofu-sync/definition'

const text = (name: string) => ({ name, type: 'text' as const, nullable: false, representation: 'value' as const })
export const manifest: Manifest = {
  actor: 'workspace',
  tables: [{ name: 'tasks', key: ['id'], paged: false, columns: [text('id'), text('title'), text('state'), { name: 'votes', type: 'integer', nullable: false, representation: 'counter' }] }],
}
