import { mount, unmount } from 'svelte'
import { shows } from '../../client/test/shown.ts'
import Case from './Case.svelte'

void shows((target, { actor, count }) => {
  const app = mount(Case, { target, props: { actor, count } })
  return () => unmount(app)
})
