// @ts-check
/**
 * How good search by meaning is, with the real model:
 *
 *     node server/testing/meaning-quality/measure.mjs <folder with model.safetensors and tokenizer.json>
 *
 * By hand and not in the tests, because the model is 76 MB. Run it when a rule
 * or the model changes. It asks the server `SPACELINK_SERVER_CMD` names, or the
 * program `SPACELINK_MEANING_HOST` names, and the Node one beside it, and ends
 * with 1 when one of them is worse than 62/84 for all the questions.
 *
 * `notes.txt` is a note a line, `queries.txt` a question with the notes that
 * answer it, `nothing.txt` questions no note answers. `words.txt` is what the
 * memory's search by words gave each question on 2026-12-23: the note and its
 * score. The set is small and made up. Two or three points mean nothing.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { engines, pcWith } from '../meaningUnderTest.mjs'

const AT_LEAST = [62, 84]
/** What the memory adds for the words (`meaning + 0.1 * words / (words + 6)`). */
const WORDS_WEIGHT = 0.1
const FLOORS = [0.15, 0.2, 0.25, 0.3]

const model = process.argv[2]
if (!model) throw new Error('Say where the model is: node server/testing/meaning-quality/measure.mjs <folder>')

/** @param {string} name */
const linesOf = (name) => readFileSync(join(import.meta.dirname, name), 'utf8').trim().split('\n').filter((line) => !line.startsWith('#'))
const notes = linesOf('notes.txt').map((line) => ({ name: line.slice(0, line.indexOf('|')), text: line.slice(line.indexOf('|') + 1) }))
const queries = linesOf('queries.txt').map((line) => {
  const [kind, q, answers] = line.split('|')
  return { kind, q, answers: answers.split(';') }
})
/** @type {Map<string, Map<string, number>>} */
const words = new Map(
  linesOf('words.txt').map((line) => {
    const [q, found = ''] = line.split('\t')
    return [q, new Map(found.split('|').filter(Boolean).map((hit) => [hit.slice(0, hit.lastIndexOf('=')), Number(hit.slice(hit.lastIndexOf('=') + 1))]))]
  }),
)

/** How often the right one was first, and among the first five. */
function tally() {
  /** @type {Map<string, [number, number, number]>} */
  const rows = new Map()
  return {
    /** @param {string} row @param {number} rank from 0, or -1 */
    add: (row, rank) => {
      const [first, five, all] = rows.get(row) ?? [0, 0, 0]
      rows.set(row, [first + Number(rank === 0), five + Number(rank >= 0 && rank < 5), all + 1])
    },
    /** @param {string} row */
    percent: (row) => {
      const [first, five, all] = rows.get(row) ?? [0, 0, 1]
      return [Math.round((100 * first) / all), Math.round((100 * five) / all)]
    },
    print: () => {
      for (const row of rows.keys()) say(row, rowText(row))
    },
  }
  function rowText(/** @type {string} */ row) {
    const [first, five, all] = rows.get(row) ?? [0, 0, 1]
    return `${((100 * first) / all).toFixed(0)}/${((100 * five) / all).toFixed(0)}  (${first} and ${five} of ${all})`
  }
}
const say = (/** @type {string} */ what, /** @type {string} */ is) => process.stdout.write(`  ${what.padEnd(44)} ${is}\n`)

/** @param {import('../meaningUnderTest.mjs').Engine} engine */
async function measure(engine) {
  process.stdout.write(`\n${engine.name}: found first / among the first five, in %\n`)
  const table = tally()
  const pc = await pcWith(engine, { realModel: model, notes: Object.fromEntries(notes.map(({ name, text }) => [`${name}.md`, text])) })
  try {
    const server = await pc.open()
    /** @param {string} q @returns {Promise<{ name: string, score: number }[]>} */
    const byMeaning = async (q) => (await server.hits(q)).map(({ path, score }) => ({ name: path.slice(0, -3), score }))
    for (const { kind, q, answers } of queries) {
      const found = await byMeaning(q)
      const said = words.get(q) ?? new Map()
      const both = found
        .map(({ name, score }) => ({ name, score: score + (WORDS_WEIGHT * (said.get(name) ?? 0)) / ((said.get(name) ?? 0) + 6) }))
        .sort((a, b) => b.score - a.score)
      const rank = (/** @type {{ name: string }[]} */ hits) => hits.findIndex(({ name }) => answers.includes(name))
      for (const row of kind === 'kw' ? [kind, 'all'] : [kind, 'not by words', 'all']) {
        table.add(`meaning, ${row}`, rank(found))
        table.add(`meaning and words, ${row}`, rank(both))
      }
      for (const floor of FLOORS) table.add(`meaning and words from ${floor.toFixed(2)}, all`, rank(both.filter(({ name, score }) => score >= floor || said.has(name))))
    }
    table.print()
    const nothing = linesOf('nothing.txt')
    for (const floor of FLOORS) {
      let shown = 0
      for (const q of nothing) shown += (await byMeaning(q)).slice(0, 8).filter(({ score }) => score >= floor).length
      say(`shown where nothing answers, from ${floor.toFixed(2)}`, (shown / nothing.length).toFixed(1))
    }
  } finally {
    await pc.close()
  }
  // What a day's note is: eight facts under a name that says nothing.
  const days = tally()
  for (const headed of [false, true]) {
    for (let seed = 1; seed <= 3; seed += 1) await measureDays(engine, days, headed, seed)
  }
  days.print()
  const [first, five] = table.percent('meaning and words, all')
  return first >= AT_LEAST[0] && five >= AT_LEAST[1]
}

/**
 * @param {import('../meaningUnderTest.mjs').Engine} engine
 * @param {ReturnType<typeof tally>} days @param {boolean} headed @param {number} seed
 */
async function measureDays(engine, days, headed, seed) {
  let state = seed
  const next = () => (state = (state * 48271) % 2147483647) / 2147483647
  const shuffled = notes.map((note) => ({ note, at: next() })).sort((a, b) => a.at - b.at).map(({ note }) => note)
  /** @type {Record<string, string>} */
  const files = {}
  /** @type {Map<string, string>} */
  const day = new Map()
  for (let at = 0; at < shuffled.length; at += 8) {
    const path = `Daily/2026-03-${String(at / 8 + 1).padStart(2, '0')}.md`
    const facts = shuffled.slice(at, at + 8)
    for (const { name } of facts) day.set(name, path)
    files[path] = facts.map(({ name, text }) => (headed ? `## ${name.split('/').pop()}\n\n${text}\n` : `- ${text}`)).join('\n')
  }
  const pc = await pcWith(engine, { realModel: model, notes: files })
  try {
    const server = await pc.open()
    for (const { q, answers } of queries) {
      const wanted = answers.map((name) => day.get(name))
      days.add(headed ? 'eight facts a day, each under its heading' : 'eight facts a day, no headings', (await server.hits(q)).findIndex(({ path }) => wanted.includes(path)))
    }
  } finally {
    await pc.close()
  }
}

let good = true
for (const engine of await engines()) good = (await measure(engine)) && good
if (!good) {
  process.stdout.write(`\nLess than ${AT_LEAST.join('/')} for "meaning and words, all".\n`)
  process.exitCode = 1
}
