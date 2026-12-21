import solid from '@solidjs/vite-plugin'
import { inBrowser } from '../../browser/test/framework.ts'

inBrowser('Solid', import.meta.dirname, [solid()])
