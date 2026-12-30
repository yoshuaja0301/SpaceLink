// @ts-check
/**
 * The made-up vault and the questions about it.
 *
 * `notes.txt` has the notes the questions are about, `questions.txt` 60
 * questions with words the right passage holds, `nothing.txt` 20 that no note
 * answers. The notes of `../meaning-quality` stand among them as older ones,
 * most of them about something near. `meaning.txt` is what search by meaning
 * says to each question with the real model, as `measure.mjs --write` puts it
 * down: the tests go without the 76 MB of it.
 *
 * The set is small, and one question more or less is 1.7 %.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const HERE = import.meta.dirname

/** @param {string} name */
const linesOf = (name) => readFileSync(join(HERE, name), 'utf8').trim().split('\n').filter((line) => !line.startsWith('# '))

/** The day on which everything is asked. */
export const NOW = Date.parse('2026-09-10T09:00:00Z')

/** @typedef {{ path: string, content: string, mtime: number }} Text */

/** @returns {Text[]} */
export function texts() {
  const own = readFileSync(join(HERE, 'notes.txt'), 'utf8').split(/^=== /m).slice(1).map((block) => {
    const [path, day] = block.slice(0, block.indexOf('\n')).split(' | ')
    return { path, content: block.slice(block.indexOf('\n') + 1), mtime: Date.parse(day) }
  })
  const older = linesOf('../meaning-quality/notes.txt').map((line) => {
    const at = line.indexOf('|')
    return { path: `Old/${line.slice(0, at)}.md`, content: line.slice(at + 1), mtime: Date.parse('2025-06-01') }
  })
  return [...own, ...older]
}

/** @typedef {{ language: string, question: string, holds: string[] }} Question */

/** @returns {Question[]} */
export const questions = () =>
  linesOf('questions.txt').map((line) => {
    const [language, question, holds] = line.split('|')
    return { language, question, holds: holds.split(';;') }
  })

/** @returns {Question[]} questions no note answers */
export const unanswered = () =>
  linesOf('nothing.txt').map((line) => {
    const [language, question] = line.split('|')
    return { language, question, holds: [] }
  })

/** @typedef {{ path: string, line: number, score: number }} Hit */

/** @returns {Map<string, Hit[]>} by question */
export const recorded = () =>
  new Map(
    linesOf('meaning.txt').map((line) => {
      const [question, ...hits] = line.split('\t')
      return [question, hits.map((hit) => {
        const [, path, at, score] = /** @type {RegExpExecArray} */ (/^(.*):(\d+)=(-?[\d.]+)$/.exec(hit))
        return { path, line: Number(at), score: Number(score) }
      })]
    }),
  )

/**
 * Where the last of what was looked for stands, from 0; Infinity when some of
 * it is missing.
 * @param {readonly { text: string }[]} passages
 * @param {readonly string[]} holds
 */
export const rankOf = (passages, holds) =>
  Math.max(...holds.map((words) => {
    const at = passages.findIndex(({ text }) => text.includes(words))
    return at === -1 ? Infinity : at
  }))
