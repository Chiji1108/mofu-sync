import { create } from 'zustand'

// What the person is told, and has not yet dismissed. It is the app's own
// state, in memory: nothing here is a row, and nothing here is synced.
type Notices = {
  notices: { id: number; text: string }[]
  say(text: string): void
  dismiss(id: number): void
}

export const useNotices = create<Notices>((set) => ({
  notices: [],
  say: (text) => set((s) => ({ notices: [...s.notices, { id: Date.now() + Math.random(), text }] })),
  dismiss: (id) => set((s) => ({ notices: s.notices.filter((n) => n.id !== id) })),
}))

/** Tell the person something, from anywhere: a listener of Mofu's is not a component. */
export const say = (text: string) => useNotices.getState().say(text)
