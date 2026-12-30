// @ts-check
/**
 * How long a question takes in a big vault, and how long the page has to wait
 * for it at once:
 *
 *     node server/testing/ask-quality/speed.mjs [notes] [characters of each]
 *
 * By hand: what a test may say about time depends on the machine it runs on.
 * Ends with 1 when a step is longer than 30 ms, or a question than 3 s.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import './app.mjs'

const { findPassages } = await import('../../../src/core/ask/find.ts')
const { growPassages } = await import('../../../src/core/ask/grow.ts')
const { buildIndex } = await import('../../../src/core/graph/index.ts')
const { parseNote } = await import('../../../src/core/markdown/parse.ts')
const { wordsOf } = await import('../../../src/core/ask/words.ts')

const [count = 10_000, size = 3_000] = process.argv.slice(2).map(Number)
/** How long the page works on it before it draws again, as `useAsk` does. */
const SLICE = 8
const MOST_AT_ONCE = 30
const MOST_IN_ALL = 3_000

const texts = ['../meaning-quality/notes.txt', '../../../README.md', 'notes.txt'].map((name) => readFileSync(join(import.meta.dirname, name), 'utf8'))
const words = [...new Set(texts.flatMap(wordsOf))]
let state = 7
const next = () => (state = (state * 48271) % 2147483647) / 2147483647
// The first ones are written much more often than the last, as words are.
const word = () => words[Math.floor(next() ** 3 * words.length)] + (next() < 0.08 ? Math.floor(next() * 900) : '')

const now = Date.now()
/** @type {Map<string, import('../../../src/types').Note>} */
const notes = new Map()
for (let nth = 0; nth < count; nth += 1) {
  const lines = [`# Note ${nth}`]
  for (let length = 0, most = size * (0.3 + 1.4 * next()); length < most; length += lines.at(-1)?.length ?? 0) {
    if (next() < 0.08) lines.push('', `## ${word()} ${word()}`, '')
    lines.push(`${Array.from({ length: 14 }, word).join(' ')}.`)
  }
  if (nth % 7 === 0) lines.push(`[[Note ${nth - 7}]]`)
  const [path, content] = [`Folder ${nth % 40}/${word()} ${nth}.md`, lines.join('\n')]
  notes.set(path, { path, name: path.slice(path.lastIndexOf('/') + 1, -3), content, lineEnding: '\n', mtime: now - nth * 1e6, parsed: parseNote(content, path) })
}
const index = buildIndex(notes)
process.stdout.write(`${count} notes, ${([...notes.values()].reduce((sum, { content }) => sum + content.length, 0) / 1e6).toFixed(1)} million characters\n`)

const slow = []
for (const question of ['why did we choose Rust back then?', 'kapan aplikasinya diluncurkan?', 'server', 'the of and', 'zebra xylophone', 'why did we choose Rust back then?']) {
  const meaning = [...notes.keys()].slice(0, 30).map((path, nth) => ({ path, score: 0.6 - nth / 100, line: 3 }))
  const steps = findPassages({ question, notes, index, now, meaning })
  const start = performance.now()
  let [longest, slices] = [0, 0]
  /** @type {import('../../../src/types').Found | null} */
  let found = null
  while (!found) {
    const from = performance.now()
    slices += 1
    do {
      const step = steps.next()
      if (step.done) found = step.value
    } while (!found && performance.now() - from < SLICE)
    longest = Math.max(longest, performance.now() - from)
    // The page has its turn, and what was thrown away is cleared between.
    await new Promise((done) => setImmediate(done))
  }
  const all = performance.now() - start
  const from = performance.now()
  growPassages({ found, notes })
  const grown = performance.now() - from
  process.stdout.write(`${all.toFixed(0).padStart(6)} ms, ${longest.toFixed(1)} ms at once at most in ${slices} slices, ${grown.toFixed(1)} ms to grow, ${found.passages.length} passages: ${question}\n`)
  if (longest > MOST_AT_ONCE || grown > MOST_AT_ONCE || all > MOST_IN_ALL) slow.push(question)
}
if (slow.length > 0) process.exitCode = 1
