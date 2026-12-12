// A history a reader can step through, and then carry on by hand. The
// state is a list of steps and nothing else: the model of the protocol
// (packages/model), the same one the tests run at random, is run over
// that list in this page to say what everyone holds.
import {
  Check,
  CircleUser,
  CloudOff,
  Laptop,
  LayoutGrid,
  LoaderCircle,
  Pencil,
  Plus,
  RotateCcw,
  Smartphone,
  Square,
  ThumbsUp,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { AnimatePresence, MotionConfig, motion, useAnimate, useReducedMotion } from 'motion/react';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { createStore, useStore } from 'zustand';
import {
  act,
  nextNote,
  nextTitle,
  scenes,
  signals,
  view,
  channels,
  type DeviceView,
  type Kind,
  type MessageRow,
  type Person,
  type Scene,
  type Signal,
  type TaskRow,
  type View,
} from '../../../../packages/model/src/scenes.ts';
import type { Step } from '../../../../packages/model/src/world.ts';
import { cn } from '@/lib/cn';

/** The same history, drawn three ways. */
export type Showing = 'app' | 'sync' | 'internals';

// One store for each figure on a page. Motion draws what the model did and
// decides nothing: the state is the steps, whether or not anything moves.
type Sim = {
  scene: Scene;
  showing: Showing;
  /** The frame shown, while the reader has done nothing by hand. */
  at: number;
  /** The reader has done something by hand, and the frames no longer apply. */
  driving: boolean;
  steps: Step[];
  /** What everyone holds after those steps. */
  now: View;
  /** What everyone held before the last move, and the messages that move read. Nothing, after a jump. */
  was: View | null;
  moved: Signal[];
  /** Counts the moves, so that what is drawn moving is drawn again. */
  tick: number;
  look: (showing: Showing) => void;
  show: (frame: number) => void;
  replay: () => void;
  /** Something the reader does, and then everything that can be delivered. */
  do: (steps: Step[]) => void;
};

const after = (steps: Step[]) => ({ steps, now: view(steps) });

/** A move from one list of steps to a longer one that starts with it. */
const move = (s: Sim, steps: Step[]) => ({
  ...after(steps),
  was: s.now,
  moved: signals(steps, s.steps.length),
  tick: s.tick + 1,
});

const createSim = (scene: Scene, showing: Showing) =>
  createStore<Sim>()((set) => ({
    scene,
    showing,
    at: 0,
    driving: false,
    ...after(scene.frames[0]!.steps),
    was: null,
    moved: [],
    tick: 0,
    look: (showing) => set({ showing }),
    show: (at) =>
      set((s) =>
        // The next frame is a move, and is drawn moving. Any other is a jump.
        !s.driving && at === s.at + 1
          ? { at, ...move(s, scene.frames[at]!.steps) }
          : { at, driving: false, ...after(scene.frames[at]!.steps), was: null, moved: [], tick: s.tick + 1 },
      ),
    replay: () => set((s) => ({ tick: s.tick + 1 })),
    do: (done) => set((s) => ({ driving: true, ...move(s, [...s.steps, ...done, ...act.deliver]) })),
  }));

const SimContext = createContext<ReturnType<typeof createSim> | null>(null);

function useSim<T>(pick: (sim: Sim) => T): T {
  const store = useContext(SimContext);
  if (!store) throw new Error('not inside a figure');
  return useStore(store, pick);
}

const button =
  'rounded-md border px-2.5 py-1 text-xs font-medium transition-colors hover:bg-fd-accent disabled:opacity-40';

const tones = {
  amber: 'rgba(245, 158, 11, 0.4)',
  green: 'rgba(34, 197, 94, 0.35)',
  red: 'rgba(239, 68, 68, 0.45)',
};

/** Lights up when `on` changes: amber for a change made here, green for one confirmed or arrived, red for one that did not hold. */
function Flash({
  on,
  tone,
  className,
  children,
}: {
  on: string;
  tone: keyof typeof tones;
  className?: string;
  children: React.ReactNode;
}) {
  const [scope, animate] = useAnimate<HTMLDivElement>();
  const last = useRef(on);
  useEffect(() => {
    if (last.current === on) return;
    last.current = on;
    void animate(scope.current, { backgroundColor: [tones[tone], 'rgba(0, 0, 0, 0)'] }, { duration: 1.4 });
  }, [on, tone, animate, scope]);
  return (
    <div ref={scope} className={cn('rounded-md', className)}>
      {children}
    </div>
  );
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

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

/** Everything a reader can do on one device. */
function Actions({ device }: { device: DeviceView }) {
  const kind: Kind = useSim((s) => s.scene.kind);
  const next = useSim((s) => s.now.next);
  const onDo = useSim((s) => s.do);
  const who: Person = device.name;
  const other: Person = who === 'Alice' ? 'Bob' : 'Alice';
  const task = device.sees[0];
  const chat = kind === 'chat' || kind === 'blocking';
  const newest = device.messages.at(-1);
  return (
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
  );
}

/** One device with everything it holds: the app's table, what is confirmed, the log. */
function Device({ device }: { device: DeviceView }) {
  const kind: Kind = useSim((s) => s.scene.kind);
  const who: Person = device.name;
  const chat = kind === 'chat' || kind === 'blocking';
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
            <Flash on={JSON.stringify(device.sees)} tone={same(device.sees, device.confirmed) ? 'green' : 'amber'}>
              <Rows rows={device.sees} />
            </Flash>
          </Part>
          <Part title="Confirmed by the server">
            <Flash on={JSON.stringify(device.confirmed)} tone="green">
              <Rows rows={device.confirmed} />
            </Flash>
          </Part>
        </>
      )}
      <Part title="The log: changed here, not yet confirmed">
        {device.log.length === 0 ? (
          <p className="text-sm text-fd-muted-foreground">empty</p>
        ) : (
          <ol className="space-y-1 font-mono text-xs">
            <AnimatePresence initial={false}>
              {device.log.map((line) => (
                <motion.li
                  key={line}
                  layout
                  initial={{ opacity: 0, x: -12, backgroundColor: tones.amber }}
                  animate={{ opacity: 1, x: 0, backgroundColor: 'rgba(0, 0, 0, 0)' }}
                  exit={{ opacity: 0, x: 12, backgroundColor: tones.green }}
                  transition={{ duration: 0.5 }}
                  className="rounded border px-2 py-1"
                >
                  {line}
                </motion.li>
              ))}
            </AnimatePresence>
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
      <Actions device={device} />
    </div>
  );
}

// ---------------------------------------------------------------- App

const icon = 'size-4 shrink-0';
const quiet =
  'inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-sm transition-colors hover:bg-fd-accent disabled:opacity-40';

/** The task as the app shows it. What is pressed is a write to the app's table, and nothing else. */
function TaskCard({ device }: { device: DeviceView }) {
  const kind: Kind = useSim((s) => s.scene.kind);
  const onDo = useSim((s) => s.do);
  const who: Person = device.name;
  const task = device.sees[0];
  // Told something by the last move: a change of this device's did not hold.
  const toldBefore = useSim((s) => s.was?.devices.find((d) => d.name === who)?.told.length);
  const refused = toldBefore !== undefined && device.told.length > toldBefore;
  return (
    <AnimatePresence mode="popLayout" initial={false}>
      {task ? (
        <motion.div
          key="task"
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.94 }}
          transition={{ duration: 0.3 }}
        >
          <Flash
            on={JSON.stringify(task) + device.told.length}
            tone={refused ? 'red' : same(device.sees, device.confirmed) ? 'green' : 'amber'}
            className="flex flex-col gap-1 rounded-xl border p-2"
          >
            <div className="flex items-start gap-1.5 px-1.5 pt-1">
              <Square className={cn(icon, 'mt-0.5 text-fd-muted-foreground')} />
              <span className="flex-1 text-sm font-medium">{task.title}</span>
            </div>
            <button type="button" className={quiet} onClick={() => onDo(act.assign(who, who))} title="Assign to me">
              <CircleUser className={cn(icon, 'text-fd-muted-foreground')} />
              {task.assignee === 'no one' ? <span className="text-fd-muted-foreground">Unassigned</span> : task.assignee}
            </button>
            <div className="flex items-center gap-1">
              <button type="button" className={quiet} onClick={() => onDo(act.vote(who))} title="Vote">
                <ThumbsUp className={cn(icon, 'text-fd-muted-foreground')} />
                <motion.span key={task.votes} initial={{ scale: 1.8 }} animate={{ scale: 1 }} className="tabular-nums">
                  {task.votes}
                </motion.span>
              </button>
              <button
                type="button"
                className={cn(quiet, 'ml-auto')}
                onClick={() => onDo(act.rename(who, nextTitle(task.title)))}
                aria-label="Rename"
                title="Rename"
              >
                <Pencil className={cn(icon, 'text-fd-muted-foreground')} />
              </button>
              <button type="button" className={quiet} onClick={() => onDo(act.remove(who))} aria-label="Delete" title="Delete">
                <Trash2 className={cn(icon, 'text-fd-muted-foreground')} />
              </button>
            </div>
            {kind === 'notes' && (
              <div className="border-t px-1.5 pt-1.5 text-sm">
                <ul>
                  <AnimatePresence initial={false}>
                    {task.notes.map((line) => (
                      <motion.li key={line} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }}>
                        {line}
                      </motion.li>
                    ))}
                  </AnimatePresence>
                </ul>
                <button
                  type="button"
                  className={cn(quiet, '-ml-1.5 text-fd-muted-foreground')}
                  disabled={nextNote(task.notes) === 0}
                  onClick={() => onDo(act.note(who, nextNote(task.notes)))}
                >
                  <Plus className={icon} /> Add a line
                </button>
              </div>
            )}
          </Flash>
        </motion.div>
      ) : (
        <motion.button
          key="none"
          type="button"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          className={cn(quiet, 'text-fd-muted-foreground')}
          onClick={() => onDo(act.add(who))}
        >
          <Plus className={icon} /> Add task
        </motion.button>
      )}
    </AnimatePresence>
  );
}

