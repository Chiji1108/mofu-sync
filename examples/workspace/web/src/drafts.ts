import { create } from 'zustand'

// What has been typed in each channel and not sent. It is the app's own
// state, in memory: it is kept from one channel to the next, and is not
// a row until it is sent.
type Drafts = {
  drafts: Record<string, string>
  write(channel: string, body: string): void
}

export const useDrafts = create<Drafts>((set) => ({
  drafts: {},
  write: (channel, body) => set((s) => ({ drafts: { ...s.drafts, [channel]: body } })),
}))
