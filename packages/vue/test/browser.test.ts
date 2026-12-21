import vue from '@vitejs/plugin-vue'
import { inBrowser } from '../../browser/test/framework.ts'

inBrowser('Vue', import.meta.dirname, [vue()])