/** The channels as the app shows them. */
function Chat({ device }: { device: DeviceView }) {
  const kind: Kind = useSim((s) => s.scene.kind);
  const next = useSim((s) => s.now.next);
  const onDo = useSim((s) => s.do);
  const who: Person = device.name;
  const other: Person = who === 'Alice' ? 'Bob' : 'Alice';
  return (
    <div className="flex flex-col gap-3">
      {channels.map((channel) => {
        const held = device.holding.find((h) => h.channel === channel);
        const here = device.messages.filter((m) => m.channel === channel);
        return (
          <section key={channel} className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-semibold">#{channel}</h4>
              <button
                type="button"
                className={button}
                onClick={() => onDo(held ? act.leave(who, channel) : act.open(who, channel))}
              >
                {held ? 'Leave' : 'Open'}
              </button>
            </div>
            {held && (
              <>
                {!held.fromTheFirst && (
                  <button
                    type="button"
                    className={cn(quiet, 'self-center text-xs text-fd-muted-foreground')}
                    disabled={!device.online}
                    onClick={() => onDo(act.older(who, channel))}
                  >
                    Load older
                  </button>
                )}
                <ul className="flex flex-col gap-1">
                  <AnimatePresence initial={false}>
                    {here.map((m) => (
                      <motion.li
                        key={m.key}
                        layout
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0 }}
                        className="flex items-center gap-1 text-sm"
                      >
                        <span className="rounded-lg bg-fd-muted px-2 py-1">{m.label}</span>
                        <button type="button" className={quiet} onClick={() => onDo(act.react(who, m.key))} title="React">
                          <ThumbsUp className={cn(icon, 'text-fd-muted-foreground')} />
                          {m.reactions > 0 && (
                            <motion.span key={m.reactions} initial={{ scale: 1.8 }} animate={{ scale: 1 }}>
                              {m.reactions}
                            </motion.span>
                          )}
                        </button>
                      </motion.li>
                    ))}
                  </AnimatePresence>
                </ul>
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" className={button} onClick={() => onDo(act.say(who, channel, next))}>
                    Send a message
                  </button>
                  {kind === 'blocking' && (
                    <button type="button" className={button} onClick={() => onDo(act.say(who, channel, next, [other]))}>
                      Send, with {other} blocked
                    </button>
                  )}
                </div>
              </>
            )}
          </section>
        );
      })}
    </div>
  );
}

