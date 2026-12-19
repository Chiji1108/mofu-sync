import { createApp } from 'vue'
import { shows } from '../../client/test/shown.ts'
import Case from './Case.vue'

void shows((target, { actor, count }) => {
  const app = createApp(Case, { actor, count })
  app.mount(target)
  return () => app.unmount()
})
