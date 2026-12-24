/**
 * Every case is in `appAddress.cases.json`. The desktop app reads those that
 * begin with `spacelink://` as well: `fragment` is what it hands over to the
 * window, and null what it does not hand over.
 */
import { describe, expect, it } from 'vitest'
import { readAddress, writeAddress, type AppAddress } from './appAddress'
import cases from './appAddress.cases.json'

const HOME = 'https://notes.example/'

describe('the cases', () => {
  it.each(cases as { raw: string; result: unknown; fragment?: string | null }[])('$raw', ({ raw, result, fragment }) => {
    const read = readAddress(raw)
    expect(read).toStrictEqual(result)
    if (typeof fragment === 'string') expect(readAddress(fragment)).toStrictEqual(result)
    if (read === null || read === 'unknown') return
    const written = writeAddress(read, HOME)
    expect(written.startsWith(`${HOME}#/${read.action}`)).toBe(true)
    expect(readAddress(written.slice(HOME.length))).toStrictEqual(result)
    if (read.action !== 'shared') expect(readAddress(writeAddress(read, 'spacelink://'))).toStrictEqual(result)
  })
})

describe('what is too long', () => {
  const a = (length: number): string => 'a'.repeat(length)

  it('is cut where it is text, and says so', () => {
    expect(readAddress(`#/new?text=${a(100_000)}`)).toMatchObject({ text: a(100_000), cut: false })
    expect(readAddress(`#/new?text=${a(100_001)}`)).toMatchObject({ text: a(100_000), cut: true })
    expect(readAddress(`#/add?daily=1&text=${a(100_001)}`)).toMatchObject({ text: a(100_000), cut: true })
    expect(readAddress(`#/clip?text=${a(200_001)}`)).toMatchObject({ text: a(200_000), cut: true })
  })

  it('is never cut in the middle of a character', () => {
    expect(readAddress(`#/new?text=${a(99_999)}😀b`)).toMatchObject({ text: a(99_999), cut: true })
  })

  it('is cut or left out without a word in the title and the address of a page', () => {
    expect(readAddress(`#/clip?title=${a(301)}&url=https://example.org/${a(2_000)}&html=x`)).toStrictEqual({
      action: 'clip', title: a(300), url: '', html: 'x', cut: false,
    })
  })

  it.each([
    ['open?path=', 1_000], ['open?path=a&heading=', 500], ['open?path=a&block=', 500], ['new?folder=', 1_000],
    ['new?name=', 200], ['search?q=', 500], ['clip?html=', 200_000], ['daily?vault=', 200],
  ])('cannot be read in any other part: %s', (start, most) => {
    expect(readAddress(`#/${start}${a(most)}`)).toMatchObject({ action: start.split('?')[0] })
    expect(readAddress(`#/${start}${a(most + 1)}`)).toBeNull()
  })
})

describe('a link that is made', () => {
  it('leads to the note, on the web and on a computer', () => {
    const plan: AppAddress = { action: 'open', path: 'Work/Plan (new)*.md', vault: 'Home' }
    expect(writeAddress(plan, HOME)).toBe('https://notes.example/#/open?path=Work%2FPlan%20%28new%29%2A.md&vault=Home')
    expect(writeAddress(plan, 'spacelink://')).toBe('spacelink://open?path=Work%2FPlan%20%28new%29%2A.md&vault=Home')
  })

  it('is made of any name a file can have', () => {
    expect(readAddress(writeAddress({ action: 'open', path: 'a\uD800+&=#?%.md' }, ''))).toStrictEqual({
      action: 'open', path: 'a\uFFFD+&=#?%.md',
    })
  })
})

describe('any address', () => {
  it('is read without a fault, and never leads out of the vault', () => {
    let seed = 11
    const random = (below: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff
      return (seed >> 8) % below
    }
    const pick = <T>(all: readonly T[]): T => all[random(all.length)]!
    const starts = ['#/', '#/', '#/', 'spacelink://', '#', '']
    const actions = ['open', 'new', 'add', 'daily', 'search', 'clip', 'shared', 'safe', 'run', '', 'open/', 'toString']
    const names = ['path', 'path', 'heading', 'block', 'folder', 'name', 'text', 'daily', 'q', 'title', 'url', 'html', 'cut', 'vault', 'token', 'server', '__proto__']
    const bits = ['a', 'Plan', '.', '..', '/', '%2F', '%2e', '%2E%2e', '\\', '%5c', '%00', '%', '%E2%80', '%C0%AE', '%uD800', '\uD800', '😀', '+', ' ', '%0A', '\n', '1', '&', '=', '#', '?', ';', '%25', '%252e']
    const parts = (): string => Array.from({ length: random(7) }, () => pick(bits)).join('')
    let readable = 0
    for (let made = 0; made < 2_000; made += 1) {
      const query = Array.from({ length: random(5) }, () => `${pick(names)}=${parts()}`).join('&')
      const raw = `${pick(starts)}${pick(actions)}?${query}${random(4) === 0 ? '&token=geheim&server=geheim' : ''}`
      const read = readAddress(raw)
      if (read === null || read === 'unknown') continue
      readable += 1
      const { path, to, folder, name } = read as { path?: string; to?: { path?: string }; folder?: string; name?: string }
      for (const place of [path, to?.path, folder, name]) {
        if (place === undefined) continue
        expect({ raw, place }).toEqual({ raw, place: expect.not.stringMatching(/\.\.|\\|^\/|(?:^|\/)\s*\.|[\0-\x1f]/) })
      }
      const again = writeAddress(read, '')
      expect({ raw, read: readAddress(again) }).toStrictEqual({ raw, read })
      if (!/geheim/.test(query)) expect(again).not.toMatch(/geheim|token=|server=/)
      expect(Object.keys(read)).not.toContain('token')
    }
    expect(readable).toBeGreaterThan(300)
  })

  it('is read soon, however long it is', () => {
    const start = performance.now()
    for (const part of ['%', '%41', '&', '\r', ' ', '.', '/', 'a=b&', '%0A', '\uD800']) {
      for (const before of ['#/new?text=', '#/open?path=', '#/clip?title=', '#/clip?url=https://', '#/']) readAddress(before + part.repeat(500_000))
    }
    expect(performance.now() - start).toBeLessThan(10_000)
  }, 20_000)
})
