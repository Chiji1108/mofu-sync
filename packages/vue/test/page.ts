import { createApp, h, shallowRef } from 'vue'
import { shows } from '../../client/test/shown.ts'
import Case from './Case.vue'

void shows((target, initial) => {
  const current = shallowRef(initial)
  const app = createApp({ render: () => h(Case, { actor: current.value.actor, count: current.value.count }) })
  app.mount(target)
  return { switchTo(next) { current.value = next }, unmount: () => app.unmount() }
})
