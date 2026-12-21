import { mount, unmount } from 'svelte'
import { shows } from '../../client/test/shown.ts'
import Case from './Case.svelte'

void shows((target, initial) => {
  let current = $state.raw(initial)
  const app = mount(Case, {
    target,
    props: {
      get actor() { return current.actor },
      get count() { return current.count },
    },
  })
  return { switchTo(next) { current = next }, unmount: () => unmount(app) }
})
