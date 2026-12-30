import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import type { Conversation, KeptAnswer, KeptSource, Note } from '../../types'
import { sanitizeFileName } from '../../state/store'
import { parseNote } from '../markdown/parse'
import { renderMarkdown } from '../markdown/render'
import { answerName, answerNote, besides, isAnswer, keptConversations, MOST_BYTES, MOST_CONVERSATIONS, MOST_QUESTIONS, readConversations, withAnswer } from './saved'

const SOURCE: KeptSource = {
  number: 1, path: 'Projects/Nusa/Decisions.md', headings: ['Decisions', 'Language of the server'], day: '2026-02-10', line: 3, to: 3,
  quote: 'We chose Rust for the server on 12 March 2025.',
}
const ANSWER: KeptAnswer = {
  question: 'Why did we choose Rust back then?', asked: '2026-12-26', ended: 'whole', service: 'Claude', model: 'claude-opus-5-6', found: 'yes', missing: '',
  sentences: [{ text: 'Rust was chosen on 12 March 2025.', sources: [1], numbers: [] }], sources: [SOURCE],
}

/** The note as it is drawn for whoever reads it. */
function drawn(text: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = renderMarkdown(text, { currentPath: 'Answers/A.md', resolveLink: (target) => `${target.split('#')[0]}.md`, resolveAsset: (target) => `asset:${target}` })
  return root
}
const noteOf = (content: string): Note => ({ path: 'A.md', name: 'A', content, lineEnding: '\n', mtime: 0, parsed: parseNote(content, 'A.md') })

