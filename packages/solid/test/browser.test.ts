import solid from '@solidjs/vite-plugin'
import { inBrowser } from '../../sqlocal/test/framework.ts'

inBrowser('Solid', import.meta.dirname, [solid()])
