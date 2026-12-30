import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { AI_APPS, askLink, askText, LONGEST_QUESTION, questionOf } from './aiApps'

const TEXT =
  'why Rust? - Answer from my SpaceLink notes: use the tool recall with cite, put the source beside each sentence, and say so when the notes do not say.'

describe('the AI apps', () => {
  it('are those the memory knows, by the same ids and names', () => {
    const rust = readFileSync(join(process.cwd(), 'crates/spacelink-memory/src/app.rs'), 'utf8')
    const table = rust.slice(rust.indexOf('const KNOWN'), rust.indexOf('];'))
    const known = [...table.matchAll(/\("[^"]+", "([^"]+)", "([^"]+)"\)/g)].map(([, id, name]) => ({ id, name }))
    expect([...new Set(known.map(({ id }) => id))].sort()).toEqual(AI_APPS.map(({ id }) => id).sort())
    for (const { id, name } of AI_APPS) expect(known).toContainEqual({ id, name })
  })

  it('are opened with a text that is ready, where they take one', () => {
    expect(askText(' why\nRust? ')).toBe(TEXT)
    expect(askLink('claude', 'why Rust?', false)).toBe(`claude://claude.ai/new?q=${encodeURIComponent(TEXT)}`)
    expect(askLink('codex', 'why Rust?', false)).toBe(`codex://new?prompt=${encodeURIComponent(TEXT)}`)
    expect(askLink('claude-code', 'why Rust?', false)).toBe(`claude-cli://open?q=${encodeURIComponent(TEXT)}`)
    expect(AI_APPS.flatMap(({ opens }) => opens ?? []).sort()).toEqual(['claude', 'claude-code', 'codex'])
  })

  it('are named to the desktop app with the question alone', () => {
    expect(askLink('claude', 'a & b # c? 😀', true)).toBe('spacelink-ask:claude?question=a%20%26%20b%20%23%20c%3F%20%F0%9F%98%80')
  })

  it('get a question on one line, no longer than it may be, that can be sent', () => {
    expect(questionOf(' a\t\u0000\r\n b\u0085c ')).toBe('a b c')
    expect(questionOf(' \n ')).toBe('')
    expect(questionOf(`${'a'.repeat(LONGEST_QUESTION - 1)}😀`)).toBe('a'.repeat(LONGEST_QUESTION - 1))
    expect(questionOf('a'.repeat(5_000))).toHaveLength(LONGEST_QUESTION)
    for (const half of ['\ud83d', '\ude00', 'a\ud83d b']) expect(() => askLink('codex', half, true)).not.toThrow()
    expect(questionOf('a\ud83d b😀')).toBe('a b😀')
  })
})
