// A history a reader can step through, and then carry on by hand. The
// state is a list of steps and nothing else: the model of the protocol
// (packages/model), the same one the tests run at random, is run over
// that list in this page.
//
// What is drawn is not the model's state. The model is observed
// (packages/inspection): a snapshot of what everyone holds, and the
// events of the last move. The drawing reads only those, as the example
// app (./workspace.ts). What a reader presses is still a step of the
// model's: an observer does not write for the app.
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CircleUser,
  Clock,
  Database,
  FlaskConical,
  CloudOff,
  Laptop,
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
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createStore, useStore } from 'zustand';
import type { Message } from '../../../../packages/inspection/src/index.ts';
import { act, channels, events, inspect, nextNote, nextTitle, scenes, type Happened, type Kind, type Scene } from '../../../../packages/model/src/scenes.ts';
import type { Step } from '../../../../packages/model/src/world.ts';
import { cn } from '@/lib/cn';
import { read, type DeviceView, type MessageRow, type Person, type TaskRow, type View } from './workspace';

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
  /** What happened in the last move, in order. Nothing, after a jump. */
  moved: Happened[];
  /** Counts the moves, so that what is drawn moving is drawn again. */
  tick: number;
  /** Where the reader took over from, to come back to. */
  base: Step[];
  look: (showing: Showing) => void;
  show: (frame: number) => void;
  replay: () => void;
  /** The reader takes over, from what is held now; and puts back what was held then. */
  takeOver: () => void;
  reset: () => void;
  /** Something the reader does, and then everything that can be delivered. */
  do: (steps: Step[]) => void;
};

const after = (steps: Step[]) => ({ steps, now: read(inspect(steps)) });

/** A move from one list of steps to a longer one that starts with it. */
const move = (s: Sim, steps: Step[]) => ({
  ...after(steps),
  moved: events(steps, s.steps.length),
  tick: s.tick + 1,
});

const createSim = (scene: Scene, showing: Showing) =>
  createStore<Sim>()((set) => ({
    scene,
    showing,
    at: 0,
    driving: false,
    ...after(scene.frames[0]!.steps),
    moved: [],
    tick: 0,
    base: [],
    look: (showing) => set({ showing }),
    show: (at) =>
      set((s) =>
        // The next frame is a move, and is drawn moving. Any other is a jump.
        !s.driving && at === s.at + 1
          ? { at, ...move(s, scene.frames[at]!.steps) }
          : { at, driving: false, ...after(scene.frames[at]!.steps), moved: [], tick: s.tick + 1 },
      ),
    replay: () => set((s) => ({ tick: s.tick + 1 })),
    takeOver: () => set((s) => ({ driving: true, base: s.steps })),
    reset: () => set((s) => ({ ...after(s.base), moved: [], tick: s.tick + 1 })),
    do: (done) => set((s) => (s.driving ? move(s, [...s.steps, ...done, ...act.deliver]) : s)),
  }));

const SimContext = createContext<ReturnType<typeof createSim> | null>(null);

function useSim<T>(pick: (sim: Sim) => T): T {
  const store = useContext(SimContext);
  if (!store) throw new Error('not inside a figure');
  return useStore(store, pick);
}

