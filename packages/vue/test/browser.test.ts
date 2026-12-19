import vue from '@vitejs/plugin-vue'
import { inBrowser } from '../../sqlocal/test/framework.ts'

inBrowser('Vue', import.meta.dirname, [vue()])
