// @vitest-environment node
/** What a model is told when somebody asks their notes, and what of its answer is let through. */
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import {
  bare, earlierOf, endingOf, find, INSTRUCTIONS, isAnswer, judgeOf, messageFor, missingNumbers, oneLine, pairsOf, questionOf, quoted, readPassage,
  Scanner, SCHEMA, sentencesOf, tokens, withForm,
} from './ask.mjs'

const read = (/** @type {string} */ name) => JSON.parse(readFileSync(new URL(`./testing/fixtures/${name}.json`, import.meta.url), 'utf8'))
const prompt = read('ask-prompt')
const check = read('ask-check')

describe('what is sent', () => {
  it('has these instructions and this form, letter by letter', () => {
    expect(INSTRUCTIONS).toBe(prompt.instructions)
    expect(JSON.stringify(SCHEMA)).toBe(JSON.stringify(prompt.schema))
    expect(withForm(INSTRUCTIONS, SCHEMA)).toBe(prompt.plain)
  })

  it('has the passages, the pairs, the questions before and the question', () => {
    for (const { about, mark, room, ask, gives } of prompt.messages) expect(messageFor(ask, mark, room), about).toEqual(gives)
  })

  it('counts tokens as search by meaning does', () => {
    for (const { about, text, tokens: is } of prompt.tokens) expect(tokens(text), about).toBe(is)
  })

  it('takes a question that is one', () => {
    for (const { about, question, taken } of prompt.questions) expect(questionOf(question) !== null, about).toBe(taken)
    expect(questionOf(' why\u0000\u2028\n Rust?\u0085')).toBe('why Rust?')
  })

  it('takes the last four questions before it, and passes over what is none', () => {
    expect(earlierOf(['one', 7, ' two\n', null, '', 'three', 'four', 'five'])).toEqual(['two', 'three', 'four', 'five'])
    expect(earlierOf(['x'.repeat(1001)])).toEqual(['x'.repeat(1000)])
    for (const none of [undefined, null, 'one', { 0: 'one' }]) expect(earlierOf(none)).toEqual([])
  })

  it('takes pairs of what is there, each once and twelve at most', () => {
    const numbers = [1, 2, 3, 4, 5, 6]
    expect(pairsOf([[2, 1], [1, 2], [2, 1], [3, 3], [7, 1], ['1', 2], [1], null, 'x'], numbers, true)).toEqual([[2, 1], [1, 2]])
    expect(pairsOf([[2, 1], [1, 2], [3, 1]], numbers, false)).toEqual([[1, 2], [1, 3]])
    expect(pairsOf(numbers.flatMap((a) => numbers.map((b) => [a, b])), numbers, true)).toHaveLength(12)
    for (const none of [undefined, null, 'x', {}]) expect(pairsOf(none, numbers, true)).toEqual([])
  })
})

describe('a passage', () => {
  it('is read with its headings and its day', () => {
    for (const { about, gives, ...place } of prompt.reading) expect(readPassage(place), about).toEqual(gives)
  })

  const lines = (/** @type {string} */ note, from = 1, to = from) => readPassage({ path: 'A.md', note, changed: '2026-09-01', from, to })

  it('is put together, without the mark at the beginning of a file', () => {
    expect(lines('\ufeff# Cafe\u0301\nCafe\u0301', 2)).toMatchObject({ headings: ['Café'], text: 'Café' })
    expect(lines('\ufeff---\r\ndate: 2026-02-10\r\n---\r\nx\r\n', 4, 9)).toMatchObject({ date: '2026-02-10', to: 4, text: 'x' })
    expect(lines('', 1)).toMatchObject({ text: '' })
  })

  it('knows a heading from what looks like one', () => {
    const above = (/** @type {string} */ line) => lines(`${line}\nx`, 2)?.headings
    expect(above('## C# ##')).toEqual(['C#'])
    expect(above('# C#')).toEqual(['C#'])
    expect(above('#\tTab')).toEqual(['Tab'])
    expect(above('# ##')).toEqual([])
    expect(above('#')).toEqual([])
    expect(above(' # not at the beginning')).toEqual([])
    expect(lines('~~~\n```\n# in it\n~~~\n# after\nx', 6)?.headings).toEqual(['after'])
    expect(lines('````\n```\n# in it\n````\n# after\nx', 6)?.headings).toEqual(['after'])
  })

  it('is read in no time, however odd the line is', () => {
    const began = performance.now()
    lines(`# a${' '.repeat(200_000)}b\n${'#'.repeat(200_000)}\nx`, 3)
    expect(performance.now() - began).toBeLessThan(1000)
  })

  it('is no answer that somebody kept', () => {
    expect(['answer', '"answer"', "'Answer' ", 'answer  '].map((type) => isAnswer(`---\ntype: ${type}\n---\nx`))).toEqual([true, true, true, true])
    expect(['---\ntype: answers\n---', '---\nkind: answer\n---', 'type: answer', '---\ntype: answer', '---\n\n---\ntype: answer'].map(isAnswer))
      .toEqual([false, false, false, false, false])
  })
})

