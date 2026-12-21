// Code for the front page, cut out of the example app's own files when
// the site is built. A piece that is no longer in its file stops the
// build, so the page cannot show code the example does not have.
import demo from '../../../examples/notes/demo.ts?raw'
import apple from '../../../examples/notes/apple/App/NotesApp.swift?raw'
import shared from '../../../examples/notes/apple/Shared/Notebook.swift?raw'
import android from '../../../examples/notes/android/src/main/kotlin/MainActivity.kt?raw'
import rust from '../../../native/rust/tests/smoke.rs?raw'
import schema from '../../../examples/notes/mofu.schema.ts?raw'

/** From the first line that has `start` to the next line that is `end` at the same indent. */
function cut(file: string, source: string, start: string, end: string): string {
  const lines = source.split('\n')
  const from = lines.findIndex((line) => line.includes(start))
  if (from < 0) throw new Error(`${file} has no line with "${start}"`)
  const indent = lines[from]!.length - lines[from]!.trimStart().length
  const last = ' '.repeat(indent) + end
  const to = lines.findIndex((line, i) => i > from && line === last)
  if (to < 0) throw new Error(`${file} has no "${end}" after "${start}"`)
  return lines
    .slice(from, to + 1)
    .map((line) => line.slice(indent))
    .join('\n')
}

/** The one line that has `has`, without its indent. */
function line(file: string, source: string, has: string): string {
  const found = source.split('\n').filter((l) => l.includes(has))
  if (found.length !== 1) throw new Error(`${file} has ${found.length} lines with "${has}"`)
  return found[0]!.trim()
}

export const writes = [
  {
    language: 'TypeScript',
    lang: 'ts',
    orm: '@mofu-sync/orm',
    file: 'notes/demo.ts',
    code: line('demo.ts', demo, 'await local.insert('),
    read: { file: 'notes/demo.ts', lang: 'ts', code: line('demo.ts', demo, 'const live =') },
  },
  {
    language: 'Swift',
    lang: 'swift',
    orm: 'MofuSync',
    file: 'NotesApp.swift',
    code: line('NotesApp.swift', apple, 'try await db.insert('),
    read: { file: 'Notebook.swift', lang: 'swift', code: cut('Notebook.swift', shared, 'static func welcome(', '}') },
  },
  {
    language: 'Kotlin',
    lang: 'kotlin',
    orm: 'dev.mofusync',
    file: 'MainActivity.kt',
    code: line('MainActivity.kt', android, 'db.insert(Notes,'),
    read: { file: 'MainActivity.kt', lang: 'kotlin', code: line('MainActivity.kt', android, 'fun MofuDatabase.welcome()') },
  },
  {
    language: 'Rust',
    lang: 'rust',
    orm: 'mofu-sync',
    file: 'smoke.rs',
    code: line('smoke.rs', rust, 'a.insert(notes::TABLE, &row)?'),
    read: { file: 'smoke.rs', lang: 'rust', code: line('smoke.rs', rust, 'let local = a.from(notes::TABLE)') },
  },
]

export const definition = {
  file: 'notes/mofu.schema.ts',
  code: cut(
    'mofu.schema.ts',
    schema,
    'notes: table({',
    "}, { key: 'id', sync: 'notebook', indexes: { notes_by_title: ['title'] } }),",
  ),
}

export const generated = [
  { language: 'TypeScript', library: '@mofu-sync/orm', file: 'mofu.ts' },
  { language: 'Swift', library: 'MofuSync', file: 'Mofu.gen.swift' },
  { language: 'Kotlin', library: 'dev.mofusync', file: 'Mofu.kt' },
  { language: 'Rust', library: 'mofu-sync', file: 'mofu.rs' },
]

// How a screen shows what Mofu knows, in each framework. The three functions are the same in all four, and each package is
// tried in a browser with a component like these (`packages/*/test`). These are written for this page, and not cut from a file.
export const screens = [
  {
    framework: 'React',
    lang: 'tsx',
    pkg: '@mofu-sync/react',
    file: 'SyncStatus.tsx',
    code: `import { useActor, useLive } from '@mofu-sync/react'
import { sync, workspace } from './sync'

export function SyncStatus() {
  // The workspace is held, and kept up to date, while this is on screen.
  const { connection } = useActor(workspace)
  // Every sync actor that has changes this device has not sent yet.
  const unsent = useLive(sync.pending)

  return (
    <p>
      {connection}
      {unsent.length > 0 && ' · unsent changes on this device'}
    </p>
  )
}`,
  },
  {
    framework: 'Vue',
    lang: 'vue',
    pkg: '@mofu-sync/vue',
    file: 'SyncStatus.vue',
    code: `<script setup lang="ts">
import { useActor, useLive } from '@mofu-sync/vue'
import { sync, workspace } from './sync'

// The workspace is held, and kept up to date, while this is on screen.
const { connection } = useActor(workspace)
// Every sync actor that has changes this device has not sent yet.
const unsent = useLive(sync.pending)
</script>

<template>
  <p>
    {{ connection }}
    <template v-if="unsent.length > 0"> · unsent changes on this device</template>
  </p>
</template>`,
  },
  {
    framework: 'Svelte',
    lang: 'svelte',
    pkg: '@mofu-sync/svelte',
    file: 'SyncStatus.svelte',
    code: `<script lang="ts">
  import { useActor, useLive } from '@mofu-sync/svelte'
  import { sync, workspace } from './sync'

  // The workspace is held, and kept up to date, while this is on screen.
  const actor = useActor(workspace)
  // Every sync actor that has changes this device has not sent yet.
  const unsent = useLive(sync.pending)
</script>

<p>
  {actor.connection}
  {#if unsent.current.length > 0} · unsent changes on this device{/if}
</p>`,
  },
  {
    framework: 'Solid',
    lang: 'tsx',
    pkg: '@mofu-sync/solid',
    file: 'SyncStatus.tsx',
    code: `import { useActor, useLive } from '@mofu-sync/solid'
import { Show } from 'solid-js'
import { sync, workspace } from './sync'

export function SyncStatus() {
  // The workspace is held, and kept up to date, while this is on screen.
  const { connection } = useActor(workspace)
  // Every sync actor that has changes this device has not sent yet.
  const unsent = useLive(sync.pending)

  return (
    <p>
      {connection()}
      <Show when={unsent().length > 0}> · unsent changes on this device</Show>
    </p>
  )
}`,
  },
  {
    framework: 'SwiftUI',
    lang: 'swift',
    pkg: 'AsyncThrowingStream',
    file: 'NotesApp.swift',
    code: cut('NotesApp.swift', apple, 'for try await rows in query.watch()', '}'),
  },
  {
    framework: 'Android',
    lang: 'kotlin',
    pkg: 'Flow',
    file: 'MainActivity.kt',
    code: cut('MainActivity.kt', android, 'db.welcome().watch().collect', '}'),
  },
]
