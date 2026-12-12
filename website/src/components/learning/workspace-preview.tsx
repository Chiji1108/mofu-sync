import { Clock, Hash, Square, SquareCheck, ThumbsUp, WifiOff } from 'lucide-react';
import { cn } from '@/lib/cn';

// A drawing of the app the course builds, in the look of the figures'
// App view. It is not the app: nothing here runs or is read from the model.

const faces = { Alice: 'bg-violet-500', Bob: 'bg-sky-500', Charlie: 'bg-emerald-500', Dana: 'bg-rose-500' } as const;
type Who = keyof typeof faces;

function Face({ who }: { who: Who }) {
  return (
    <span aria-hidden className={cn('inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold text-white', faces[who])}>
      {who[0]}
    </span>
  );
}

const channels = ['general', 'design', 'launch'];
const messages: { who: Who; body: string; reactions?: [string, number][]; typing?: boolean }[] = [
  { who: 'Bob', body: 'The brief is in the tasks. Votes welcome.', reactions: [['👍', 2]] },
  { who: 'Charlie', body: 'Voted. I can take the room booking.' },
  { who: 'Alice', body: 'On a train, back online in ten.', reactions: [['🚆', 1]] },
];
const tasks: { title: string; who?: Who; votes: number; done?: boolean; pending?: boolean }[] = [
  { title: 'Write the brief', who: 'Bob', votes: 3, done: true },
  { title: 'Review the designs', who: 'Alice', votes: 2, pending: true },
  { title: 'Book the room', who: 'Charlie', votes: 1 },
];

export function WorkspacePreview() {
  return (
    <figure className="not-prose my-6">
      <div className="grid overflow-hidden rounded-xl border bg-fd-card text-sm sm:grid-cols-[9rem_1fr_15rem]">
        <div className="hidden border-r p-3 sm:block">
          <p className="mb-2 font-semibold">Acme</p>
          <ul className="space-y-1 text-fd-muted-foreground">
            {channels.map((c, i) => (
              <li key={c} className={cn('flex items-center gap-1 rounded px-1.5 py-0.5', i === 0 && 'bg-fd-accent text-fd-accent-foreground')}>
                <Hash className="size-3.5" /> {c}
              </li>
            ))}
          </ul>
        </div>
        <div className="flex flex-col gap-3 p-3">
          <p className="flex items-center gap-1 font-semibold">
            <Hash className="size-3.5" /> general
          </p>
          {messages.map((m) => (
            <div key={m.body} className="flex gap-2">
              <Face who={m.who} />
              <div>
                <p>
                  <span className="font-medium">{m.who}</span> <span className="text-fd-muted-foreground">{m.body}</span>
                </p>
                {m.reactions && (
                  <p className="mt-1 flex gap-1">
                    {m.reactions.map(([emoji, n]) => (
                      <span key={emoji} className="rounded-full border px-1.5 text-xs tabular-nums">
                        {emoji} {n}
                      </span>
                    ))}
                  </p>
                )}
              </div>
            </div>
          ))}
          <p className="text-xs text-fd-muted-foreground">Dana is typing…</p>
        </div>
        <div className="border-t p-3 sm:border-t-0 sm:border-l">
          <p className="mb-2 flex items-center justify-between font-semibold">
            Tasks
            <span className="inline-flex items-center gap-1 text-xs font-normal text-fd-muted-foreground">
              <WifiOff className="size-3.5" /> Offline
            </span>
          </p>
          <ul className="space-y-2">
            {tasks.map((t) => (
              <li key={t.title}>
                <p className="flex items-start gap-1.5">
                  {t.done ? <SquareCheck className="mt-0.5 size-4 text-fd-muted-foreground" /> : <Square className="mt-0.5 size-4 text-fd-muted-foreground" />}
                  <span className={cn('flex-1 font-medium', t.done && 'text-fd-muted-foreground line-through')}>{t.title}</span>
                </p>
                <p className="flex items-center gap-2 pl-5.5 text-xs text-fd-muted-foreground">
                  {t.who && (
                    <span className="inline-flex items-center gap-1">
                      <Face who={t.who} /> {t.who}
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1 tabular-nums">
                    <ThumbsUp className="size-3.5" /> {t.votes}
                  </span>
                  {t.pending && (
                    <span className="inline-flex items-center gap-1 text-amber-500">
                      <Clock className="size-3" /> Saved locally
                    </span>
                  )}
                </p>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <figcaption className="mt-2 text-xs text-fd-muted-foreground">
        A drawing of the finished app, as Alice sees it with no network. It is not a screenshot: the app does not run yet.
      </figcaption>
    </figure>
  );
}
