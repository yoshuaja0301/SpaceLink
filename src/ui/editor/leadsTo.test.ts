/**
 * A link opens the same address from the editor and from the reading view,
 * however it is typed: with entities, escapes, spaces and signs in percent.
 */
import { describe, expect, it } from 'vitest'

import { renderMarkdown } from '../../core/markdown/render'
import { leadsTo } from './leadsTo'
import { computeDecorationRanges } from './markdownDecorations'

/** What the editor marks as the address of the first link, or undefined. */
const marked = (note: string): string | undefined =>
  computeDecorationRanges(note, 0, [], () => null, true).find(({ kind }) => kind === 'link')?.value

/** Where the reading view leads: to the web, or to a name in the vault. */
function reads(note: string): { web: string } | { vault: string } | null {
  const page = document.createElement('div')
  page.innerHTML = renderMarkdown(note, { currentPath: 'a.md', resolveLink: () => null })
  const link = [...page.querySelectorAll('a')].find((one) => one.textContent === 'words')
  if (!link) return null
  if (link.dataset.app !== undefined) return { web: link.dataset.app }
  return link.classList.contains('external-link') ? { web: link.getAttribute('href') ?? '' } : { vault: link.dataset.href ?? '' }
}

const HOSTS = ['https://x.example/', 'http://x.example:8080/', 'HTTPS://X.Example/', 'https://bücher.example/', 'https://user@x.example/', 'mailto:a@x.example', 'tel:+62', 'spacelink:search?q=']
const TAILS = [
  '', 'a', '?a=1&amp;b=2', '?a=1&b=2', '?a=1&copy=2', '?a=1&copy;=2', '&#38;', '&#x26;', '&lt;b&gt;', '&quot;', '&nbsp;', '&notaname;',
  'a\\_b', 'a\\\\b', 'a\\(b', 'a\\)b', 'a\\(b\\)c', '\\*\\*', '\\&amp;', 'a\\b', 'a\\', '(a)', 'a(b)c(d)', '100%', '%20', '%2520', '%zz', '%c3%a9', '%C3', '%2F%2f',
  'é', '日本', '😀', '~a_b_c*d*', '#part', '#a%20b', '?q=[a]', 'a|b', "it's", 'a"b', '`b`', '$1$2', '%25%25', '%%b%%c', '==a==', '#tag', '{a}', '^b', 'a;b,c',
]
const SHUT = [
  'javascript:alert(1)', 'JavaScript:alert(1)', 'javascript&colon;alert(1)', 'javascript&#58;alert(1)', 'javascript\\:alert(1)', 'java&Tab;script:alert(1)', 'java&NewLine;script:alert(1)', '&#106;avascript:alert(1)',
  '<javascript:alert(1)>', '< javascript:alert(1)>', '<java&#9;script:alert(1)>', '&#1;javascript:alert(1)', '%6aavascript:alert(1)', 'javascript%3Aalert(1)', 'java%%x%%script:alert(1)', 'javascript:https://x.example/a',
  'vbscript:a', 'data:text/html,a', 'data&colon;text/html,a', 'data:image/png;base64,AA', 'file:///etc/passwd', 'file&colon;///etc/passwd', 'f\\ile:///a', 'blob:https://x.example/1', 'blob&colon;https://x.example/1',
  '//x.example/a', '\\/\\/x.example/a', '&#47;&#47;x.example/a', '&sol;/x.example/a', '</&sol;x.example/a>',
]
/** What the editor lets a browser open. */
const OPENS = /^(?:https?:|mailto:)/i

describe('where a link in the editor leads', () => {
  const addresses = HOSTS.flatMap((host) => TAILS.map((tail) => host + tail))
  it('is where the reading view leads', () => {
    let some = 0
    const angled = [...addresses, ...addresses.map((address) => `${address} b`), 'https://x.example/a\\>b'].map((address) => `<${address}>`)
    for (const address of [...addresses, ...angled]) {
      const note = `See [words](${address}) and more.`
      const [here, there] = [marked(note), reads(note)]
      // One that is not marked cannot be clicked.
      if (here === undefined) continue
      some += 1
      expect({ note, leads: leadsTo(here) }).toEqual({ note, leads: there === null ? '' : 'web' in there ? there.web : null })
    }
    expect(some).toBeGreaterThan(700)
  })

  it('is into the vault for a name of a note, also one with a space', () => {
    for (const address of ['Plan.md', './A/Plan.md', 'My%20plan.md#Risks', '<My plan.md>', '#Risks', 'a&amp;b.md', 'a\\(b\\).md', '/top.md']) expect(leadsTo(address)).toBeNull()
  })

  it.each(SHUT)('is nowhere on the web for %s', (address) => {
    for (const one of [address, `<${address.replace(/^<|>$/g, '')}>`]) {
      expect(leadsTo(one) ?? '').not.toMatch(OPENS)
      expect(leadsTo(marked(`[words](${one})`) ?? '') ?? '').not.toMatch(OPENS)
    }
  })

  it('is decided at once for a long address', () => {
    const start = performance.now()
    for (const part of ['\\', '\\\\', '\\_', '(a', '(a)', '\\(', '&amp;', '%', '%%']) {
      const note = `[words](https://x.example/${part.repeat(20_000)}`
      marked(note)
      marked(`${note})`)
      leadsTo(note.slice(8))
    }
    expect(performance.now() - start).toBeLessThan(3_000)
  })
})