describe('the check', () => {
  it('compares without marks, capitals and typography', () => {
    for (const { about, text, is } of check.bare) expect(bare(text).out.join(''), about).toBe(is)
  })

  it('finds a quote where it stands, in the letters of the note', () => {
    for (const { about, passage, quote, stands, line, to } of check.quotes) {
      const found = find(bare(passage), quoted(quote))
      expect(found && !found.cut ? found.parts : null, about).toEqual(stands)
      if (stands !== null) expect([found?.line, found?.to], about).toEqual([line, to])
    }
  })

  it('takes no quote that has lost its "not", or is crossed out', () => {
    for (const { about, passage, quote, cut } of check.cut) expect(find(bare(passage), quoted(quote))?.cut, about).toBe(cut)
    for (const word of check.words.nots) {
      expect(find(bare(`Kasir ${word} boleh menghapus transaksi.`), quoted('boleh menghapus transaksi'))?.cut, word).toBe(true)
    }
  })

  it('names the numbers that no source has', () => {
    for (const { about, text, sources, numbers } of check.numbers) expect(missingNumbers(text, sources), about).toEqual(numbers)
    for (const [word, number] of [...Object.entries(check.words.numbers), ...Object.entries(check.words.months)]) {
      const isAlsoWord = ['may', 'mar'].includes(word)
      expect(missingNumbers(`It is ${number}.`, [`It is ${word}.`]), word).toEqual(isAlsoWord ? [String(number)] : [])
      expect(missingNumbers(`On ${number}/7.`, [`On ${word} 7.`]), word).toEqual([])
    }
    for (const word of Object.keys(check.words.numbers)) expect(missingNumbers(`It is ${word}.`, ['']), word).toEqual([])
  })

  const notes = check.notes.map((/** @type {object} */ note, /** @type {number} */ at) => ({ number: at + 1, ...note }))
  it('lets a sentence through, or says why not', () => {
    const judge = judgeOf(notes)
    for (const { about, sentence, gives } of check.sentences) expect(judge(sentence), about).toEqual(gives)
    for (const none of [null, 7, 'x', [], undefined]) expect(judge(none)).toEqual([])
  })

  it('goes by the number of a passage, also when some were not sent', () => {
    const judge = judgeOf([notes[3], notes[0]])
    const sentence = (/** @type {number} */ passage) => judge({ text: 'Rust was chosen.', sources: [{ passage, quote: 'We chose Rust for the server' }] })
    expect(sentence(1)).toMatchObject([{ sources: [{ passage: 1, line: 5 }] }])
    expect(sentence(2)).toMatchObject([{ sources: [{ passage: 4, line: 3 }] }])
  })

  it('makes one line of a sentence, and none that is too long', () => {
    const judge = judgeOf(notes)
    expect(judge({ text: 'Rust\u0007 was\n\nchosen.' })).toEqual([{ left: 'Rust was chosen.', why: 'none' }])
    expect(judge({ text: '😀'.repeat(1001) })).toEqual([{ left: '😀'.repeat(1000), why: 'none' }])
  })

  it('takes a text for as many sentences as it has', () => {
    for (const { about, text, sentences } of check.split) expect(sentencesOf(text), about).toEqual(sentences)
  })

  it('is done in no time, whatever a model or a note says', () => {
    const odd = ['[', '[a](', '[[', '[[a|', '[a', '(', '*', '...', "n't ", 'not ', 'a ', 'a. ', 'kasir ... ', '1,', '_', '. A', '~~', '~~a', '~~a ', '`~', '<s>', '<s a', '</s>', '`~~a\n\n', '~~~\n']
    const judge = judgeOf(Array.from({ length: 24 }, (_, at) => ({ number: at + 1, path: 'A.md', headings: [], date: null, text: odd[at % odd.length].repeat(4000).slice(0, 4000) })))
    for (const one of odd) {
      const began = performance.now()
      const quote = one.repeat(20_000).slice(0, 20_000)
      judge({ text: one.repeat(1000), sources: [{ passage: 1, quote }, { passage: 1, quote: quote.slice(0, 1900) }, { passage: 1, quote: one.repeat(1_000_000) }] })
      bare(one.repeat(100_000).slice(0, 100_000))
      expect(performance.now() - began, one).toBeLessThan(1500)
    }
  })
})

describe('an answer that is still being written', () => {
  /** @param {string[]} pieces */
  function through(pieces) {
    const scanner = new Scanner()
    const sentences = pieces.flatMap((piece) => scanner.push(piece))
    return { sentences, ...scanner.end() }
  }

  it('comes to the same, wherever it is cut', () => {
    for (const { about, text, gives } of check.streams) {
      expect(through([text]), about).toEqual(gives)
      expect(through([...text]), `${about}, letter by letter`).toEqual(gives)
      for (let at = 1; at < text.length; at += 1) {
        expect(through([text.slice(0, at), '', text.slice(at)]), `${about}, cut at ${at}`).toEqual(gives)
      }
    }
  })

  it('gives a sentence as soon as its last bracket is there', () => {
    const text = '{"found":"yes","sentences":[{"text":"a"} , {"text":"b"}],"missing":""}'
    const scanner = new Scanner()
    const ended = [...text].flatMap((letter, at) => scanner.push(letter).map(() => at))
    expect(ended).toEqual([text.indexOf('}'), text.lastIndexOf('}]')])
  })

  it('reads a long one in small pieces without reading it over and over', () => {
    const scanner = new Scanner()
    const began = performance.now()
    scanner.push('{"sentences":[],"missing":"')
    for (let at = 0; at < 100_000; at += 1) scanner.push('twenty letters or so')
    scanner.push('"}')
    expect(scanner.end().missing).toHaveLength(2_000_000)
    expect(performance.now() - began).toBeLessThan(5000)
  })

  it('ends with what passed, and not with what it claims', () => {
    for (const { about, said, passed, left = 0, gives } of check.ends) expect(endingOf(said, passed, left), about).toEqual(gives)
    // The app puts "The notes do not say" before it, which would be wrong below a whole answer.
    for (const found of ['yes', null, 'maybe']) expect(endingOf({ found, missing: 'When it was launched.' }, 1, 0)).toEqual({ found: 'yes', missing: '' })
  })
})

it('puts a text on one line', () => {
  expect(oneLine('\u0000 a\t\r\n\u001fb\u2029c\u00a0\u3000d\u009f')).toBe('a b c d')
})
