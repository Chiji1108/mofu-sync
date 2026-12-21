import { render } from 'svelte/server'
import type { World } from '../../client/test/shown.ts'
import Case from './Case.svelte'

export function page({ actor, count }: World) {
  return render(Case, { props: { actor, count } }).body
}
