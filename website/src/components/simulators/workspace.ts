// How the figures read what is observed (packages/inspection) as the
// example app: its tasks, its channels and its two people. Nothing here
// knows what was observed, the model or anything else. A device that was
// not observed is named and not drawn.
import { seen, type Notice, type Snapshot, type Table } from '../../../../packages/inspection/src/index.ts';

export type Person = 'Alice' | 'Bob';
export type TaskRow = { key: string; title: string; assignee: string; votes: number; notes: string[] };
export type MessageRow = { key: string; label: string; channel: string; reactions: number; excluded: Person[] };
export type DeviceView = {
  name: Person;
  online: boolean;
  /** The version up to which it has everything. */
  cursor: number | null;
  /** What the app's table holds: the confirmed rows with the outbox applied. */
  sees: TaskRow[];
  confirmed: TaskRow[];
  /** The channels it holds, and the messages in the app's table. */
  holding: { channel: string; fromTheFirst: boolean }[];
  messages: MessageRow[];
  outbox: string[];
  /** The keys of the tasks an operation in the outbox is for. */
  waiting: string[];
  /** What the app was told of operations whose outcome is not `applied`, each with the protocol's word for it. */
  told: Notice[];
};
export type View = {
  server: { version: number; rows: TaskRow[]; messages: MessageRow[]; epoch: number; copy: number | null };
  /** What the actor has delivered downstream and no one has read, and one reader of it. */
  downstream: { waiting: string[]; reader: { reached: number; rows: TaskRow[] } };
  devices: DeviceView[];
  /** The devices that could not be asked what they hold. */
  unseen: string[];
  /** A number no message has yet. */
  next: number;
  problems: string[];
};

const rows = (tables: Table[], name: string) => tables.find((t) => t.name === name)?.rows ?? [];
const number = (key: string) => Number(key.slice(1));

const tasks = (tables: Table[]): TaskRow[] => rows(tables, 'tasks').map((r) => ({ key: r.key, ...(r.values as Omit<TaskRow, 'key'>) }));

const messages = (tables: Table[]): MessageRow[] =>
  rows(tables, 'messages').map((r) => ({
    key: r.key,
    label: `message ${number(r.key)}`,
    channel: r.values.channel as string,
    reactions: rows(tables, 'reactions').filter((c) => c.values.message === r.key).length,
    excluded: r.values.excluded as Person[],
  }));

export function read(snapshot: Snapshot): View {
  const actor = snapshot.actors[0]!;
  const reader = snapshot.readers[0];
  const devices = snapshot.devices.flatMap((d): DeviceView[] =>
    seen(d.local)
      ? [
          {
            name: d.id as Person,
            online: d.connection === 'open',
            cursor: d.local.cursor,
            sees: tasks(d.local.tables),
            confirmed: tasks(d.local.confirmed),
            holding: d.local.holding.map((h) => ({ channel: h.partition, fromTheFirst: h.fromTheFirst })),
            messages: messages(d.local.tables),
            outbox: d.local.outbox.map((p) => p.text),
            waiting: d.local.outbox.filter((p) => p.table === 'tasks').map((p) => p.key),
            told: d.local.notices,
          },
        ]
      : [],
  );
  const server = { version: actor.version, rows: tasks(actor.tables), messages: messages(actor.tables), epoch: actor.epoch, copy: actor.copy };
  const keys = [...server.messages, ...devices.flatMap((d) => d.messages)].map((m) => number(m.key));
  return {
    server,
    downstream: {
      waiting: seen(actor.delivered) ? actor.delivered : [],
      reader: { reached: reader?.reached ?? 0, rows: reader ? tasks(reader.tables) : [] },
    },
    devices,
    unseen: snapshot.devices.filter((d) => !seen(d.local)).map((d) => d.id),
    next: Math.max(0, ...keys) + 1,
    problems: snapshot.diagnostics,
  };
}
