// A history a reader can step through, and then carry on by hand. The
// state is a list of steps and nothing else: the model of the protocol
// (packages/model), the same one the tests run at random, is run over
// that list in this page to say what everyone holds.
import { createContext, useContext, useState } from 'react';
import { createStore, useStore } from 'zustand';
import {
  act,
  nextNote,
  nextTitle,
  scenes,
  view,
  channels,
  type DeviceView,
  type Kind,
  type MessageRow,
  type Person,
  type Scene,
  type TaskRow,
  type View,
} from '../../../../packages/model/src/scenes.ts';
import type { Step } from '../../../../packages/model/src/world.ts';
import { cn } from '@/lib/cn';

// One store for each figure on a page.
type Sim = {
  scene: Scene;
  /** The frame shown, while the reader has done nothing by hand. */
  at: number;
  /** The reader has done something by hand, and the frames no longer apply. */
  driving: boolean;
  steps: Step[];
  /** What everyone holds after those steps. */
  now: View;
  show: (frame: number) => void;
  /** Something the reader does, and then everything that can be delivered. */
  do: (steps: Step[]) => void;
};

const after = (steps: Step[]) => ({ steps, now: view(steps) });

const createSim = (scene: Scene) =>
  createStore<Sim>()((set) => ({
    scene,
    at: 0,
    driving: false,
    ...after(scene.frames[0]!.steps),
    show: (at) => set({ at, driving: false, ...after(scene.frames[at]!.steps) }),
    do: (done) =>
      set((s) => ({ driving: true, ...after([...s.steps, ...done, ...act.deliver]) })),
  }));

const SimContext = createContext<ReturnType<typeof createSim> | null>(null);

function useSim<T>(pick: (sim: Sim) => T): T {
  const store = useContext(SimContext);
  if (!store) throw new Error('not inside a figure');
  return useStore(store, pick);
}

const button =
  'rounded-md border px-2.5 py-1 text-xs font-medium transition-colors hover:bg-fd-accent disabled:opacity-40';

function Rows({ rows }: { rows: TaskRow[] }) {
  if (rows.length === 0) return <p className="text-sm text-fd-muted-foreground">no task</p>;
  return (
    <ul className="space-y-1 text-sm">
      {rows.map((row, i) => (
        <li key={i} className="flex flex-wrap items-baseline gap-x-3">
          <span className="font-medium">{row.title}</span>
          <span className="text-fd-muted-foreground">assigned to {row.assignee}</span>
          <span className="text-fd-muted-foreground">▲ {row.votes}</span>
          {row.notes.length > 0 && <span className="basis-full text-fd-muted-foreground">notes: {row.notes.join(' · ')}</span>}
        </li>
      ))}
    </ul>
  );
}

function Messages({ rows, of }: { rows: MessageRow[]; of: string }) {
  return (
    <div className="space-y-1 text-sm">
      {channels.map((channel) => {
        const here = rows.filter((row) => row.channel === channel);
        return (
          <p key={channel} className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-mono text-xs text-fd-muted-foreground">#{channel}</span>
            {here.length === 0 && <span className="text-fd-muted-foreground">nothing {of}</span>}
            {here.map((row) => (
              <span key={row.key} className="rounded bg-fd-muted px-1.5 py-0.5">
                {row.label}
                {row.reactions > 0 && ` 👍${row.reactions > 1 ? row.reactions : ''}`}
                {row.keptFrom.length > 0 && (
                  <span className="text-fd-muted-foreground"> · kept from {row.keptFrom.join(', ')}</span>
                )}
              </span>
            ))}
          </p>
        );
      })}
    </div>
  );
}

function Part({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="border-t pt-2">
      <p className="mb-1 text-xs text-fd-muted-foreground">{title}</p>
      {children}
    </div>
  );
}