const button =
  'rounded-md border px-2.5 py-1 text-xs font-medium transition-colors hover:bg-fd-accent disabled:opacity-40 [fieldset:disabled_&]:opacity-100 [fieldset:disabled_&]:hover:bg-transparent';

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
                {row.excluded.length > 0 && (
                  <span className="text-fd-muted-foreground"> · excludes {row.excluded.join(', ')}</span>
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
                  Write in #{channel}, excluding {other}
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

/** One device with everything it holds: the app's table, what is confirmed, the outbox. */
/** One side at a time, under the table: the server's rows, or one of a device's three things. */
function Detail() {
  const { now, scene, driving } = useSim((s) => s);
  const chat = scene.kind === 'chat' || scene.kind === 'blocking';
  const [who, setWho] = useState<Person | 'Server'>('Alice');
  const [tab, setTab] = useState<'app' | 'confirmed' | 'log'>('log');
  const device = now.devices.find((d) => d.name === who);
  // A chat's figure does not draw the confirmed rows apart from the app's.
  const tabs = [
    { id: 'app' as const, name: 'App table' },
    ...(chat ? [] : [{ id: 'confirmed' as const, name: 'Confirmed' }]),
    { id: 'log' as const, name: `Outbox${device && device.outbox.length > 0 ? ` · ${device.outbox.length}` : ''}` },
  ];
  const shown = tabs.some((t) => t.id === tab) ? tab : 'app';
  const pill = (on: boolean) =>
    cn('rounded-full px-2.5 py-1 text-xs font-medium transition-colors', on ? 'bg-fd-accent text-fd-accent-foreground' : 'text-fd-muted-foreground hover:bg-fd-accent/50');
  return (
    <div className="flex flex-col gap-2 rounded-lg border bg-fd-card p-3">
      <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Whose">
        {(['Server', ...now.devices.map((d) => d.name)] as const).map((name) => (
          <button key={name} type="button" role="tab" aria-selected={who === name} className={cn(pill(who === name), 'inline-flex items-center gap-1.5')} onClick={() => setWho(name)}>
            {name !== 'Server' && <Face who={name} />}
            {name}
          </button>
        ))}
        <p className="ml-auto text-xs text-fd-muted-foreground">
          {device ? `${device.online ? 'connected' : 'offline'} · cursor ${device.cursor ?? 'none'}` : `version ${now.server.version}`}
        </p>
      </div>
      {!device && (chat ? <Messages rows={now.server.messages} of="written" /> : <Rows rows={now.server.rows} />)}
      {device && (
        <>
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="What of it">
            {tabs.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={shown === t.id} className={pill(shown === t.id)} onClick={() => setTab(t.id)}>
                {t.name}
              </button>
            ))}
          </div>
          {shown === 'app' &&
            (chat ? (
              <>
                <p className="text-sm">
                  <span className="text-fd-muted-foreground">Channels held: </span>
                  {device.holding.map((h) => `#${h.channel}${h.fromTheFirst ? ', from the first message' : ''}`).join(' · ') || 'none'}
                </p>
                <Messages rows={device.messages} of="here" />
              </>
            ) : (
              <Flash on={JSON.stringify(device.sees)} tone={same(device.sees, device.confirmed) ? 'green' : 'amber'}>
                <Rows rows={device.sees} />
              </Flash>
            ))}
          {shown === 'confirmed' && (
            <Flash on={JSON.stringify(device.confirmed)} tone="green">
              <Rows rows={device.confirmed} />
            </Flash>
          )}
          {shown === 'log' &&
            (device.outbox.length === 0 ? (
              <p className="text-sm text-fd-muted-foreground">The outbox is empty.</p>
            ) : (
              <ol className="space-y-1 font-mono text-xs">
                <AnimatePresence initial={false}>
                  {device.outbox.map((line) => (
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
            ))}
          {device.told.length > 0 && (
            <Part title="The app was told">
              <ul className="space-y-1 text-sm">
                {device.told.map((notice, i) => (
                  <li key={i} className="flex flex-wrap items-baseline gap-x-2">
                    {/* The protocol's word for the outcome. Removed is not known to have failed, so it is not red. */}
                    <code className={cn('rounded px-1 text-xs', notice.outcome === 'removed' ? 'bg-fd-muted text-fd-muted-foreground' : 'bg-red-500/10 text-red-500')}>
                      {notice.outcome}
                    </code>
                    {notice.text}
                  </li>
                ))}
              </ul>
            </Part>
          )}
          {/* Off in the walkthrough, and what is shown can still be read. */}
          {driving && <Actions device={device} />}
        </>
      )}
    </div>
  );
}

const faces: Record<Person, string> = { Alice: 'bg-violet-500', Bob: 'bg-sky-500' };

/** Who someone is, at a glance. */
function Face({ who }: { who: Person }) {
  return (
    <span
      aria-hidden
      className={cn('inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold text-white', faces[who])}
    >
      {who[0]}
    </span>
  );
}

const icon = 'size-4 shrink-0';
const quiet =
  'inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-sm transition-colors hover:bg-fd-accent disabled:opacity-40 [fieldset:disabled_&]:opacity-100 [fieldset:disabled_&]:hover:bg-transparent';

/** The task as the app shows it. What is pressed is a write to the app's table, and nothing else. */
function TaskCard({ device }: { device: DeviceView }) {
  const kind: Kind = useSim((s) => s.scene.kind);
  const onDo = useSim((s) => s.do);
  const who: Person = device.name;
  const task = device.sees[0];
  // Something was told by the last move: an operation of this device's was not applied, or its outcome is not known.
  const refused = useSim((s) => s.moved.some((e) => e.kind === 'told' && e.device === who));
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
            className="-mx-1.5 flex flex-col px-1.5 py-1"
          >
            <div className="flex items-start gap-1.5">
              <Square className={cn(icon, 'mt-0.5 text-fd-muted-foreground')} />
              <span className="flex-1 text-sm font-medium">{task.title}</span>
              <AnimatePresence initial={false}>
                {device.waiting.includes(task.key) && (
                  <motion.span
                    key="pending"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="inline-flex shrink-0 items-center gap-1 text-xs text-amber-500"
                  >
                    <Clock className="size-3" /> {device.online ? 'Syncing' : 'Saved locally'}
                  </motion.span>
                )}
              </AnimatePresence>
            </div>
            <div className="-ml-1.5 flex flex-wrap items-center">
              <button type="button" className={quiet} onClick={() => onDo(act.assign(who, who))} title="Assign to me">
                {task.assignee === 'no one' ? (
                  <>
                    <CircleUser className={cn(icon, 'text-fd-muted-foreground')} />
                    <span className="text-fd-muted-foreground">Unassigned</span>
                  </>
                ) : (
                  <>
                    <Face who={task.assignee as Person} />
                    {task.assignee}
                  </>
                )}
              </button>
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
              <div className="pl-5.5 text-sm">
                <ul className="text-fd-muted-foreground">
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
          className={cn(quiet, '-ml-1.5 text-fd-muted-foreground')}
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
  const waiting = device.outbox.length > 0;
  const told = device.told.at(-1);
  return (
    <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-fd-card">
      <div className="flex items-center gap-1.5 border-b bg-fd-muted/50 px-2.5 py-1.5">
        <Face who={who} />
        <span className="text-sm font-semibold">{who}</span>
        {who === 'Alice' ? (
          <Smartphone className="size-3.5 text-fd-muted-foreground" aria-label="a phone" />
        ) : (
          <Laptop className="size-3.5 text-fd-muted-foreground" aria-label="a laptop" />
        )}
        <button
          type="button"
          className="ml-auto rounded-md p-1 transition-colors hover:bg-fd-accent"
          onClick={() => onDo(device.online ? act.offline(who) : act.online(who))}
          aria-label={device.online ? 'Online. Go offline' : 'Offline. Go online'}
          title={device.online ? 'Online. Go offline' : 'Offline. Go online'}
        >
          {device.online ? <Wifi className="size-4 text-green-500" /> : <WifiOff className="size-4 text-fd-muted-foreground" />}
        </button>
      </div>
      <div className="flex flex-1 flex-col gap-1 p-2.5">
        {kind === 'chat' || kind === 'blocking' ? (
          <Chat device={device} />
        ) : (
          <>
            <h4 className="text-base font-semibold">Tasks</h4>
            <TaskCard device={device} />
          </>
        )}
        <p className="mt-auto flex items-center gap-1.5 border-t pt-2 text-xs text-fd-muted-foreground">
          {waiting && device.online && <LoaderCircle className="size-3.5 animate-spin text-amber-500" />}
          {waiting && !device.online && <CloudOff className="size-3.5 text-amber-500" />}
          {!waiting && <Check className="size-3.5 text-green-500" />}
          {waiting ? (device.online ? 'Syncing' : 'Saved on this device') : 'Up to date'}
        </p>
        <AnimatePresence initial={false}>
          {told && (
            <motion.p
              key={device.told.length}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className={cn('rounded-md border px-2 py-1 text-xs', told.outcome === 'removed' ? 'border-fd-border bg-fd-muted' : 'border-red-500/40 bg-red-500/10')}
            >
              {told.text}
            </motion.p>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Sync

// The drawing's own measure: 400 wide, the server above, a device at each side below.
// Where things are in the drawing. One line leaves the server and turns to each device.
const at = {
  server: { x: 200, y: 86 },
  Alice: { x: 100, y: 158 },
  Bob: { x: 300, y: 158 },
};
const turn = 112;
const round = 8;
/** The line from the server down to a device, with its corners rounded. */
const line = (x: number) => {
  const out = x < at.server.x ? -1 : 1;
  return `M${at.server.x} ${at.server.y} V${turn - round} Q${at.server.x} ${turn} ${at.server.x + out * round} ${turn} H${x - out * round} Q${x} ${turn} ${x} ${turn + round} V${at.Alice.y}`;
};
/** The same way as points, server first, and how far along each is, for what travels it. */
const way = (x: number) => {
  const points = [at.server, { x: at.server.x, y: turn }, { x, y: turn }, { x, y: at.Alice.y }];
  const lengths = [turn - at.server.y, Math.abs(x - at.server.x), at.Alice.y - turn];
  const whole = lengths.reduce((a, b) => a + b);
  return { points, times: [0, lengths[0]! / whole, (lengths[0]! + lengths[1]!) / whole, 1] };
};
const fills: Record<Person, string> = { Alice: 'fill-violet-500', Bob: 'fill-sky-500' };
/** How long one message is drawn moving, and how long is stayed on what happened where no message is. */
const travel = 1.1;
const stay = 0.8;

/** A message in a word or two, to travel with it along the line. What it says in full is in the list. */
const short: Record<Message, string> = {
  push: 'change',
  confirmed: 'saved',
  changes: 'changes',
  refused: 'not saved',
  hello: 'hello',
  welcome: 'welcome',
  ask: 'ask',
  rows: 'rows',
  said: 'said',
};

/** Where an event happened, where it is not on a line. */
const where = (e: Happened) => (e.kind === 'applied' ? 'server' : e.kind === 'message' ? undefined : (e.device as Person));

/** A line of what a box holds. Lit when what it says changes, so that the eye is taken to it. */
function Line({ x, y, lit, className, children }: { x: number; y: number; lit: string; className: string; children: string }) {
  return (
    <g>
      <AnimatePresence initial={false}>
        <motion.rect
          key={children}
          x={x - 84}
          y={y - 12}
          width={168}
          height={17}
          rx={5}
          fill={lit}
          initial={{ opacity: 0.4 }}
          animate={{ opacity: 0 }}
          transition={{ duration: 1.6 }}
        />
      </AnimatePresence>
      <text x={x} y={y} textAnchor="middle" className={className}>
        {children}
      </text>
    </g>
  );
}

const colours: Record<Message, string> = {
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
/** An event as a line of the list: who, what, and its colour. What is not a message is grey, but a write and a refusal. */
const said = (e: Happened): { who: string; what: string; colour: string } => {
  switch (e.kind) {
    case 'message':
      return { who: `${e.from} → ${e.to}`, what: e.text, colour: colours[e.what] };
    case 'wrote':
      return { who: e.device, what: `wrote: ${e.text}`, colour: '#f59e0b' };
    case 'applied':
      return { who: e.actor, what: `applied · version ${e.version}`, colour: '#94a3b8' };
    case 'connected':
      return { who: e.device, what: 'connected', colour: '#94a3b8' };
    case 'disconnected':
      return { who: e.device, what: 'disconnected', colour: '#94a3b8' };
    case 'told':
      return { who: e.device, what: `app notified (${e.outcome}): ${e.text}`, colour: e.outcome === 'removed' ? '#9ca3af' : '#ef4444' };
  }
};

const held = (rows: TaskRow[], messages: MessageRow[], chat: boolean) => {
  if (chat) return `${messages.length} message${messages.length === 1 ? '' : 's'}`;
  const task = rows[0];
  return task ? `${task.title} · ▲ ${task.votes}` : 'no task';
};

/**
 * The server and the two devices, and the last move played one event at a time: a message is drawn along its line and
 * what it changes changes when it arrives, and what was done where no message is lights the box it was done in. What
 * each box holds at each moment is what the model says of the steps up to it.
 */
function Wire() {
  const { now, steps, moved, tick, scene, replay } = useSim((s) => s);
  const chat = scene.kind === 'chat' || scene.kind === 'blocking';
  // Asked for less motion, nothing is played: the boxes hold what they hold at the end, and the list says what happened.
  const still = useReducedMotion();
  /**
   * How many of the events have been played: the one with this number is the one being played. It is of one move, and
   * each move is played from its start. The drawing stays as it is between moves, so that what the first event changes
   * is seen to change.
   */
  const start = still ? moved.length : 0;
  const [played, setPlayed] = useState({ tick, done: start });
  const done = played.tick === tick ? played.done : start;
  const setDone = (done: number) => setPlayed({ tick, done });
  const playing = moved[done];
  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => setPlayed({ tick, done: done + 1 }), (playing.kind === 'message' ? travel : stay) * 1000);
    return () => clearTimeout(timer);
  }, [tick, done, playing]);

  // A message on its way has changed nothing where it is going: what is held is what was held before it is read.
  const at_ = playing ? (playing.kind === 'message' ? playing.after - 1 : playing.after) : steps.length;
  const view = useMemo(() => (at_ === steps.length ? now : read(inspect(steps.slice(0, at_)))), [now, steps, at_]);
  const here = playing && where(playing);
  const glow = playing?.kind === 'told' ? '#ef4444' : playing?.kind === 'applied' ? '#22c55e' : '#f59e0b';

  return (
    <div className="flex flex-col gap-2">
      <svg viewBox="0 0 400 240" className="mx-auto w-full max-w-[560px]" role="img" aria-label="The server and the two devices">
        {view.devices.map((device) => (
          <g key={device.name}>
            <motion.path
              d={line(at[device.name].x)}
              fill="none"
              className="stroke-fd-muted-foreground"
              strokeWidth={1.5}
              strokeLinecap="round"
              strokeDasharray={device.online ? '0' : '3 6'}
              animate={{ opacity: device.online ? 0.7 : 0.3 }}
            />
            {/* Said on the line itself, where the line is cut. */}
            <motion.g initial={false} animate={{ opacity: device.online ? 0 : 1 }}>
              <rect x={(at[device.name].x + at.server.x) / 2 - 24} y={turn - 9} width={48} height={18} rx={9} className="fill-fd-card stroke-fd-border" />
              <text x={(at[device.name].x + at.server.x) / 2} y={turn + 3.5} textAnchor="middle" className="fill-fd-muted-foreground text-[10px] font-medium">
                Offline
              </text>
            </motion.g>
          </g>
        ))}

        <rect x={104} y={4} width={192} height={82} rx={12} className="fill-fd-card stroke-amber-500/70" strokeWidth={1.5} />
        <Database x={121} y={15} width={18} height={18} className="text-amber-500" aria-hidden />
        <text x={146} y={29} className="fill-fd-foreground text-[13px] font-semibold">
          Durable Object
        </text>
        <Line x={200} y={52} lit="#22c55e" className="fill-fd-foreground text-[11px]">
          {held(view.server.rows, view.server.messages, chat)}
        </Line>
        <Line x={200} y={70} lit="#22c55e" className="fill-fd-muted-foreground text-[11px]">
          {`SQLite · version ${view.server.version}`}
        </Line>

        {view.devices.map((device) => {
          const { x, y } = at[device.name];
          const pending = device.outbox.length;
          const level = device.cursor === view.server.version;
          const differs = !chat && !same(device.sees, view.server.rows);
          return (
            <g key={device.name}>
              <rect
                x={x - 92}
                y={y}
                width={184}
                height={76}
                rx={12}
                className={cn('fill-fd-card', pending > 0 ? 'stroke-amber-500/70' : 'stroke-fd-border')}
                strokeWidth={1.5}
              />
              <circle cx={x - 70} cy={y + 20} r={9} className={fills[device.name]} />
              <text x={x - 70} y={y + 23.5} textAnchor="middle" className="fill-white text-[10px] font-semibold">
                {device.name[0]}
              </text>
              <text x={x - 55} y={y + 24.5} className="fill-fd-foreground text-[13px] font-semibold">
                {device.name}
              </text>
              {/* Amber where it is not what the server holds. */}
              <Line x={x} y={y + 46} lit={differs ? '#f59e0b' : '#22c55e'} className={cn('text-[11px]', differs ? 'fill-amber-500' : 'fill-fd-foreground')}>
                {held(device.sees, device.messages, chat)}
              </Line>
              <Line
                x={x}
                y={y + 64}
                lit={pending > 0 ? '#f59e0b' : level ? '#22c55e' : '#94a3b8'}
                className={cn('text-[11px]', pending > 0 ? 'fill-amber-500' : level ? 'fill-green-500' : 'fill-fd-muted-foreground')}
              >
                {`Cursor ${device.cursor ?? 'none'} · ${pending > 0 ? `Pending ${pending}` : level ? 'Up to date' : 'Nothing pending'}`}
              </Line>
            </g>
          );
        })}

        {/* What was done where no message is: the box it was done in. */}
        {here && (
          <motion.rect
            key={`${tick}-${done}`}
            x={here === 'server' ? 104 : at[here].x - 92}
            y={here === 'server' ? 4 : at[here].y}
            width={here === 'server' ? 192 : 184}
            height={here === 'server' ? 82 : 76}
            rx={12}
            fill="none"
            stroke={glow}
            initial={{ opacity: 1, strokeWidth: 5 }}
            animate={{ opacity: 0, strokeWidth: 1.5 }}
            transition={{ duration: stay }}
          />
        )}

        {playing?.kind === 'message' &&
          (() => {
            const up = playing.to === 'server';
            const who = (up ? playing.from : playing.to) as Person;
            const { points, times } = way(at[who].x);
            // Up the line is the same way, from its other end.
            const along = up ? [...points].reverse() : points;
            const when = up ? times.map((t) => 1 - t).reverse() : times;
            // Its word is on the outer side of the line, clear of the other device's.
            const left = who === 'Alice';
            return (
              <motion.g
                key={`${tick}-${done}`}
                initial={{ x: along[0]!.x, y: along[0]!.y, opacity: 0 }}
                animate={{ x: along.map((p) => p.x), y: along.map((p) => p.y), opacity: [0, 1, 1, 0] }}
                transition={{ duration: travel, ease: 'linear', times: when, opacity: { duration: travel, times: [0, 0.1, 0.9, 1] } }}
              >
                <circle r={6} fill={colours[playing.what]} />
                <text
                  x={left ? -11 : 11}
                  y={4}
                  textAnchor={left ? 'end' : 'start'}
                  fill={colours[playing.what]}
                  // Its own ground, so that it reads where it crosses a line.
                  paintOrder="stroke"
                  strokeWidth={5}
                  className="stroke-fd-background text-[11px] font-semibold"
                >
                  {short[playing.what]}
                </text>
              </motion.g>
            );
          })()}
      </svg>

      <div className="rounded-lg border bg-fd-card p-3">
        <div className="mb-1 flex items-center justify-between">
          <p className="text-xs text-fd-muted-foreground">Events in this step</p>
          <button type="button" className={cn(button, 'inline-flex items-center gap-1')} disabled={moved.length === 0} onClick={replay}>
            <RotateCcw className="size-3" /> Replay
          </button>
        </div>
        {moved.length === 0 ? (
          <p className="text-sm text-fd-muted-foreground">Nothing happened.</p>
        ) : (
          <ol className="text-sm">
            {moved.map((event, i) => {
              const line = said(event);
              return (
                <li key={i}>
                  {/* Chosen, it is played again from where it began, and the rest plays on from there. */}
                  <button
                    type="button"
                    onClick={() => setDone(i)}
                    aria-current={i === done ? 'step' : undefined}
                    className={cn(
                      'flex w-full items-baseline gap-2 rounded-md px-1.5 py-0.5 text-left transition-[opacity,background-color] hover:bg-fd-accent',
                      i === done && 'bg-fd-accent font-medium',
                      i > done && 'opacity-40',
                    )}
                  >
                    <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: line.colour }} />
                    <span className="shrink-0 text-fd-muted-foreground">{line.who}</span>
                    <span>{line.what}</span>
                  </button>
                </li>
              );
            })}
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

/** What the actor has delivered downstream, and a projection that reads it. */
function Downstream() {
  const { waiting, reader } = useSim((s) => s.now.downstream);
  const onDo = useSim((s) => s.do);
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="flex flex-col gap-2 rounded-lg border bg-fd-card p-3">
        <p className="font-semibold">Delivered downstream</p>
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
          <button type="button" className={button} onClick={() => onDo(act.deliverDownstream())}>
            Deliver downstream
          </button>
          <button type="button" className={button} onClick={() => onDo(act.deliverDownstream(false))}>
            Deliver, and lose the answer
          </button>
          <button type="button" className={button} onClick={() => onDo(act.tellAgain())}>
            Ask for everything again
          </button>
        </div>
      </div>
      <div className="flex flex-col gap-2 rounded-lg border bg-fd-card p-3">
        <div className="flex items-baseline justify-between">
          <p className="font-semibold">A projection</p>
          <p className="text-xs text-fd-muted-foreground">heard of version {reader.reached}</p>
        </div>
        <Part title="Its own copy of the tasks">
          <Rows rows={reader.rows} />
        </Part>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className={button} disabled={waiting.length === 0} onClick={() => onDo(act.read())}>
            Read what is waiting
          </button>
          <button type="button" className={button} disabled={waiting.length < 2} onClick={() => onDo(act.read(false))}>
            Read it out of order
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Internals

/** What the server and each device hold, side by side. A device's cell is amber where it is not what the server holds. */
function Compare() {
  const { now, scene } = useSim((s) => s);
  const chat = scene.kind === 'chat' || scene.kind === 'blocking';
  const task = (rows: TaskRow[]) => rows[0];
  const lines: { name: string; server: string; of: (device: DeviceView) => string; plain?: boolean }[] = chat
    ? [
        { name: 'Messages', server: String(now.server.messages.length), of: (d) => String(d.messages.length), plain: true },
        { name: 'Channels held', server: 'all', of: (d) => d.holding.map((h) => `#${h.channel}`).join(', ') || 'none', plain: true },
      ]
    : [
        { name: 'Title', server: task(now.server.rows)?.title ?? '—', of: (d) => task(d.sees)?.title ?? '—' },
        { name: 'Assignee', server: task(now.server.rows)?.assignee ?? '—', of: (d) => task(d.sees)?.assignee ?? '—' },
        { name: 'Votes', server: String(task(now.server.rows)?.votes ?? '—'), of: (d) => String(task(d.sees)?.votes ?? '—') },
        ...(scene.kind === 'notes'
          ? [{ name: 'Notes', server: task(now.server.rows)?.notes.join(', ') || '—', of: (d: DeviceView) => task(d.sees)?.notes.join(', ') || '—' }]
          : []),
      ];
  const cell = 'px-2 py-1 align-top';
  return (
    <div className="overflow-x-auto rounded-lg border bg-fd-card">
      <table className="w-full text-left text-xs">
        <thead className="border-b text-fd-muted-foreground">
          <tr>
            <th className={cn(cell, 'font-normal')} />
            <th className={cn(cell, 'font-medium')}>Server</th>
            {now.devices.map((d) => (
              <th key={d.name} className={cn(cell, 'font-medium')}>
                <span className="inline-flex items-center gap-1">
                  <Face who={d.name} /> {d.name}
                  {!d.online && <WifiOff className="size-3" aria-label="offline" />}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="font-mono">
          {lines.map((line) => (
            <tr key={line.name} className="border-b last:border-0">
              <th className={cn(cell, 'font-sans font-normal text-fd-muted-foreground')}>{line.name}</th>
              <td className={cell}>
                <Flash on={line.server} tone="green">
                  {line.server}
                </Flash>
              </td>
              {now.devices.map((d) => {
                const value = line.of(d);
                const apart = !line.plain && value !== line.server;
                return (
                  <td key={d.name} className={cn(cell, apart && 'text-amber-500')}>
                    <Flash on={value} tone={apart ? 'amber' : 'green'}>
                      {value}
                    </Flash>
                  </td>
                );
              })}
            </tr>
          ))}
          <tr className="border-b">
            <th className={cn(cell, 'font-sans font-normal text-fd-muted-foreground')}>Version</th>
            <td className={cell}>{now.server.version}</td>
            {now.devices.map((d) => (
              <td key={d.name} className={cell}>
                {d.cursor ?? '—'}
              </td>
            ))}
          </tr>
          <tr>
            <th className={cn(cell, 'font-sans font-normal text-fd-muted-foreground')}>Pending</th>
            <td className={cell}>—</td>
            {now.devices.map((d) => (
              <td key={d.name} className={cn(cell, d.outbox.length > 0 && 'text-amber-500')}>
                {d.outbox.length}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

const showings: { id: Showing; name: string; says: string }[] = [
  { id: 'app', name: 'App', says: 'what each person sees' },
  { id: 'sync', name: 'Sync', says: 'what is sent' },
  { id: 'internals', name: 'Internals', says: 'what each side holds' },
];

/** One meaning for each colour, in every view. */
const legend = [
  { name: 'Confirmed', dot: 'bg-green-500' },
  { name: 'Pending', dot: 'bg-amber-500' },
  { name: 'Not applied', dot: 'bg-red-500' },
  { name: 'Outcome unknown', dot: 'border border-fd-muted-foreground' },
  { name: 'Offline', dot: 'bg-fd-muted-foreground' },
];

function Figure() {
  const { scene, at, driving, now, show, showing, look, takeOver, reset } = useSim((s) => s);
  const chat = scene.kind === 'chat' || scene.kind === 'blocking';
  const frame = scene.frames[at]!;
  const next = scene.frames[at + 1];

  return (
    <div className="not-prose my-6 flex flex-col gap-3 rounded-xl border p-3 sm:p-4">
      <div className="flex items-center gap-1" role="tablist" aria-label="What is shown">
        {showings.map((v) => (
          <button
            key={v.id}
            type="button"
            role="tab"
            aria-selected={showing === v.id}
            title={v.says}
            className={cn(
              'rounded-full px-3 py-1 text-sm font-medium transition-colors',
              showing === v.id ? 'bg-fd-accent text-fd-accent-foreground' : 'text-fd-muted-foreground hover:bg-fd-accent/50',
            )}
            onClick={() => look(v.id)}
          >
            {v.name}
          </button>
        ))}
        {driving && (
          <button
            type="button"
            className="ml-auto rounded-md p-1.5 text-fd-muted-foreground transition-colors hover:bg-fd-accent"
            onClick={reset}
            aria-label="Start over from where you took over"
            title="Start over from where you took over"
          >
            <RotateCcw className="size-4" />
          </button>
        )}
      </div>

      {/* Where the walkthrough is. One bar for each step; a reader who has taken over is past it. */}
      <div className="flex gap-1" role="tablist" aria-label="Steps">
        {scene.frames.map((f, i) => (
          <button
            key={f.label}
            type="button"
            role="tab"
            aria-selected={!driving && i === at}
            aria-label={`Step ${i + 1}: ${f.label}`}
            title={`${i + 1}. ${f.label}`}
            className="group flex-1 py-1.5"
            onClick={() => show(i)}
          >
            <span
              className={cn(
                'block h-1 rounded-full transition-colors group-hover:bg-fd-muted-foreground',
                driving ? 'bg-fd-muted' : i === at ? 'bg-amber-500' : i < at ? 'bg-amber-500/40' : 'bg-fd-muted',
              )}
            />
          </button>
        ))}
      </div>

      <div aria-live="polite">
        <div className="flex items-baseline justify-between gap-2">
          <p className="flex items-center gap-1.5 text-sm font-semibold">
            {driving && <FlaskConical className="size-4 text-amber-500" aria-hidden />}
            {driving ? 'Playground' : frame.label}
          </p>
          <p className="shrink-0 text-xs tabular-nums text-fd-muted-foreground">
            {driving ? 'Your own steps' : `${at + 1} / ${scene.frames.length}`}
          </p>
        </div>
        {/* Room for two lines, so that a longer note does not move what is under it. */}
        <p className="min-h-15 text-sm text-fd-muted-foreground sm:min-h-10">
          {driving ? 'Press any control. After each action, every message that can be delivered is delivered.' : frame.note}
        </p>
      </div>

      {driving ? (
        <div className="flex gap-2">
          <button type="button" className={cn(button, 'inline-flex flex-1 items-center justify-center gap-1.5 px-3 py-1.5 text-sm')} onClick={() => show(at)}>
            <ArrowLeft className="size-4" /> Back to the walkthrough
          </button>
        </div>
      ) : (
        <div className="flex gap-2">
          <button
            type="button"
            className={cn(button, 'px-2.5 py-1.5')}
            disabled={at === 0}
            onClick={() => show(at - 1)}
            aria-label="Back"
            title="Back"
          >
            <ArrowLeft className="size-4" />
          </button>
          {next && (
            <button
              type="button"
              className="inline-flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md bg-fd-primary px-3 py-1.5 text-sm font-medium text-fd-primary-foreground transition-opacity hover:opacity-90"
              onClick={() => show(at + 1)}
            >
              <span className="truncate">{next.label}</span> <ArrowRight className="size-4 shrink-0" />
            </button>
          )}
          <button
            type="button"
            className={cn(button, 'inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-sm', !next && 'flex-1')}
            onClick={takeOver}
          >
            <FlaskConical className="size-4" />
            {/* Its words where there is room for them, and always its name. */}
            <span className={cn(next && 'max-sm:sr-only')}>Try it yourself</span>
          </button>
        </div>
      )}

      {/* Everything that steps is above this line, and does not move when what is under it changes height. */}
      <motion.div key={showing} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.2 }} className="flex flex-col gap-3 border-t pt-3">
        {showing === 'sync' && <Wire />}
        {showing === 'internals' && <Compare />}

        {scene.kind === 'downstream' && (
          <fieldset disabled={!driving} className="contents">
            <Downstream />
          </fieldset>
        )}

        {/* In the walkthrough nothing on a device can be pressed: the steps are the script's.
            A disabled fieldset turns the buttons off and leaves what is shown to be read. */}
        {showing === 'app' && (
          <fieldset disabled={!driving} className="contents">
            <div className="grid grid-cols-2 gap-2 sm:gap-3">
              {now.devices.map((device) => (
                <AppScreen key={device.name} device={device} />
              ))}
            </div>
          </fieldset>
        )}
        {showing === 'sync' && driving && (
          <div className="grid gap-3 sm:grid-cols-2">
            {now.devices.map((device) => (
              <div key={device.name} className="rounded-lg border bg-fd-card p-3">
                <p className="flex items-center gap-1.5 text-sm font-semibold">
                  <Face who={device.name} /> {device.name}
                </p>
                <Actions device={device} />
              </div>
            ))}
          </div>
        )}
        {showing === 'internals' && <Detail />}
      </motion.div>

      {now.unseen.length > 0 && (
        <p className="text-sm text-fd-muted-foreground">Not observed, so not drawn: {now.unseen.join(', ')}.</p>
      )}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t pt-3 text-xs text-fd-muted-foreground">
        {legend.map((l) => (
          <span key={l.name} className="inline-flex items-center gap-1">
            <span className={cn('size-2 rounded-full', l.dot)} /> {l.name}
          </span>
        ))}
      </div>
      <p className="text-xs text-fd-muted-foreground">
        This runs the protocol’s model in the page, the same one the server and client are tested against.{' '}
        {now.problems.length === 0 ? 'All model checks pass.' : `Model checks found: ${now.problems.join('; ')}`}
      </p>
    </div>
  );
}
