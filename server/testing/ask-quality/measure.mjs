// @ts-check
/**
 * How often what answers a question is among the passages that are found for it,
 * and at which place:
 *
 *     node server/testing/ask-quality/measure.mjs [<folder with model.safetensors and tokenizer.json> [--write]]
 *
 * With the folder it asks the real model for the meaning, without it takes what
 * was put down in `meaning.txt`; `--write` puts that down anew. By hand, when a
 * rule of the search changes. `--each` says for every question what was found.
 * No language model is asked: this measures what one would be given to read.
 */
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { Model, bestSteps, noteSteps, vector } from '../../meaning.mjs'
import './app.mjs'
import { NOW, questions, rankOf, recorded, texts, unanswered } from './set.mjs'

const { findPassages, searchedFor } = await import('../../../src/core/ask/find.ts')
const { askRequest, growPassages } = await import('../../../src/core/ask/grow.ts')
const { tokens } = await import('../../../src/core/ask/words.ts')
const { buildIndex } = await import('../../../src/core/graph/index.ts')
const { parseNote } = await import('../../../src/core/markdown/parse.ts')

const options = process.argv.slice(2).filter((one) => one.startsWith('--'))
const model = process.argv.slice(2).find((one) => !one.startsWith('--'))

/** @template T @param {Generator<unknown, T>} steps @returns {T} */
const all = (steps) => {
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

const vault = texts()
/** @type {Map<string, import('../../../src/types').Note>} */
const notes = new Map(vault.map(({ path, content, mtime }) => [
  path,
  { path, name: path.slice(path.lastIndexOf('/') + 1, -3), content, lineEnding: '\n', mtime, parsed: parseNote(content, path) },
]))
const index = buildIndex(notes)
const asked = questions()
const nothing = unanswered()

let meanings = recorded()
if (model) {
  const read = /** @type {Model} */ (all(Model.open(model)))
  const rows = vault.map(({ path, content }) => /** @type {const} */ ([path, /** @type {any} */ (all(noteSteps(read, path, createHash('sha256').update(content).digest('hex'), content)))]))
  meanings = new Map([...asked, ...nothing].map(({ question }) => {
    const wanted = vector(read.sum(searchedFor(question)), null, null)
    const hits = wanted ? all(bestSteps(/** @type {any} */ (rows), wanted, { whole: false, limit: 30, may: () => true })) : []
    return [question, hits.map(({ path, line, score }) => ({ path, line, score: Math.floor(score * 10_000 + 0.5) / 10_000 }))]
  }))
  if (options.includes('--write')) {
    const lines = [...meanings].map(([question, hits]) => [question, ...hits.map(({ path, line, score }) => `${path}:${line}=${score}`)].join('\t'))
    writeFileSync(join(import.meta.dirname, 'meaning.txt'), `# What search by meaning says to each question: the notes, the line that fits best, and how well. Written by measure.mjs.\n${lines.join('\n')}\n`)
  }
}

const say = (/** @type {string} */ text) => process.stdout.write(`${text}\n`)
/** @param {number} part @param {number} whole */
const percent = (part, whole) => `${Math.round((100 * part) / whole)} %`.padStart(6)

const ways = /** @type {const} */ ([['by words', false], ['by words and meaning', true]])
for (const [name, isByMeaning] of ways) {
  const find = (/** @type {string} */ question) =>
    all(findPassages({ question, notes, index, now: NOW, ...(isByMeaning ? { meaning: meanings.get(question) ?? [] } : {}) }))
  const ranks = asked.map((one) => ({ ...one, rank: rankOf(find(one.question).passages, one.holds) }))
  const sent = asked.map(({ question, holds }) => {
    const found = find(question)
    const ready = askRequest(question, [], growPassages({ found, notes }), new Map([...notes.keys()].map((path) => [path, 'x'])))
    return { isThere: ready !== null && rankOf(ready.passages, holds) < Infinity, size: ready?.passages.reduce((sum, { text }) => sum + tokens(text), 0) ?? 0 }
  })
  say(`\n${name}, ${asked.length} questions about ${notes.size} notes`)
  for (const most of [1, 3, 6, 8, 12]) {
    const right = ranks.filter(({ rank }) => rank < most)
    const of = (/** @type {string} */ language) => percent(right.filter((one) => one.language === language).length, asked.filter((one) => one.language === language).length)
    say(`  among the first ${String(most).padStart(2)}  ${percent(right.length, asked.length)}   id ${of('id')}   en ${of('en')}`)
  }
  say(`  told to a model     ${percent(sent.filter(({ isThere }) => isThere).length, asked.length)}   ${Math.round(sent.reduce((sum, { size }) => sum + size, 0) / sent.length)} tokens a question, ${Math.max(...sent.map(({ size }) => size))} at most`)
  const far = (/** @type {typeof asked} */ list) => list.filter(({ question }) => !find(question).close)
  say(`  nothing comes close: ${far(asked).length} of ${asked.length} with an answer, ${far(nothing).length} of ${nothing.length} without one`)
  for (const { question } of far(asked)) say(`    although there is an answer: ${question}`)
  for (const { question, rank } of ranks) if (rank === Infinity) say(`    not found: ${question}`)
  if (options.includes('--each')) for (const { question, rank } of ranks) say(`    ${rank === Infinity ? ' -' : String(rank + 1).padStart(2)}  ${question}  ->  ${find(question).passages.slice(0, 3).map(({ path, score }) => `${path} ${score.toFixed(3)}`).join(' | ')}`)
}