function Device({ device }: { device: DeviceView }) {
  const kind: Kind = useSim((s) => s.scene.kind);
  const next = useSim((s) => s.now.next);
  const onDo = useSim((s) => s.do);
  const who: Person = device.name;
  const other: Person = who === 'Alice' ? 'Bob' : 'Alice';
  const task = device.sees[0];
  const chat = kind === 'chat' || kind === 'blocking';
  const newest = device.messages.at(-1);
  return (
    <div className="flex flex-col gap-2 rounded-lg border bg-fd-card p-3">
      <div className="flex items-baseline justify-between">
        <p className="font-semibold">{who}'s device</p>
        <p className="text-xs text-fd-muted-foreground">
          {device.online ? 'connected' : 'offline'} · cursor {device.cursor ?? 'none'}
        </p>
      </div>
      {chat ? (
        <>
          <Part title="Channels held">
            {device.holding.length === 0 ? (
              <p className="text-sm text-fd-muted-foreground">none</p>
            ) : (
              <p className="text-sm">
                {device.holding
                  .map((h) => `#${h.channel}${h.fromTheFirst ? ', from the first message' : ''}`)
                  .join(' · ')}
              </p>
            )}
          </Part>
          <Part title="The app's table">
            <Messages rows={device.messages} of="here" />
          </Part>
        </>
      ) : (
        <>
          <Part title="The app's table">
            <Rows rows={device.sees} />
          </Part>
          <Part title="Confirmed by the server">
            <Rows rows={device.confirmed} />
          </Part>
        </>
      )}
      <Part title="The log: changed here, not yet confirmed">
        {device.log.length === 0 ? (
          <p className="text-sm text-fd-muted-foreground">empty</p>
        ) : (
          <ol className="space-y-1 font-mono text-xs">
            {device.log.map((line, i) => (
              <li key={i} className="rounded bg-fd-muted px-2 py-1">
                {line}
              </li>
            ))}
          </ol>
        )}
      </Part>
      {device.told.length > 0 && (
        <Part title="The app was told">
          <ul className="space-y-1 text-sm">
            {device.told.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </Part>
      )}
      <div className="flex flex-wrap gap-1.5 border-t pt-2">
        <button
          type="button"
          className={button}
          onClick={() => onDo(device.online ? act.offline(who) : act.online(who))}
        >
          {device.online ? 'Go offline' : 'Go online'}
        </button>
        {chat &&
          channels.map((channel) => {
            const held = device.holding.find((h) => h.channel === channel);
            return (
              <span key={channel} className="contents">
                <button
                  type="button"
                  className={button}
                  onClick={() => onDo(held ? act.leave(who, channel) : act.open(who, channel))}
                >
                  {held ? 'Leave' : 'Open'} #{channel}
                </button>
                {held && !held.fromTheFirst && (
                  <button
                    type="button"
                    className={button}
                    disabled={!device.online}
                    onClick={() => onDo(act.older(who, channel))}
                  >
                    Older in #{channel}
                  </button>
                )}
                <button type="button" className={button} onClick={() => onDo(act.say(who, channel, next))}>
                  Write in #{channel}
                </button>
                {kind === 'blocking' && (
                  <button
                    type="button"
                    className={button}
                    onClick={() => onDo(act.say(who, channel, next, [other]))}
                  >
                    Write in #{channel}, kept from {other}
                  </button>
                )}
              </span>
            );
          })}
        {chat && newest && (
          <button type="button" className={button} onClick={() => onDo(act.react(who, newest.key))}>
            React to {newest.label}
          </button>
        )}
        {chat ? null : task ? (
          <>
            <button type="button" className={button} onClick={() => onDo(act.rename(who, nextTitle(task.title)))}>
              Rename
            </button>
            <button type="button" className={button} onClick={() => onDo(act.assign(who, who))}>
              Assign to me
            </button>
            <button type="button" className={button} onClick={() => onDo(act.vote(who))}>
              Vote
            </button>
            {kind === 'notes' && (
              <button
                type="button"
                className={button}
                disabled={nextNote(task.notes) === 0}
                onClick={() => onDo(act.note(who, nextNote(task.notes)))}
              >
                Write a note
              </button>
            )}
            <button type="button" className={button} onClick={() => onDo(act.remove(who))}>
              Delete
            </button>
          </>
        ) : (
          <button type="button" className={button} onClick={() => onDo(act.add(who))}>
            Add a task
          </button>
        )}
      </div>
    </div>
  );
}

export function SyncSteps({ scene: id }: { scene: string }) {
  const scene = scenes.find((s) => s.id === id);
  if (!scene) throw new Error(`no scene called ${id}`);
  const [store] = useState(() => createSim(scene));
  return (
    <SimContext value={store}>
      <Figure />
    </SimContext>
  );
}

/** The operator's two moves: a copy of the workspace, and the workspace put back to it. */
function PutBack() {
  const copy = useSim((s) => s.now.server.copy);
  const onDo = useSim((s) => s.do);
  return (
    <Part title="A copy to put it back from">
      <p className="text-sm">{copy === null ? 'none taken' : `taken at version ${copy}`}</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <button type="button" className={button} onClick={() => onDo(act.copy())}>
          Take a copy
        </button>
        <button type="button" className={button} disabled={copy === null} onClick={() => onDo(act.putBack())}>
          Put it back
        </button>
      </div>
    </Part>
  );
}

/** What the actor has handed on, and one reader of it. */
function Downstream() {
  const { waiting, reader } = useSim((s) => s.now.downstream);
  const onDo = useSim((s) => s.do);
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="flex flex-col gap-2 rounded-lg border bg-fd-card p-3">
        <p className="font-semibold">Handed on</p>
        <Part title="Waiting to be read">
          {waiting.length === 0 ? (
            <p className="text-sm text-fd-muted-foreground">nothing</p>
          ) : (
            <ul className="text-sm">
              {waiting.map((record, i) => (
                <li key={i}>{record}</li>
              ))}
            </ul>
          )}
        </Part>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className={button} onClick={() => onDo(act.handOn())}>
            Hand on
          </button>
          <button type="button" className={button} onClick={() => onDo(act.handOn(false))}>
            Hand on, and lose the answer
          </button>
        </div>
      </div>
      <div className="flex flex-col gap-2 rounded-lg border bg-fd-card p-3">
        <div className="flex items-baseline justify-between">
          <p className="font-semibold">A reader</p>
          <p className="text-xs text-fd-muted-foreground">up to version {reader.reached}</p>
        </div>
        <Part title="Its own copy of the tasks">
          <Rows rows={reader.rows} />
        </Part>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className={button} disabled={waiting.length === 0} onClick={() => onDo(act.read())}>
            Read what is waiting
          </button>
        </div>
      </div>
    </div>
  );
}

