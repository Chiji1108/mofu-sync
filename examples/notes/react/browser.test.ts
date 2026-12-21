import sqlocal from 'sqlocal/vite'
import { inBrowser } from '../../../packages/sqlocal/test/framework.ts'

inBrowser('Notes', import.meta.dirname, [sqlocal()])
