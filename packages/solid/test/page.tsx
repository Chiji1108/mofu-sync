import { render } from '@solidjs/web'
import { shows } from '../../client/test/shown.ts'
import { Case } from './Case.tsx'

void shows((target, { actor, count }) => render(() => <Case actor={actor} count={count} />, target))