function Figure() {
  const { scene, at, driving, now, show } = useSim((s) => s);

  return (
    <div className="not-prose my-6 flex flex-col gap-3 rounded-xl border p-4">
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Steps">
        {scene.frames.map((f, i) => (
          <button
            key={f.label}
            type="button"
            role="tab"
            aria-selected={!driving && i === at}
            className={cn(
              'rounded-full px-3 py-1 text-sm transition-colors',
              !driving && i === at
                ? 'bg-fd-primary text-fd-primary-foreground'
                : 'text-fd-muted-foreground hover:bg-fd-accent',
            )}
            onClick={() => show(i)}
          >
            {i + 1}. {f.label}
          </button>
        ))}
        {driving && (
          <span className="rounded-full bg-fd-accent px-3 py-1 text-sm">Your own steps</span>
        )}
      </div>

      <p className="text-sm" aria-live="polite">
        {driving
          ? 'You are driving. After each thing you do, everything that can be delivered is.'
          : scene.frames[at]!.note}
      </p>

      <div className="rounded-lg border bg-fd-card p-3">
        <div className="mb-1 flex items-baseline justify-between">
          <p className="font-semibold">Server</p>
          <p className="text-xs text-fd-muted-foreground">
            {scene.kind === 'restore' && `epoch ${now.server.epoch} · `}version {now.server.version}
          </p>
        </div>
        {scene.kind === 'chat' || scene.kind === 'blocking' ? (
          <Messages rows={now.server.messages} of="written" />
        ) : (
          <Rows rows={now.server.rows} />
        )}
        {scene.kind === 'restore' && <PutBack />}
      </div>

      {scene.kind === 'downstream' && <Downstream />}

      <div className="grid gap-3 sm:grid-cols-2">
        {now.devices.map((device) => (
          <Device key={device.name} device={device} />
        ))}
      </div>

      <p className="text-xs text-fd-muted-foreground">
        A simulation. This is the model of the protocol running in this page, not Mofu Sync itself,
        which is not built yet.{' '}
        {now.problems.length === 0
          ? "The model's checks hold."
          : `The model's checks found: ${now.problems.join('; ')}`}
      </p>
    </div>
  );
}
