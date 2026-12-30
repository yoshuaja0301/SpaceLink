// @ts-check
/**
 * How good the answers are: asks the AI model that is connected to a server all
 * questions of the set, and says how often the right passage was cited, how many
 * sentences were left out, and whether it says so when no note has the answer.
 *
 *     node server/testing/ask-quality/try.mjs --write <new folder>
 *     npm run server -- --vault <that folder>
 *     node server/testing/ask-quality/try.mjs <address> <token> [--yes] [--words] [--first <n>]
 *
 * **It costs money when the model does**, so it runs by hand alone, and before
 * `--yes` is said it only tells what it would send. The notes are made up:
 * nobody's own are read, and a server that holds others is not asked. That server
 * answers with the model that is connected on this PC, and the questions count for
 * its limit of the day. While another one runs, give it a port of its own.
 *
 * What is found goes by the meaning that was put down in `meaning.txt`, with
 * `--words` by the words alone. `--first 5` asks five of the questions with an
 * answer, and five of those without. It ends with 1 when not all were asked.
 */
import { createHash } from 'node:crypto'
import { mkdir, readdir, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'

import './app.mjs'
import { NOW, questions, recorded, texts, unanswered } from './set.mjs'

const { findPassages } = await import('../../../src/core/ask/find.ts')
const { askRequest, growPassages } = await import('../../../src/core/ask/grow.ts')
const { tokens } = await import('../../../src/core/ask/words.ts')
const { buildIndex } = await import('../../../src/core/graph/index.ts')
const { parseNote } = await import('../../../src/core/markdown/parse.ts')
const { remoteModels } = await import('../../../src/core/vault/remoteModels.ts')

/** @typedef {import('../../../src/types').AnswerEvent} AnswerEvent */
/** @typedef {import('./set.mjs').Question} Question */
/** @typedef {NonNullable<ReturnType<typeof askRequest>>} Ready */

/** What is sent around the passages of every question, in tokens: what the model is told to do. */
const AROUND = 700
/** After so many failures one behind the other the rest would fail too, and may cost. */
const ENOUGH = 3

const say = (/** @type {string} */ text) => process.stdout.write(`${text}\n`)

/** Nothing more can be done. @param {string} text @returns {never} */
function stop(text) {
  process.stderr.write(`${text}\n`)
  process.exit(1)
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { write: { type: 'string' }, yes: { type: 'boolean' }, words: { type: 'boolean' }, first: { type: 'string' } },
})
const vault = texts()

if (values.write !== undefined) {
  await mkdir(values.write, { recursive: true })
  if ((await readdir(values.write)).length > 0) stop(`There is something in ${values.write} already. Name a new folder.`)
  for (const { path, content, mtime } of vault) {
    const file = join(values.write, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, content)
    // The day a note was changed is told to the model.
    await utimes(file, new Date(mtime), new Date(mtime))
  }
  say(`${vault.length} made-up notes are in ${values.write}.`)
  process.exit()
}

const [address, token] = positionals
const first = values.first === undefined ? Infinity : Number(values.first)
if (!address || !token || !(first >= 1)) stop('Say which server: node server/testing/ask-quality/try.mjs <address> <token> [--yes] [--words] [--first <n>]')

/** @type {Map<string, import('../../../src/types').Note>} */
const notes = new Map(vault.map(({ path, content, mtime }) => [
  path,
  { path, name: path.slice(path.lastIndexOf('/') + 1, -3), content, lineEnding: '\n', mtime, parsed: parseNote(content, path) },
]))
const index = buildIndex(notes)
const hashes = new Map(vault.map(({ path, content }) => [path, createHash('sha256').update(content).digest('hex')]))
const meanings = recorded()

/** @param {string} question */
function readyFor(question) {
  const steps = findPassages({ question, notes, index, now: NOW, ...(values.words ? {} : { meaning: meanings.get(question) ?? [] }) })
  for (;;) {
    const step = steps.next()
    if (step.done) return askRequest(question, [], growPassages({ found: step.value, notes }), hashes)
  }
}

const models = remoteModels({
  origin: address.replace(/\/+$/, ''),
  headers: { authorization: `Bearer ${token}`, 'x-spacelink-client': 'ask-quality' },
  saidNo(body, otherwise) {
    try {
      return new Error(JSON.parse(body).error || otherwise)
    } catch {
      return new Error(otherwise)
    }
  },
})

const state = await models.state().catch((/** @type {Error} */ error) => stop(error.message))
if (!state) stop('This server knows no AI models.')
if (!state.uses.answer.on) stop('No AI model answers there. Connect one in the settings of the app first.')
const { service, model } = state.uses.answer

const asked = [...questions().slice(0, first), ...unanswered().slice(0, first)].map((one) => ({ ...one, ready: readyFor(one.question) }))
const toSend = asked.filter(({ ready }) => ready !== null)
const size = toSend.reduce((sum, { ready }) => sum + AROUND + /** @type {Ready} */ (ready).passages.reduce((all, { text }) => all + tokens(text), 0), 0)
say(`${toSend.length} questions for ${model} (${service}), about ${size} tokens to read, and what it writes.`)
if (!values.yes) {
  say('Nothing was sent. Say --yes to ask them.')
  process.exit()
}

