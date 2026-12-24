// @ts-check
/**
 * Both engines and the slow reading of the specification, on many random texts
 * with the real model:
 *
 *     SPACELINK_MEANING_HOST=<program> node server/testing/meaning-quality/compare.mjs <model folder> [texts] [seed]
 *
 * By hand, as `measure.mjs`. The tests do the same with a tiny model and fewer
 * texts. A text they read differently is printed, and the end is then 1.
 */
import { piecesOf, readModel } from '../meaningBySpec.mjs'
import { HOSTILE, randomLine, randomNote } from '../meaningTexts.mjs'
import { HOSTS, ask, dice } from '../meaningUnderTest.mjs'

const [model, count = '20000', seed = '1'] = process.argv.slice(2)
if (!model) throw new Error('Say where the model is: node server/testing/meaning-quality/compare.mjs <folder> [texts] [seed]')
const AT_ONCE = 2_000

const slow = readModel(model)
const next = dice(Number(seed))
/** @type {Map<string, number>} */
const wrong = new Map()
let asked = 0
let tokens = 0

/** @param {({ note: string } | { tokens: string })[]} questions @param {any[] | null} wanted */
async function compare(questions, wanted) {
  const all = [...(wanted ? [{ name: 'the specification', answers: wanted }] : []), ...(await Promise.all(HOSTS.map(async (host) => ({ name: host.join(' '), answers: await ask(host, model, questions) }))))]
  asked += questions.length
  const [right, ...others] = all
  questions.forEach((question, at) => {
    if ('tokens' in question) tokens += right.answers[at].length
    for (const { name, answers } of others) {
      if (JSON.stringify(answers[at]) === JSON.stringify(right.answers[at])) continue
      wrong.set(name, (wrong.get(name) ?? 0) + 1)
      if ((wrong.get(name) ?? 0) > 5) continue
      process.stdout.write(`${name}: ${JSON.stringify(question).slice(0, 600)}\n  is    ${JSON.stringify(answers[at]).slice(0, 600)}\n  not   ${JSON.stringify(right.answers[at]).slice(0, 600)}\n`)
    }
  })
}

for (let done = 0; done < Number(count); done += AT_ONCE) {
  /** @type {({ note: string } | { tokens: string })[]} */
  const questions = Array.from({ length: AT_ONCE }, (_, at) => (at % 2 ? { note: randomNote(next) } : { tokens: at % 4 ? randomLine(next) : randomNote(next) }))
  await compare(questions, questions.map((question) => ('note' in question ? piecesOf(question.note).map(({ line, heading, text }) => [line, heading, text]) : slow.tokens(question.tokens))))
}
// 1 MiB each: too long for the slow reading, so only the engines with each other.
// Neither is ever given more than a piece to put together at once.
const hostile = Object.values(HOSTILE).map((text) => text.toString('utf8'))
if (HOSTS.length > 1) await compare(hostile.flatMap((text) => [{ note: text }, { tokens: Buffer.from(text.slice(0, 5_000)).toString('utf8') }]), null)

process.stdout.write(`${asked} texts, ${tokens} tokens, ${HOSTS.length} engines: ${[...wrong].map(([name, times]) => `${name} differs ${times} times`).join(', ') || 'no difference'}\n`)
if (wrong.size) process.exitCode = 1
