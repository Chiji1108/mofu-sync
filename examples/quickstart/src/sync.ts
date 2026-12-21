import { db } from './db.ts'
import { list } from './sync.gen.ts'

export const everyone = db.actor(list, 'everyone')
