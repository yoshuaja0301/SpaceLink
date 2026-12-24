import { afterEach, describe, expect, it, vi } from 'vitest'

import { readAddress } from '../appAddress'
import { appBookmarklet } from './appBookmarklet'

/** Run it in a page, with a `location` and a clipboard of our own, and say where it goes. */
function run(page: { title: string; url?: string; selected?: string; text?: string }): { href: string; copied: string[] } {
  const code = decodeURIComponent(appBookmarklet().replace('javascript:', ''))
  const location = { href: page.url ?? 'https://example.org/a' }
  const copied: string[] = []
  const navigator = { clipboard: { writeText: async (text: string) => void copied.push(text) } }
  const body = { innerText: page.text ?? '' }
  const document = { title: page.title, body, querySelector: () => null, execCommand: vi.fn() }
  new Function('document', 'location', 'navigator', 'getSelection', code)(document, location, navigator, () => page.selected ?? '')
  return { href: location.href, copied }
}

afterEach(() => vi.restoreAllMocks())

describe('the bookmark for the desktop app', () => {
  it('is one address without a sign a page of settings could trip over', () => {
    expect(appBookmarklet()).toMatch(/^javascript:[\w%.!~*'()-]+$/)
  })

  it('hands over what is selected', () => {
    const { href, copied } = run({ title: 'Beds & more', selected: ' 50% of\nit ' })
    expect(readAddress(href)).toEqual({ action: 'clip', title: 'Beds & more', url: 'https://example.org/a', text: '50% of\nit', cut: false })
    expect(copied).toEqual([])
  })

  it.each([
    ['a long selection', { title: 'Beds', selected: 'x'.repeat(5000) }, 'x'.repeat(5000)],
    ['nothing selected', { title: 'Beds', text: 'All of it' }, 'All of it'],
  ])('puts %s on the clipboard and says so', (_what, page, copy) => {
    const { href, copied } = run(page)
    expect(readAddress(href)).toEqual({ action: 'clip', title: 'Beds', url: 'https://example.org/a', cut: true })
    expect(copied).toEqual([copy])
  })

  it('stays short and ends, whatever the page calls itself', () => {
    const { href } = run({ title: '😀'.repeat(2_000_000), url: `https://example.org/${'x'.repeat(9000)}`, selected: 'x'.repeat(9000) })
    expect(href.length).toBeLessThanOrEqual(2000)
    expect(readAddress(href)).toMatchObject({ action: 'clip', url: '', cut: true })
  })
})
