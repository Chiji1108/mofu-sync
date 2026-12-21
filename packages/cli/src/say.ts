// What the `mofu` command prints. A line is the same text wherever it goes; where it goes to a terminal it has colour, which
// `styleText` leaves out of a pipe, a file and a CI's log, and where NO_COLOR is set.

import { styleText } from 'node:util'

type Style = Parameters<typeof styleText>[0]
const to = (stream: NodeJS.WriteStream) => {
  const styled = (style: Style, text: string) => styleText(style, text, { stream })
  // The names of tables, columns and sync actors, which are what a person looks for in a line.
  const named = (text: string) => text.replace(/"[^"\n]+"(\."[^"\n]+")?|`[^`\n]+`/g, (name) => styled('cyan', name))
  const line = (mark: string, style: Style, text: string, under: readonly string[] = []) =>
    stream.write(`${styled(style, mark)} ${named(text)}\n${under.map((u) => `    ${named(u)}\n`).join('')}`)
  return { styled, named, line }
}
const out = to(process.stdout)
const err = to(process.stderr)

/** Something that is as it should be. */
export const ok = (text: string) => out.line('✓', 'green', text)
/** Something that is there and is neither right nor wrong. */
export const note = (text: string) => out.line('+', 'dim', out.styled('dim', text))
/** Something found wrong, and under it each thing wrong with it. It is part of the answer, and so goes where the answer goes. */
export const wrong = (text: string, under: readonly string[] = []) => out.line('✗', 'red', out.styled('bold', text), under)
/** The answer in a sentence, after the lines: to standard error where it is a failure. */
export const verdict = (failed: boolean, text: string, more = '') => {
  const { styled, named } = failed ? err : out
  ;(failed ? process.stderr : process.stdout).write(
    `\n${styled(['bold', failed ? 'red' : 'green'], named(text))}\n${more && `${styled('dim', more)}\n`}`,
  )
}
/** The command could not do what was asked: no answer, and it ends with 2. */
export function stop(why: string): never {
  err.line('✗', 'red', why)
  process.exit(2)
}