/** One device as its owner sees it: the app, and nothing of what is under it. */
function AppScreen({ device }: { device: DeviceView }) {
  const kind: Kind = useSim((s) => s.scene.kind);
  const onDo = useSim((s) => s.do);
  const who: Person = device.name;
  const waiting = device.log.length > 0;
  const told = device.told.at(-1);
  return (
    <div className="flex min-w-0 flex-col overflow-hidden rounded-2xl border bg-fd-card">
      <div className="flex items-center gap-2 border-b bg-fd-muted/50 px-3 py-2">
        {who === 'Alice' ? <Smartphone className={icon} /> : <Laptop className={icon} />}
        <span className="font-semibold">{who}</span>
        <button
          type="button"
          className="ml-auto inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-colors hover:bg-fd-accent"
          onClick={() => onDo(device.online ? act.offline(who) : act.online(who))}
          title={device.online ? 'Go offline' : 'Go online'}
        >
          {device.online ? <Wifi className="size-3.5 text-green-500" /> : <WifiOff className="size-3.5 text-fd-muted-foreground" />}
          {device.online ? 'Online' : 'Offline'}
        </button>
      </div>
      <div className="flex flex-1 flex-col gap-2 p-3">
        <p className="flex items-center gap-1.5 text-xs text-fd-muted-foreground">
          <LayoutGrid className="size-3.5" /> Workspace
        </p>
        {kind === 'chat' || kind === 'blocking' ? (
          <Chat device={device} />
        ) : (
          <>
            <h4 className="text-lg font-semibold">Tasks</h4>
            <TaskCard device={device} />
          </>
        )}
        <p className="mt-auto flex items-center gap-1.5 pt-2 text-xs text-fd-muted-foreground">
          {waiting && device.online && <LoaderCircle className="size-3.5 animate-spin" />}
          {waiting && !device.online && <CloudOff className="size-3.5" />}
          {!waiting && <Check className="size-3.5" />}
          {waiting ? (device.online ? 'Syncing' : 'Saved on this device') : 'Up to date'}
        </p>
        <AnimatePresence initial={false}>
          {told && (
            <motion.p
              key={device.told.length}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="rounded-md border border-red-500/40 bg-red-500/10 px-2 py-1 text-xs"
            >
              {told}
            </motion.p>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Sync

// The drawing's own measure: 400 wide, the server above, a device at each side below.
const at = {
  server: { x: 200, y: 78 },
  Alice: { x: 100, y: 204 },
  Bob: { x: 300, y: 204 },
};
/** How long one message is drawn moving, and how long before the next sets off. */
const travel = 1.1;
const apart = 0.85;

const colours: Record<Signal['kind'], string> = {
  push: '#f59e0b',
  confirmed: '#22c55e',
  changes: '#22c55e',
  refused: '#ef4444',
  hello: '#94a3b8',
  welcome: '#94a3b8',
  ask: '#94a3b8',
  rows: '#22c55e',
  said: '#a78bfa',
};

/** What a device is holding, in a line. */
const held = (device: DeviceView, chat: boolean) => {
  if (chat) return `${device.messages.length} message${device.messages.length === 1 ? '' : 's'}`;
  const task = device.sees[0];
  return task ? `${task.title} · ▲ ${task.votes}` : 'no task';
};

/** The server and the two devices, and each message of the last move drawn moving between them. */
function Wire() {
  const { now, moved, tick, scene, replay } = useSim((s) => s);
  const chat = scene.kind === 'chat' || scene.kind === 'blocking';
  // Asked for less motion, nothing travels: the list under the drawing says what was sent.
  const still = useReducedMotion();
  return (
    <div className="flex flex-col gap-2">
      <svg viewBox="0 0 400 290" className="mx-auto w-full max-w-[560px]" role="img" aria-label="The server and the two devices">
        {now.devices.map((device) => {
          const from = at[device.name];
          return (
            <motion.line
              key={device.name}
              x1={from.x}
              y1={from.y}
              x2={at.server.x + (from.x < 200 ? -30 : 30)}
              y2={at.server.y}
              className="stroke-fd-muted-foreground"
              strokeWidth={1.5}
              strokeDasharray={device.online ? '0' : '3 6'}
              animate={{ opacity: device.online ? 0.7 : 0.25 }}
            />
          );
        })}

        <rect x={110} y={14} width={180} height={64} rx={10} className="fill-fd-card stroke-amber-500/70" strokeWidth={1.5} />
        <text x={200} y={40} textAnchor="middle" className="fill-fd-foreground text-[13px] font-semibold">
          Durable Object
        </text>
        <text x={200} y={60} textAnchor="middle" className="fill-fd-muted-foreground text-[11px]">
          SQLite · version {now.server.version}
          {scene.kind === 'restore' ? ` · epoch ${now.server.epoch}` : ''}
        </text>

        {now.devices.map((device) => {
          const { x, y } = at[device.name];
          return (
            <g key={device.name}>
              <rect x={x - 92} y={y} width={184} height={74} rx={10} className="fill-fd-card stroke-fd-border" strokeWidth={1.5} />
              <text x={x} y={y + 22} textAnchor="middle" className="fill-fd-foreground text-[13px] font-semibold">
                {device.name}'s device{device.online ? '' : ' · offline'}
              </text>
              <text x={x} y={y + 42} textAnchor="middle" className="fill-fd-foreground text-[11px]">
                {held(device, chat)}
              </text>
              <text
                x={x}
                y={y + 60}
                textAnchor="middle"
                className={cn('text-[11px]', device.log.length > 0 ? 'fill-amber-500' : 'fill-fd-muted-foreground')}
              >
                {device.log.length > 0 ? `${device.log.length} not yet confirmed` : `has up to version ${device.cursor ?? 0}`}
              </text>
            </g>
          );
        })}

        {!still && moved.map((signal, i) => {
          const up = signal.to === 'server';
          const device = at[up ? (signal.from as Person) : (signal.to as Person)];
          const top = { x: at.server.x + (device.x < 200 ? -30 : 30), y: at.server.y };
          const [a, b] = up ? [device, top] : [top, device];
          const timing = { delay: i * apart, duration: travel };
          return (
            <g key={`${tick}-${i}`}>
              <motion.circle
                r={6}
                fill={colours[signal.kind]}
                initial={{ cx: a.x, cy: a.y, opacity: 0 }}
                animate={{ cx: b.x, cy: b.y, opacity: [0, 1, 1, 0] }}
                transition={{ ...timing, ease: 'easeInOut', opacity: { ...timing, times: [0, 0.1, 0.85, 1] } }}
              />
              <motion.text
                x={200}
                y={146}
                textAnchor="middle"
                fill={colours[signal.kind]}
                // Its own ground, so that it reads where it crosses a line.
                paintOrder="stroke"
                strokeWidth={5}
                className="stroke-fd-background text-[11px] font-medium"
                initial={{ opacity: 0 }}
                animate={{ opacity: [0, 1, 1, 0] }}
                transition={{ ...timing, times: [0, 0.1, 0.85, 1] }}
              >
                {up ? `${signal.from} → server` : `server → ${signal.to}`}: {signal.label}
              </motion.text>
            </g>
          );
        })}
      </svg>

      <div className="rounded-lg border bg-fd-card p-3">
        <div className="mb-1 flex items-center justify-between">
          <p className="text-xs text-fd-muted-foreground">What was sent in this step, in order</p>
          <button type="button" className={cn(button, 'inline-flex items-center gap-1')} disabled={moved.length === 0} onClick={replay}>
            <RotateCcw className="size-3" /> Replay
          </button>
        </div>
        {moved.length === 0 ? (
          <p className="text-sm text-fd-muted-foreground">Nothing was sent.</p>
        ) : (
          <ol className="space-y-0.5 text-sm">
            {moved.map((signal, i) => (
              <li key={i} className="flex items-baseline gap-2">
                <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: colours[signal.kind] }} />
                <span className="text-fd-muted-foreground">
                  {signal.to === 'server' ? `${signal.from} → server` : `server → ${signal.to}`}
                </span>
                <span>{signal.label}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

export function SyncSteps({ scene: id, view: showing = 'app' }: { scene: string; view?: Showing }) {
  const scene = scenes.find((s) => s.id === id);
  if (!scene) throw new Error(`no scene called ${id}`);
  const [store] = useState(() => createSim(scene, showing));
  return (
    <SimContext value={store}>
      {/* Whoever asked their system for less motion gets the states and none of the movement. */}
      <MotionConfig reducedMotion="user">
        <Figure />
      </MotionConfig>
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

const showings: { id: Showing; name: string; says: string }[] = [
  { id: 'app', name: 'App', says: 'what each person sees' },
  { id: 'sync', name: 'Sync', says: 'what is sent' },
  { id: 'internals', name: 'Internals', says: 'what each side holds' },
];

function Figure() {
  const { scene, at, driving, now, show, showing, look } = useSim((s) => s);
  const chat = scene.kind === 'chat' || scene.kind === 'blocking';
  const next = scene.frames[at + 1];

  return (
    <div className="not-prose my-6 flex flex-col gap-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="What is shown">
        {showings.map((v) => (
          <button
            key={v.id}
            type="button"
            role="tab"
            aria-selected={showing === v.id}
            title={v.says}
            className={cn(
              'rounded-md px-3 py-1 text-sm font-medium transition-colors',
              showing === v.id ? 'bg-fd-accent text-fd-accent-foreground' : 'text-fd-muted-foreground hover:bg-fd-accent/50',
            )}
            onClick={() => look(v.id)}
          >
            {v.name}
          </button>
        ))}
        <span className="ml-auto text-xs text-fd-muted-foreground">
          {driving ? 'Your own steps' : `Step ${at + 1} of ${scene.frames.length}`}
        </span>
      </div>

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
      </div>

      <p className="text-sm" aria-live="polite">
        {driving
          ? 'You are driving. After each thing you do, everything that can be delivered is.'
          : scene.frames[at]!.note}
      </p>

      {showing === 'sync' && <Wire />}

      {(showing === 'internals' || (showing !== 'sync' && scene.kind === 'restore')) && (
        <div className="rounded-lg border bg-fd-card p-3">
          <div className="mb-1 flex items-baseline justify-between">
            <p className="font-semibold">Server</p>
            <p className="text-xs text-fd-muted-foreground">
              {scene.kind === 'restore' && `epoch ${now.server.epoch} · `}version {now.server.version}
            </p>
          </div>
          <Flash on={JSON.stringify(chat ? now.server.messages : now.server.rows)} tone="green">
            {chat ? <Messages rows={now.server.messages} of="written" /> : <Rows rows={now.server.rows} />}
          </Flash>
          {scene.kind === 'restore' && <PutBack />}
        </div>
      )}
      {showing === 'sync' && scene.kind === 'restore' && (
        <div className="rounded-lg border bg-fd-card p-3">
          <PutBack />
        </div>
      )}

      {scene.kind === 'downstream' && <Downstream />}

      {showing === 'app' && (
        <div className="grid grid-cols-2 gap-3">
          {now.devices.map((device) => (
            <AppScreen key={device.name} device={device} />
          ))}
        </div>
      )}
      {showing === 'sync' && (
        <div className="grid gap-3 sm:grid-cols-2">
          {now.devices.map((device) => (
            <div key={device.name} className="rounded-lg border bg-fd-card p-3">
              <p className="text-sm font-semibold">{device.name}</p>
              <Actions device={device} />
            </div>
          ))}
        </div>
      )}
      {showing === 'internals' && (
        <div className="grid gap-3 sm:grid-cols-2">
          {now.devices.map((device) => (
            <Device key={device.name} device={device} />
          ))}
        </div>
      )}

      <div className="flex gap-2">
        <button type="button" className={cn(button, 'px-3 py-1.5 text-sm')} disabled={!driving && at === 0} onClick={() => show(driving ? at : at - 1)}>
          {driving ? 'Back to the steps' : 'Back'}
        </button>
        {!driving && next && (
          <button
            type="button"
            className="flex-1 rounded-md bg-fd-primary px-3 py-1.5 text-sm font-medium text-fd-primary-foreground transition-opacity hover:opacity-90"
            onClick={() => show(at + 1)}
          >
            {next.label} →
          </button>
        )}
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