/* ------------------------------------------------------------ asking */

/**
 * @typedef {object} Outcome
 * @property {boolean} isTold the passages the model read hold the answer
 * @property {boolean} isCited what was counted rests on each of them
 * @property {'yes' | 'partly' | 'no' | null} found null: nothing was sent, or it failed
 * @property {number} sentences
 * @property {string[]} left why
 * @property {number} read
 * @property {number} written
 * @property {string} [failed]
 */

/** @param {Question & { ready: Ready | null }} one @returns {Promise<Outcome>} */
async function outcomeOf({ question, holds, ready }) {
  /** @type {Outcome} */
  const outcome = { isTold: false, isCited: false, found: null, sentences: 0, left: [], read: 0, written: 0 }
  // The app says by itself that it found nothing, and asks nobody.
  if (!ready) return { ...outcome, found: 'no' }
  const textOf = (/** @type {number} */ number) => ready.passages[number - 1]?.text ?? ''
  const isIn = (/** @type {number[]} */ numbers) => holds.length > 0 && holds.every((words) => numbers.some((number) => textOf(number).includes(words)))
  /** @type {number[]} */
  let cited = []
  /** @param {AnswerEvent} event */
  const hear = (event) => {
    if (event.kind === 'start') {
      if (event.gone.length > 0) throw new Error('The notes of this server are not those of the set. Write them into a new folder with --write.')
      outcome.isTold = isIn(event.sent)
    } else if (event.kind === 'sentence') {
      outcome.sentences += 1
      cited.push(...event.sources.map(({ passage }) => passage))
    } else if (event.kind === 'left') {
      outcome.left.push(event.why)
    } else if (event.kind === 'again') {
      cited = []
      Object.assign(outcome, { sentences: 0, left: [] })
    } else if (event.kind === 'end') {
      Object.assign(outcome, { found: event.found, read: event.read, written: event.written })
    } else {
      outcome.failed = event.error
    }
  }
  await models.ask(ready.request, hear)
  return { ...outcome, isCited: isIn(cited) }
}

/** @type {(Question & Outcome)[]} */
const outcomes = []
let behind = 0
for (const one of asked) {
  /** @type {Outcome} */
  let outcome
  try {
    outcome = await outcomeOf(one)
  } catch (/** @type {any} */ error) {
    // Out of reach, the limit, or other notes: the next question would hear the
    // same. What was answered until then was paid for, and is told below.
    if (error.status === undefined || error.status === 409 || error.why === 'limit') {
      say(`  ${error.message}`)
      break
    }
    outcome = { isTold: false, isCited: false, found: null, sentences: 0, left: [], read: 0, written: 0, failed: error.message }
  }
  outcomes.push({ ...one, ...outcome })
  const isRight = one.holds.length > 0 ? outcome.isCited : outcome.found === 'no'
  const left = outcome.left.length > 0 ? `, left out: ${outcome.left.join(', ')}` : ''
  say(`  ${outcome.failed ? '!' : isRight ? '+' : '-'} ${one.question}  ->  ${outcome.failed ?? `${outcome.found}, ${outcome.sentences} said${left}`}`)
  behind = outcome.failed ? behind + 1 : 0
  if (behind === ENOUGH) break
}

/* ------------------------------------------------------------ what came of it */

/** @param {string} name @param {(Question & Outcome)[]} list @param {(one: Outcome) => boolean} isSo */
const line = (name, list, isSo) => {
  const of = (/** @type {(Question & Outcome)[]} */ some) => `${some.filter(isSo).length} of ${some.length}`
  const [id, en] = ['id', 'en'].map((language) => of(list.filter((one) => one.language === language)))
  say(`  ${name.padEnd(34)} ${of(list).padEnd(9)} id ${id.padEnd(9)} en ${en}`)
}
const over = outcomes.filter(({ failed }) => failed === undefined)
const having = over.filter(({ holds }) => holds.length > 0)
const none = over.filter(({ holds }) => holds.length === 0)
const sum = (/** @type {(one: Outcome) => number} */ of) => over.reduce((all, one) => all + of(one), 0)

say(`\n${model} (${service}), passages found by ${values.words ? 'words' : 'words and meaning'}`)
line('was given the right passage', having, ({ isTold }) => isTold)
line('cited the right passage', having, ({ isCited }) => isCited)
line('said no though it was given it', having, ({ isTold, found }) => isTold && found === 'no')
line('said no where there is no answer', none, ({ found }) => found === 'no')
const left = over.flatMap(({ left }) => left)
const why = ['quote', 'cut', 'none'].map((one) => `${left.filter((other) => other === one).length} ${one}`).join(', ')
say(`  sentences: ${sum(({ sentences }) => sentences)} said, ${left.length} left out (${why})`)
say(`  tokens: ${sum(({ read }) => read)} read, ${sum(({ written }) => written)} written`)
const missing = asked.length - over.length
if (missing > 0) {
  say(`  ${missing} not answered`)
  process.exitCode = 1
}
