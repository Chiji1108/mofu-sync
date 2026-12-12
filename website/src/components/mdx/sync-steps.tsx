// A history a reader can step through, and then carry on by hand. The
// state is a list of steps and nothing else: the model of the protocol
// (packages/model), the same one the tests run at random, is run over
// that list in this page to say what everyone holds.
import { useMemo, useState } from 'react';
import {
  act,
  nextTitle,
  scenes,
  view,
  type DeviceView,
  type Person,
  type TaskRow,
} from '../../../../packages/model/src/scenes.ts';
import type { Step } from '../../../../packages/model/src/world.ts';
import { cn } from '@/lib/cn';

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
        </li>
      ))}
    </ul>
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

function Device({ device, onDo }: { device: DeviceView; onDo: (steps: Step[]) => void }) {
  const who: Person = device.name;
  const task = device.sees[0];
  return (
    <div className="flex flex-col gap-2 rounded-lg border bg-fd-card p-3">
      <div className="flex items-baseline justify-between">
        <p className="font-semibold">{who}'s device</p>
        <p className="text-xs text-fd-muted-foreground">
          {device.online ? 'connected' : 'offline'} · cursor {device.cursor ?? 'none'}
        </p>
      </div>
      <Part title="The app's table">
        <Rows rows={device.sees} />
      </Part>
      <Part title="Confirmed by the server">
        <Rows rows={device.confirmed} />
      </Part>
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
        {task ? (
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
  const [at, setAt] = useState(0);
  // The reader's own steps, once they have done something by hand.
  const [own, setOwn] = useState<Step[] | null>(null);
  const frame = scene.frames[at]!;
  const steps = own ?? frame.steps;
  const now = useMemo(() => view(steps), [steps]);

  return (
    <div className="not-prose my-6 flex flex-col gap-3 rounded-xl border p-4">
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Steps">
        {scene.frames.map((f, i) => (
          <button
            key={f.label}
            type="button"
            role="tab"
            aria-selected={!own && i === at}
            className={cn(
              'rounded-full px-3 py-1 text-sm transition-colors',
              !own && i === at
                ? 'bg-fd-primary text-fd-primary-foreground'
                : 'text-fd-muted-foreground hover:bg-fd-accent',
            )}
            onClick={() => {
              setOwn(null);
              setAt(i);
            }}
          >
            {i + 1}. {f.label}
          </button>
        ))}
        {own && <span className="rounded-full bg-fd-accent px-3 py-1 text-sm">Your own steps</span>}
      </div>

      <p className="text-sm" aria-live="polite">
        {own
          ? 'You are driving. After each thing you do, everything that can be delivered is.'
          : frame.note}
      </p>

      <div className="rounded-lg border bg-fd-card p-3">
        <div className="mb-1 flex items-baseline justify-between">
          <p className="font-semibold">Server</p>
          <p className="text-xs text-fd-muted-foreground">version {now.server.version}</p>
        </div>
        <Rows rows={now.server.rows} />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {now.devices.map((device) => (
          <Device
            key={device.name}
            device={device}
            onDo={(done) => setOwn([...steps, ...done, ...act.deliver])}
          />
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
