import { svelte } from '@sveltejs/vite-plugin-svelte'
import { inBrowser } from '../../sqlocal/test/framework.ts'

inBrowser('Svelte', import.meta.dirname, [svelte({ configFile: false })])
