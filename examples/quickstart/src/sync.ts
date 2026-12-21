import { db } from './db.ts'

export const everyone = db.list('everyone')
