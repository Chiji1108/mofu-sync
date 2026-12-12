// Code for the front page, cut out of the example app's own files when
// the site is built. A piece that is no longer in its file stops the
// build, so the page cannot show code the example does not have.
import tasksTs from '../../../examples/workspace/web/src/tasks.ts?raw';
import channelSwift from '../../../examples/workspace/ios/Sources/Workspace/ChannelView.swift?raw';
import syncKt from '../../../examples/workspace/android/src/main/kotlin/Sync.kt?raw';
import mainRs from '../../../examples/workspace/desktop/src/main.rs?raw';
import syncTs from '../../../examples/workspace/server/sync.ts?raw';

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

export const writes = [
  {
    language: 'TypeScript',
    lang: 'ts',
    library: 'Drizzle · SQLocal',
    state: 'Proposed API. The example compiles against it.',
    file: 'web/src/tasks.ts',
    code: cut('web/src/tasks.ts', tasksTs, 'export async function addTask', '}'),
  },
  {
    language: 'Swift',
    lang: 'swift',
    library: 'SQLiteData',
    state: 'Proposed API. The example compiles against it.',
    file: 'ios/Sources/Workspace/ChannelView.swift',
    code: cut('ios/ChannelView.swift', channelSwift, 'func send(', '}'),
  },
  {
    language: 'Kotlin',
    lang: 'kotlin',
    library: 'Room',
    state: 'Proposed API. The example compiles against it.',
    file: 'android/src/main/kotlin/Sync.kt',
    code: cut('android/src/main/kotlin/Sync.kt', syncKt, 'suspend fun send(', '}'),
  },
  {
    language: 'Rust',
    lang: 'rust',
    library: 'SeaORM',
    state: 'Proposed API. The example compiles against it.',
    file: 'desktop/src/main.rs',
    code: cut('desktop/src/main.rs', mainRs, 'async fn write_offline', '}'),
  },
];

export const definition = {
  file: 'server/sync.ts',
  code: cut('server/sync.ts', syncTs, 'export const workspace = define({', '})'),
};

export const generated = [
  { language: 'TypeScript', library: 'Drizzle', file: 'sync.gen.ts' },
  { language: 'Swift', library: 'SQLiteData', file: 'Sync.gen.swift' },
  { language: 'Kotlin', library: 'Room', file: 'SyncGen.kt' },
  { language: 'Rust', library: 'SeaORM', file: 'sync_gen.rs' },
];