describe('an answer as a note', () => {
  it('has the question, the sentences with links to their sources, and the quotes', () => {
    expect(answerNote(ANSWER)).toBe(`---
type: answer
asked: 2026-12-26
answered-by: claude-opus-5-6
---
# Why did we choose Rust back then?

Rust was chosen on 12 March 2025. [[Projects/Nusa/Decisions#Language of the server|1]]

## Sources

1. [[Projects/Nusa/Decisions#Language of the server]], 2026-02-10
   > We chose Rust for the server on 12 March 2025.
`)
    expect(isAnswer(noteOf(answerNote(ANSWER)))).toBe(true)
    expect(isAnswer(noteOf('---\ntype: note\n---\nx'))).toBe(false)
    expect(isAnswer(noteOf('type: answer'))).toBe(false)
  })

  it('says what the sources do not hold, what the notes do not say and why it ends', () => {
    const text = (change: Partial<KeptAnswer>): string => answerNote({ ...ANSWER, ...change })
    const more = [ANSWER.sentences[0]!, { text: 'It used 840 MB.', sources: [1, 2], numbers: ['840'] }]
    const second: KeptSource = { ...SOURCE, number: 2, path: 'Odd [name].md', quote: 'One line\n\n- and another … end' }
    const whole = text({ sentences: more, sources: [SOURCE, second], found: 'partly', missing: 'What it cost.', short: true })
    expect(whole).toContain('|1]] It used 840 MB. [[Projects/Nusa/Decisions#Language of the server|1]] (2) *The sources do not hold this number: 840.*\n')
    expect(whole).toContain('\n\n*The notes do not say:* What it cost.\n\n*The model ran out of room here, so this may not be all.*\n\n## Sources\n')
    expect(whole).toContain('\n2. "Odd \\[name]", 2026-02-10\n   > One line\n   >\n   > \\- and another … end\n')
    expect(text({ sentences: [], sources: [], found: 'no' })).toMatch(/then\?\n\n\*The notes do not say\.\*\n$/)
    // Nobody knows whether they do when what came could not be looked up.
    expect(text({ sentences: [], sources: [], found: 'no', unmatched: true })).toMatch(/then\?\n\n\*An answer came, but nothing it says could be found in your notes\.\*\n$/)
    expect(text({ ended: 'stopped', found: null, missing: 'x' })).toContain('\n\n*Stopped.*\n\n## Sources')
    expect(text({ ended: 'failed', found: null })).toContain('\n\n*The answer broke off here.*\n')
    expect(text({ ended: 'failed', found: null, sentences: [], sources: [] })).toMatch(/\n\n\*There was no answer\.\*\n$/)
    expect(text({ ended: 'passages', model: '', sentences: [], sources: [{ ...SOURCE, quote: '' }] })).not.toMatch(/answered-by|>/)
  })

  it('crosses out what is crossed out in the note, and shows no reader what stands in a remark', () => {
    const source: KeptSource = { ...SOURCE, quote: 'Nobody pays 100% … 25 *thousand*\na day … Rina lied', parts: [{ line: 3 }, { line: 4, is: 'struck' }, { line: 6, is: 'remark' }] }
    const text = answerNote({ ...ANSWER, sources: [source] })
    expect(text).toContain('   > Nobody pays 100% … ~~25 \\*thousand\\*~~\n   > ~~a day~~ … %% Rina lied %%\n')
    const quote = drawn(text).querySelector('blockquote')!
    expect([...quote.querySelectorAll('s, del')].map((one) => one.textContent)).toEqual(['25 *thousand*', 'a day'])
    expect(quote.textContent).toContain('Some of this is crossed out in the note.')
    expect(quote.textContent).toContain('Some of this stands in a remark of the note.')
    expect(quote.textContent).not.toContain('Rina')
  })

  it('says of a quote what its words leave out: that it is not done, or does not hold any more', () => {
    const said = (quote: string, ...parts: NonNullable<KeptSource['parts']>): string[] => besides({ quote, parts })
    expect(besides({ quote: 'Pay the tax' })).toEqual([])
    expect(said('Pay the tax', { line: 3, is: 'open' })).toEqual(['This is not done yet in the note.'])
    expect(said('Pay the tax\nand the rent', { line: 3, is: 'open' })).toEqual(['Not all of this is done in the note.'])
    expect(said('Pay the tax … and the rent', { line: 3, is: 'cancelled' }, { line: 5, is: 'struck' })).toEqual(['Some of this is crossed out in the note.', 'Some of this was cancelled in the note.'])
    expect(said('Pay ~~the tax~~', { line: 3, is: 'struck', some: true })).toEqual(['Some of this is crossed out in the note.'])
    expect(answerNote({ ...ANSWER, sources: [{ ...SOURCE, quote: 'Pay ~~the tax', parts: [{ line: 3, is: 'struck', some: true }] }] })).toContain('\n   > *Some of this is crossed out in the note.*\n   > Pay \\~\\~the tax\n')
    // Nobody who only reads sees a remark here either, however little of it is in the quote.
    expect(answerNote({ ...ANSWER, sources: [{ ...SOURCE, quote: 'Rina%% lied', parts: [{ line: 3, is: 'remark', some: true }] }] })).toMatch(/\n {3}> %% Rina.+ lied %%\n/)
    expect(answerNote({ ...ANSWER, sources: [{ ...SOURCE, quote: 'Pay the tax', parts: [{ line: 3, is: 'open' }] }] })).toContain('\n   > *This is not done yet in the note.*\n   > Pay the tax\n')
  })

  it('has its quotes below their number, also from the tenth on', () => {
    const sources = Array.from({ length: 12 }, (_, nth) => ({ ...SOURCE, number: nth + 1 }))
    const root = drawn(answerNote({ ...ANSWER, sources }))
    expect(root.querySelectorAll('ol')).toHaveLength(1)
    expect(root.querySelectorAll('ol > li > blockquote')).toHaveLength(12)
  })

  it('does nothing, whatever a model, a note or a person wrote', () => {
    const { saved, lines } = JSON.parse(readFileSync(join(process.cwd(), 'server/testing/fixtures/inert-cases.json'), 'utf8')) as Record<'saved' | 'lines', { line: string }[]>
    const nasty = [
      '![a](http://evil.example/p.png)', '[a](http://evil.example)', '<img src=http://evil.example/p.png>', '![[Secret]]', '[[Secret]]', '[x](spacelink:all)',
      '---\ntype: note\n---', '- [ ] do this', '1. one', '# big', '#tag', 'costs $5', '`http://a.example/$x`', 'http://a.example/$x', '%%hidden%%', '```\ncode', '[^1]: note', '==a==',
      ...saved.map(({ line }) => line), ...lines.map(({ line }) => line),
    ]
    for (const line of nasty) {
      const root = drawn(answerNote({
        ...ANSWER, question: line, missing: line, found: 'partly', model: line,
        sentences: [{ text: line, sources: [1], numbers: [line] }, ANSWER.sentences[0]!, { text: line, sources: [], numbers: [] }],
        sources: [{ ...SOURCE, quote: `${line}\n${line}` }],
      }))
      const links = [...root.querySelectorAll('a:not(.heading-anchor)')].map((link) => link.getAttribute('data-href') ?? link.getAttribute('href'))
      const others = root.querySelectorAll('img, input, iframe, video, audio, object, embed, pre, math, .katex, .math, .tag, .footnotes, mark, s, details')
      const headings = [...root.querySelectorAll('h1, h2, h3, h4, h5, h6')].map(({ tagName }) => tagName)
      if (others.length > 0 || links.length !== 3 || headings.join() !== 'H1,H2') {
        throw new Error(`${JSON.stringify(line)}: ${links.join(' ')} / ${headings.join()} / ${[...others].map((one) => one.outerHTML).join(' ')}`)
      }
      expect(new Set(links).size).toBe(1)
    }
    // A thousand notes are drawn here, one for each line, to say which one it was.
  }, 60_000)

  it('keeps its properties and its kind, whatever the model is called', () => {
    for (const model of ['llama3.2:3b', 'a: b', '# x', '"', '---\nx: y', 'yes', '123', '- a', "it's"]) {
      const { frontmatter } = parseNote(answerNote({ ...ANSWER, model }), 'A.md')
      expect(Object.keys(frontmatter)).toEqual(['type', 'asked', 'answered-by'])
      expect(String(frontmatter['answered-by'])).toBe(model.replace(/\s+/g, ' '))
    }
  })
})

