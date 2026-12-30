import { describe, expect, it } from 'vitest'

import cases from './alike-cases.json'
import { alike, asked, COMMON, fold, tokens, wordsOf } from './words'

describe('the words of a question and of a note', () => {
  it('has the common words of the memory', () => {
    expect([...COMMON].sort()).toEqual([...cases.common].sort())
  })

  it('reads the words of a text as the memory does', () => {
    for (const { text, words } of cases.words) expect(wordsOf(text), JSON.stringify(text)).toEqual(words)
  })

  it('looks for the same words of a question', () => {
    for (const one of cases.asked) expect(asked(one.question), one.question).toEqual(one.asked)
  })

  it('says as much of how well a word answers another', () => {
    for (const [want, word, worth] of cases.alike as [string, string, number][]) {
      expect(alike(want, word), `${want} / ${word}`).toBe(worth)
    }
  })

  it('and of a whole text', () => {
    for (const { question, text, worth } of cases.answers) {
      const words = wordsOf(text)
      const sum = asked(question).reduce((all, want) => all + Math.max(0, ...words.map((word) => alike(want, word))), 0)
      expect(Math.round(sum * 10) / 10, `${question} / ${text}`).toBe(worth)
    }
  })

  it('folds a text the same whether or not its accents are apart', () => {
    expect(fold('Café')).toBe('cafe')
    expect(fold('Cafe\u0301')).toBe('cafe')
    expect(fold('PLAIN')).toBe('plain')
  })

  it('counts tokens rather too high than too low', () => {
    expect(tokens('')).toBe(0)
    expect(tokens('1234567')).toBe(2)
    expect(tokens('12345678')).toBe(3)
    expect(tokens('茶が')).toBe(2)
    // One sign, though JavaScript counts it as two.
    expect(tokens('😀')).toBe(1)
  })
})
