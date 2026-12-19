// Code for the front page, cut out of the example app's own files when
// the site is built. A piece that is no longer in its file stops the
// build, so the page cannot show code the example does not have.
import tasksTs from '../../../examples/workspace/web/src/tasks.ts?raw';
import tasksTsx from '../../../examples/workspace/web/src/Tasks.tsx?raw';
import channelSwift from '../../../examples/workspace/ios/Sources/Workspace/ChannelView.swift?raw';
import syncKt from '../../../examples/workspace/android/src/main/kotlin/Sync.kt?raw';
import entitiesKt from '../../../examples/workspace/android/src/main/kotlin/Entities.kt?raw';
import screenKt from '../../../examples/workspace/android/src/main/kotlin/ChannelScreen.kt?raw';
import mainRs from '../../../examples/workspace/desktop/src/main.rs?raw';
import schemaTs from '../../../examples/workspace/server/schema.ts?raw';

/** From the first line that has `start` to the next line that is `end` at the same indent. */
function cut(file: string, source: string, start: string, end: string): string {
  const lines = source.split('\n');
  const from = lines.findIndex((line) => line.includes(start));
  if (from < 0) throw new Error(`${file} has no line with "${start}"`);
  const indent = lines[from]!.length - lines[from]!.trimStart().length;
  const last = ' '.repeat(indent) + end;
  const to = lines.findIndex((line, i) => i > from && line === last);
  if (to < 0) throw new Error(`${file} has no "${end}" after "${start}"`);
  return lines
    .slice(from, to + 1)
    .map((line) => line.slice(indent))
    .join('\n');
}

/** The one line that has `has`, without its indent. */
function line(file: string, source: string, has: string): string {
  const found = source.split('\n').filter((l) => l.includes(has));
  if (found.length !== 1) throw new Error(`${file} has ${found.length} lines with "${has}"`);
  return found[0]!.trim();
}

/** From the first line that has `start` to the next line that is `end` whatever its indent, without the first line's indent. */
function through(file: string, source: string, start: string, end: string): string {
  const lines = source.split('\n');
  const from = lines.findIndex((l) => l.includes(start));
  const to = lines.findIndex((l, i) => i > from && l.trim() === end);
  if (from < 0 || to < 0) throw new Error(`${file} has no "${start}" followed by "${end}"`);
  const indent = lines[from]!.length - lines[from]!.trimStart().length;
  return lines.slice(from, to + 1).map((l) => l.slice(indent)).join('\n');
}

export const writes = [
  {
    language: 'TypeScript',
    planned: false,
    lang: 'ts',
    orm: 'Drizzle ORM + SQLocal',
    file: 'web/src/tasks.ts',
    code: cut('web/src/tasks.ts', tasksTs, 'export async function addTask', '}'),
    read: { file: 'web/src/Tasks.tsx', lang: 'tsx', code: line('web/src/Tasks.tsx', tasksTsx, 'useReactiveQuery(client, db.select().from(tasks)') },
  },
  {
    language: 'Swift',
    planned: true,
    lang: 'swift',
    orm: 'SQLiteData',
    file: 'ios/Sources/Workspace/ChannelView.swift',
    code: cut('ios/ChannelView.swift', channelSwift, 'func send(', '}'),
    read: { file: 'ios/Sources/Workspace/ChannelView.swift', lang: 'swift', code: cut('ios/ChannelView.swift', channelSwift, '_messages = FetchAll(', ')') },
  },
  {
    language: 'Kotlin',
    planned: true,
    lang: 'kotlin',
    orm: 'Room',
    file: 'android/src/main/kotlin/Sync.kt',
    code: cut('android/src/main/kotlin/Sync.kt', syncKt, 'suspend fun send(', '}'),
    read: {
      file: 'android/src/main/kotlin/Entities.kt',
      lang: 'kotlin',
      code: cut('android/Entities.kt', entitiesKt, '@Query("SELECT * FROM messages WHERE channelId = :channel ORDER BY', 'fun inChannel(channel: String): Flow<List<MessageEntity>>'),
    },
  },
  {
    language: 'Rust',
    planned: true,
    lang: 'rust',
    orm: 'SeaORM',
    file: 'desktop/src/main.rs',
    code: cut('desktop/src/main.rs', mainRs, 'async fn write_offline', '}'),
    read: { file: 'desktop/src/main.rs', lang: 'rust', code: through('desktop/src/main.rs', mainRs, 'let _messages = message::Entity::find()', '.await?;') },
  },
];

export const definition = {
  file: 'server/schema.ts',
  code: cut('server/schema.ts', schemaTs, 'export const tasks = synced(', '})'),
};

export const generated = [
  { language: 'TypeScript', library: 'Drizzle', file: 'sync.gen.ts' },
  { language: 'Swift', library: 'SQLiteData', file: 'Sync.gen.swift' },
  { language: 'Kotlin', library: 'Room', file: 'SyncGen.kt' },
  { language: 'Rust', library: 'SeaORM', file: 'sync_gen.rs' },
];

// How a screen shows what Mofu knows, in each framework. The three functions are the same in all four, and each package is
// tried in a browser with a component like these (`packages/*/test`). These are written for this page, and not cut from a file.
export const screens = [
  {
    framework: 'React',
    planned: false,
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
    planned: false,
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
    planned: false,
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
    planned: false,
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
  // The native clients need no package for this: the screen's own means hold a part and watch a value. Both are cut from
  // the example apps: the line that holds, and the view that shows the connection.
  {
    framework: 'SwiftUI',
    planned: true,
    lang: 'swift',
    pkg: 'No package needed: views observe the client directly',
    file: 'ios/Sources/Workspace/ChannelView.swift',
    code: `${line('ios/ChannelView.swift', channelSwift, '.task { await channel.hold() }')}\n\n${cut('ios/ChannelView.swift', channelSwift, 'struct ConnectionLine: View {', '}')}`,
  },
  {
    framework: 'Jetpack Compose',
    planned: true,
    lang: 'kotlin',
    pkg: 'No package needed: the client exposes flows',
    file: 'android/src/main/kotlin/ChannelScreen.kt',
    code: `${line('android/ChannelScreen.kt', screenKt, 'LaunchedEffect(channel) { channel.hold() }')}\n\n@Composable\n${cut('android/ChannelScreen.kt', screenKt, 'fun ConnectionLine(', '}')}`,
  },
];