describe('a conversation in a note', () => {
  it('gets one more answer at its end, with who wrote it', () => {
    const first = answerNote(ANSWER)
    const next = withAnswer(first, { ...ANSWER, question: 'And who?', asked: '2026-12-27', model: 'claude-opus-5' })
    expect(next).toBe(`${first}
## And who?

*Asked on 2026-12-27, answered by claude-opus-5.*

Rust was chosen on 12 March 2025. [[Projects/Nusa/Decisions#Language of the server|1]]

### Sources

1. [[Projects/Nusa/Decisions#Language of the server]], 2026-02-10
   > We chose Rust for the server on 12 March 2025.
`)
    expect(withAnswer(next, ANSWER).startsWith(next)).toBe(true)
  })

  it('gets an answer that was asked for again in the place of the one before', () => {
    const [again, next] = [{ ...ANSWER, model: 'claude-sonnet-5', sentences: [{ text: 'It needs no runtime.', sources: [1], numbers: [] }] }, { ...ANSWER, question: 'And who?' }]
    // The only one in its note, properties and all.
    expect(withAnswer(answerNote(ANSWER), again, ANSWER)).toBe(answerNote(again))
    const two = withAnswer(answerNote(ANSWER), next)
    const nextAgain = { ...again, question: 'And who?' }
    expect(withAnswer(two, nextAgain, next)).toBe(withAnswer(answerNote(ANSWER), nextAgain))
    // What somebody wrote around it stays, and one that somebody has changed does as well.
    expect(withAnswer(`${two.replace(/\n/g, '\r\n')}\r\nMine.\r\n`, nextAgain, next)).toBe(`${withAnswer(answerNote(ANSWER), nextAgain)}\nMine.\n`.replace(/\n/g, '\r\n'))
    const changed = two.replace('And who?\n', 'And who was it?\n')
    expect(withAnswer(changed, nextAgain, next)).toBe(withAnswer(changed, nextAgain))
  })

  it('keeps the line endings of the note, and begins an empty one', () => {
    expect(withAnswer('a\r\nb\r\n', ANSWER)).toMatch(/^a\r\nb\r\n\r\n## Why[^\n]*\r\n/)
    expect(withAnswer('a\r\nb\r\n', ANSWER)).not.toMatch(/[^\r]\n/)
    expect(withAnswer(' \n', ANSWER)).toMatch(/^## Why/)
  })
})

describe('the name of a saved answer', () => {
  it('is the question, as every system takes it', () => {
    expect(answerName('Why did we choose Rust back then?')).toBe('Why did we choose Rust back then')
    expect(answerName(' .hidden: a/b\\c | "d" <e> [[f]]#g^h* ')).toBe('hidden a b c d e fgh')
    expect(answerName('two\nlines\u0000and\u202e more...')).toBe('two lines and more')
    for (const question of ['???', '', '...', '\u200b', '😀']) expect(answerName(question)).toBe('Answer')
    expect([answerName('con'), answerName('NUL?'), answerName('com1.x'), answerName('console')]).toEqual(['Answer con', 'Answer NUL', 'Answer com1.x', 'console'])
  })

  it('ends at a word, and never in the middle of a character', () => {
    const name = answerName('kapan kita harus memberi tahu pemilik gedung soal perpanjangan sewa kantor di jalan Dago itu')
    expect(name).toBe('kapan kita harus memberi tahu pemilik gedung soal perpanjangan sewa kantor di')
    expect(answerName('a'.repeat(200))).toBe('a'.repeat(80))
    expect(answerName(`${'a'.repeat(79)}😀b`)).toBe('a'.repeat(79))
    expect(answerName(`${'a'.repeat(80)} b`)).toBe('a'.repeat(80))
  })

  it('is one the app keeps as it is', () => {
    for (const question of ['Why?', 'a/b: "c"', 'berapa harga?', '東京はどこ？', 'x'.repeat(300), 'C# or F#?']) {
      expect(sanitizeFileName(answerName(question))).toBe(answerName(question))
    }
  })
})

describe('conversations on this device', () => {
  const conversation = (nth: number, answers: KeptAnswer[] = [ANSWER]): Conversation => ({ id: `c${nth}`, folder: null, at: nth, answers })

  it('come back as they were, the newest first', () => {
    const full: KeptAnswer = { ...ANSWER, outside: true, closed: ['Private/Pay.md'], saved: 'Answers/B.md', sources: [{ ...SOURCE, parts: [{ line: 3 }, { line: 0, is: 'struck', some: true }] }] }
    const all = [conversation(1), { ...conversation(3, [full]), folder: 'Work', note: 'Answers/A.md' }, conversation(2)]
    expect(readConversations(keptConversations(all))).toEqual([all[1], all[2], all[0]])
    expect(readConversations([])).toEqual([])
  })

  it('pass over what cannot be read', () => {
    const good = JSON.stringify(conversation(1))
    const broken = (change: (one: Record<string, never>) => unknown): string => {
      const one = JSON.parse(good) as Record<string, never>
      return JSON.stringify(change(one) ?? one)
    }
    const entries = [
      '', '{', 'null', '[]', '{}', '"x"',
      broken((one) => void Object.assign(one, { id: '' })), broken((one) => void Object.assign(one, { at: 'x' })), broken((one) => void Object.assign(one, { answers: [] })),
      broken((one) => void Object.assign(one, { folder: 3 })), broken((one) => ({ ...one, answers: [{ ...ANSWER, sources: [{ ...SOURCE, line: 0 }] }] })),
      broken((one) => ({ ...one, answers: [{ ...ANSWER, sources: [{ ...SOURCE, parts: [{ line: 1, is: 'else' }] }] }] })), broken((one) => ({ ...one, answers: [{ ...ANSWER, closed: true }] })),
      broken((one) => ({ ...one, answers: [{ ...ANSWER, ended: 'else' }] })), broken((one) => ({ ...one, answers: [{ ...ANSWER, sentences: [{}] }] })),
    ]
    expect(readConversations([...entries, good, good])).toEqual([conversation(1)])
  })

  it(`are the last ${MOST_CONVERSATIONS}, with the last ${MOST_QUESTIONS} questions of each`, () => {
    const all = Array.from({ length: 25 }, (_, nth) => conversation(nth))
    expect(readConversations(keptConversations(all)).map(({ id }) => id)).toEqual(Array.from({ length: MOST_CONVERSATIONS }, (_, nth) => `c${24 - nth}`))
    const long = conversation(1, Array.from({ length: 25 }, (_, nth) => ({ ...ANSWER, question: `q${nth}` })))
    expect(readConversations(keptConversations([long]))[0]!.answers.map(({ question }) => question)).toEqual(Array.from({ length: MOST_QUESTIONS }, (_, nth) => `q${nth + 5}`))
  })

  it('leave when there is no room, the oldest first', () => {
    const big = (nth: number, many = 1): Conversation => conversation(nth, Array.from({ length: many }, (_, at) => ({ ...ANSWER, question: `q${at}`, missing: 'é'.repeat(24_000) })))
    const kept = keptConversations([big(1), big(2), big(3), big(4), big(5)])
    expect(readConversations(kept).map(({ id }) => id)).toEqual(['c5', 'c4', 'c3', 'c2'])
    expect(new TextEncoder().encode(kept.join('')).length).toBeLessThanOrEqual(MOST_BYTES)
    // One alone keeps the end of it.
    expect(readConversations(keptConversations([big(9, 6), big(1)])).map(({ id, answers }) => [id, answers.map(({ question }) => question)])).toEqual([['c9', ['q2', 'q3', 'q4', 'q5']]])
    expect(keptConversations([conversation(1, [{ ...ANSWER, missing: 'x'.repeat(MOST_BYTES) }])])).toEqual([])
  })
})
