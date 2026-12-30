/**
 * What answers a question has to be among what is found, or no model can say
 * it. `measure.mjs` tells more, and says which question fails.
 */
import { describe, expect, it } from 'vitest'

import { findPassages, searchedFor } from '../../../src/core/ask/find'
import { askRequest, growPassages } from '../../../src/core/ask/grow'
import { buildIndex } from '../../../src/core/graph'
import { parseNote } from '../../../src/core/markdown/parse'
import { NOW, questions, rankOf, recorded, texts, unanswered } from './set.mjs'

const vault = texts()
const notes = new Map(
  vault.map(({ path, content, mtime }) => [
    path,
    { path, name: path.slice(path.lastIndexOf('/') + 1, -3), content, lineEnding: '\n', mtime, parsed: parseNote(content, path) },
  ]),
)
const index = buildIndex(notes)
const hashes = new Map(vault.map(({ path }) => [path, 'x']))
const meanings = recorded()

const find = (question, isByMeaning, before) => {
  const steps = findPassages({ question, notes, index, now: NOW, ...(before && { before }), ...(isByMeaning ? { meaning: meanings.get(question) } : {}) })
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

/** In how many of a hundred questions a model is given what answers it. */
const toldOf = (asked, isByMeaning) => {
  const told = asked.filter(({ question, holds }) => {
    const ready = askRequest(question, [], growPassages({ found: find(question, isByMeaning), notes }), hashes)
    return ready !== null && rankOf(ready.passages, holds) < Infinity
  })
  return (100 * told.length) / asked.length
}

describe('what a model is given to read', () => {
  it('is asked about in both languages alike, with a meaning put down for each question', () => {
    const all = [...questions(), ...unanswered()]
    expect(questions()).toHaveLength(60)
    expect(unanswered()).toHaveLength(20)
    for (const list of [questions(), unanswered()]) expect(list.filter(({ language }) => language === 'id')).toHaveLength(list.length / 2)
    expect(all.filter(({ question }) => !meanings.get(question)?.length)).toEqual([])
    // Every answer is in the notes once, or the test measures nothing.
    for (const { holds } of questions()) for (const words of holds) expect([words, vault.filter(({ content }) => content.includes(words)).length]).toEqual([words, 1])
  })

  it('holds the answer to 88 of 100 questions with search by meaning', () => {
    expect(toldOf(questions(), true)).toBeGreaterThanOrEqual(88)
  })

  it('holds the answer to 70 of 100 questions by the words alone', () => {
    expect(toldOf(questions(), false)).toBeGreaterThanOrEqual(70)
  })

  it('is found nearly as well in Indonesian as in English', () => {
    const [id, en] = ['id', 'en'].map((language) => toldOf(questions().filter((one) => one.language === language), true))
    expect(Math.abs(id - en)).toBeLessThanOrEqual(10)
  })

  it('is never said to be far away when it was found', () => {
    for (const isByMeaning of [false, true]) {
      const wrong = questions().filter(({ question, holds }) => {
        const found = find(question, isByMeaning)
        return !found.close && rankOf(found.passages, holds) < Infinity
      })
      expect(wrong.map(({ question }) => question)).toEqual([])
    }
  })

  it('is found no worse when another question was asked before it', () => {
    const all = questions()
    const isShort = ({ question }) => searchedFor(question, 'before') !== question
    expect(all.filter(isShort).length).toBeGreaterThan(10)
    let [asked, first, after] = [0, 0, 0]
    all.forEach((one, nth) => {
      if (!isShort(one)) return
      const alone = find(one.question, false)
      // Others of the list, about other things.
      for (const step of [7, 14, 21, 28, 35]) {
        const other = all[(nth + step) % all.length]
        const found = find(one.question, false, other.question)
        if (alone.close) expect([one.question, other.question, found.close]).toEqual([one.question, other.question, true])
        asked += 1
        if (rankOf(alone.passages, one.holds) < Infinity) first += 1
        if (rankOf(found.passages, one.holds) < Infinity) after += 1
      }
    })
    // What the question before it finds stands among them, and may push one out.
    expect((100 * (first - after)) / asked).toBeLessThanOrEqual(5)
  })
})
