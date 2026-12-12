// Questions at the end of a chapter, all shown. Choosing an answer settles
// that question: it is marked right or wrong and explained there and then,
// before the reader goes on to the next.
import { createContext, useContext, useState } from 'react';
import { Check, X } from 'lucide-react';
import { createStore, useStore } from 'zustand';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { cn } from '@/lib/cn';

export type Question = {
  question: string;
  options: string[];
  /** Which option is right, from 0. */
  correct: number;
  explanation: string;
  /** A page that says more. */
  related?: string;
};

// One store for each quiz on a page.
type Answers = {
  questions: Question[];
  /** The option chosen for each question, by the question's place. */
  chosen: Record<number, number>;
  choose: (question: number, option: number) => void;
  again: () => void;
};

const createAnswers = (questions: Question[]) =>
  createStore<Answers>()((set) => ({
    questions,
    chosen: {},
    // The first choice stands: otherwise the answer is found by trying each.
    choose: (question, option) =>
      set((s) => (question in s.chosen ? s : { chosen: { ...s.chosen, [question]: option } })),
    again: () => set({ chosen: {} }),
  }));

const AnswersContext = createContext<ReturnType<typeof createAnswers> | null>(null);

function useAnswers<T>(pick: (answers: Answers) => T): T {
  const store = useContext(AnswersContext);
  if (!store) throw new Error('not inside a quiz');
  return useStore(store, pick);
}

export function Quiz({ questions }: { questions: Question[] }) {
  const [store] = useState(() => createAnswers(questions));
  return (
    <AnswersContext value={store}>
      <Card className="not-prose my-6">
        <CardContent className="flex flex-col gap-6">
          <Score />
          {questions.map((q, i) => (
            <Asked key={q.question} question={q} place={i} />
          ))}
        </CardContent>
        <CardFooter>
          <Again />
        </CardFooter>
      </Card>
    </AnswersContext>
  );
}

const countAnswered = (s: Answers) => Object.keys(s.chosen).length;

function Score() {
  const total = useAnswers((s) => s.questions.length);
  const answered = useAnswers(countAnswered);
  const right = useAnswers((s) => s.questions.filter((q, i) => s.chosen[i] === q.correct).length);
  return (
    <Progress value={(100 * answered) / total} aria-label="Questions answered">
      <span className="ml-auto text-sm text-muted-foreground tabular-nums">
        {right} of {total} right
      </span>
    </Progress>
  );
}

function Asked({ question: q, place }: { question: Question; place: number }) {
  const chosen = useAnswers((s) => s.chosen[place]);
  const checked = chosen !== undefined;
  const choose = useAnswers((s) => s.choose);
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-3 font-medium">
        {place + 1}. {q.question}
      </legend>
      <RadioGroup
        value={chosen ?? null}
        disabled={checked}
        onValueChange={(option) => choose(place, option as number)}
      >
        {q.options.map((option, o) => {
          const picked = chosen === o;
          const good = checked && o === q.correct;
          const bad = checked && picked && o !== q.correct;
          return (
            <label
              key={option}
              className={cn(
                'flex items-start gap-3 rounded-lg border p-3 text-sm transition-colors',
                !checked && 'cursor-pointer hover:bg-accent',
                good && 'border-emerald-600/60 bg-emerald-500/10',
                bad && 'border-destructive/60 bg-destructive/10',
              )}
            >
              <RadioGroupItem value={o} className="mt-0.5" />
              <span className="flex-1">{option}</span>
              {good && <Check className="size-4 text-emerald-600" aria-label="Right" />}
              {bad && <X className="size-4 text-destructive" aria-label="Not this one" />}
            </label>
          );
        })}
      </RadioGroup>
      {checked && (
        <p className="rounded-lg bg-muted p-3 text-sm" aria-live="polite">
          <strong>{chosen === q.correct ? 'Right.' : 'Not quite.'}</strong> {q.explanation}{' '}
          {q.related && (
            <a href={q.related} className="font-medium underline underline-offset-4">
              Read more
            </a>
          )}
        </p>
      )}
    </fieldset>
  );
}

function Again() {
  const any = useAnswers((s) => countAnswered(s) > 0);
  const again = useAnswers((s) => s.again);
  return (
    <Button variant="outline" className="w-full" disabled={!any} onClick={again}>
      Try again
    </Button>
  );
}
