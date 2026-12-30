import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { blocksOf, clickTask, loadMath, readAppLink, readBlocks, renderInline, renderMarkdown } from './render'
import type { RenderContext } from './render'
import { blockElementId, extractHeadings, headingElementId, parseNote, slugOfHeadingId, slugifyHeading } from './parse'
import taskCases from './task-cases.json'
import { readTaskLine, taskStateOf } from './taskStates'

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

function ctx(patch: Partial<RenderContext> = {}): RenderContext {
  return {
    currentPath: 'Note.md',
    resolveLink: () => null,
    ...patch,
  }
}

/** Parse rendered HTML back into a DOM so assertions can be structural. */
function dom(html: string): HTMLElement {
  const host = document.createElement('div')
  host.innerHTML = html
  return host
}

function render(source: string, patch: Partial<RenderContext> = {}): HTMLElement {
  return dom(renderMarkdown(source, ctx(patch)))
}

/** A tiny vault for embed / link resolution tests. */
const VAULT: Record<string, string> = {
  'Known.md': '---\ntitle: Known Note\n---\n\n# Known\n\nKnown body.',
  'A.md': 'A body\n\n![[B]]',
  'B.md': 'B body\n\n![[C]]',
  'C.md': 'C body\n\n![[D]]',
  'D.md': 'D body\n\n![[E]]',
  'E.md': 'E body',
  'Loop1.md': 'one\n\n![[Loop2]]',
  'Loop2.md': 'two\n\n![[Loop1]]',
  'Sections.md': '# One\n\nfirst para\n\n## Two\n\nsecond para\n\n```sh\n# not a heading\n```\n\n# Three\n\nthird para',
  // Task-ownership fixtures: a host that transcludes, and notes that own tasks.
  'Daily.md': '- [ ] host A\n- [x] host B\n\n![[Tasks]]\n',
  'Tasks.md': '- [ ] embedded one\n- [ ] embedded two\n',
  'Meta.md': '---\ntitle: Meta\ntags: [a]\n---\n\n# Meta\n\n- [ ] after frontmatter\n',
  'Chapters.md': '# One\n\n- [ ] under one\n\n# Two\n\n- [ ] under two\n- [x] also two\n',
  'Blocks.md': 'intro\n\n- [ ] pick me ^task1\n\noutro\n',
  'Chain1.md': '- [ ] chain one\n\n![[Chain2]]\n',
  'Chain2.md': '- [ ] chain two\n\n![[Chain3]]\n',
  'Chain3.md': '- [x] chain three\n',
  'Logs.md': '## Log\n\nembedded log\n',
}

/**
 * Replay the reading view's toggle rule on a rendered checkbox: take line
 * `data-line` of the note named by `data-src`. The text that comes back is the
 * task the reader actually clicked, or the line their click would corrupt.
 */
function sourceLineOf(box: Element): string {
  const src = box.getAttribute('data-src')
  const line = Number(box.getAttribute('data-line'))
  return (VAULT[src ?? ''] ?? '').split('\n')[line] ?? ''
}

const vaultCtx: Partial<RenderContext> = {
  resolveLink: (target) => (VAULT[`${target}.md`] !== undefined ? `${target}.md` : null),
  getEmbedContent: (path) => VAULT[path] ?? null,
}

/* ------------------------------------------------------------------ *
 * Sanitization
 * ------------------------------------------------------------------ */

describe('sanitization', () => {
  it('strips <script> tags but keeps surrounding prose', () => {
    const el = render('Before\n\n<script>alert(1)</script>\n\nAfter')
    expect(el.querySelector('script')).toBeNull()
    expect(el.textContent).toContain('Before')
    expect(el.textContent).toContain('After')
    expect(el.innerHTML).not.toContain('alert(1)')
  })

  it('strips inline event handlers', () => {
    const el = render('<img src="x.png" onerror="alert(1)">')
    const img = el.querySelector('img')
    expect(img).not.toBeNull()
    expect(img!.hasAttribute('onerror')).toBe(false)
    expect(el.innerHTML).not.toContain('onerror')
  })

  it('strips onload/onclick on arbitrary raw HTML', () => {
    const el = render('<div onclick="steal()"><span onmouseover="x()">hi</span></div>')
    expect(el.innerHTML).not.toContain('onclick')
    expect(el.innerHTML).not.toContain('onmouseover')
    expect(el.textContent).toContain('hi')
  })

  it('neutralizes javascript: hrefs, both markdown and raw HTML', () => {
    const md = render('[click](javascript:alert(1))')
    for (const a of Array.from(md.querySelectorAll('a'))) {
      expect(a.getAttribute('href') ?? '').not.toMatch(/javascript:/i)
    }
    expect(md.innerHTML).not.toMatch(/href="javascript:/i)

    const raw = render('<a href="javascript:alert(1)">click</a>')
    const anchor = raw.querySelector('a')
    expect(anchor?.getAttribute('href') ?? '').not.toMatch(/javascript:/i)

    const mixedCase = render('<a href="JaVaScRiPt:alert(1)">click</a>')
    expect(mixedCase.innerHTML).not.toMatch(/javascript:/i)
  })

  it('drops iframes, forms and style blocks', () => {
    const el = render('<iframe src="https://evil.test"></iframe>\n\n<form action="/x"><input></form>\n\n<style>body{display:none}</style>')
    expect(el.querySelector('iframe')).toBeNull()
    expect(el.querySelector('form')).toBeNull()
    expect(el.querySelector('style')).toBeNull()
  })

  it('does not execute payloads hidden inside svg', () => {
    const el = render('<svg><script>alert(1)</script></svg>')
    expect(el.querySelector('script')).toBeNull()
  })

  it('escapes markup that lives inside a code fence', () => {
    const el = render('```html\n<script>alert(1)</script>\n```')
    expect(el.querySelector('script')).toBeNull()
    expect(el.querySelector('pre.code-block')?.textContent).toContain('<script>alert(1)</script>')
  })

  it('escapes html coming from frontmatter values', () => {
    const el = render('---\ntitle: <img src=x onerror=alert(1)>\n---\n\nbody')
    // The value is shown as literal text; no element is created from it.
    expect(el.querySelector('.frontmatter img')).toBeNull()
    expect(el.querySelector('.frontmatter-value')!.textContent).toBe('<img src=x onerror=alert(1)>')
    expect(el.innerHTML).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })

  it('keeps blob: and data:image urls usable for resolved assets', () => {
    const el = render('![[pic.png]]', { resolveAsset: () => 'blob:https://app.test/abc-123' })
    expect(el.querySelector('img.embed-image')?.getAttribute('src')).toBe('blob:https://app.test/abc-123')
  })
})

/* ------------------------------------------------------------------ *
 * Wiki links
 * ------------------------------------------------------------------ */

describe('wiki links', () => {
  it('renders a resolved link', () => {
    const el = render('See [[Known]] today.', vaultCtx)
    const a = el.querySelector('a.internal-link')
    expect(a).not.toBeNull()
    expect(a!.getAttribute('data-href')).toBe('Known')
    expect(a!.getAttribute('href')).toBe('#')
    expect(a!.textContent).toBe('Known')
    expect(a!.classList.contains('is-unresolved')).toBe(false)
  })

  it('marks unknown targets as unresolved', () => {
    const el = render('See [[Nowhere]].', vaultCtx)
    const a = el.querySelector('a.internal-link')!
    expect(a.classList.contains('is-unresolved')).toBe(true)
    expect(a.getAttribute('data-href')).toBe('Nowhere')
  })

  it('prefers the alias for display', () => {
    const el = render('[[Known#Details|Read this]]', vaultCtx)
    const a = el.querySelector('a.internal-link')!
    expect(a.textContent).toBe('Read this')
    expect(a.getAttribute('data-href')).toBe('Known')
    expect(a.getAttribute('data-heading')).toBe('Details')
  })

  it('falls back to "Target > Heading" then Target', () => {
    const withHeading = render('[[Known#Details]]', vaultCtx).querySelector('a')!
    expect(withHeading.textContent).toBe('Known > Details')
    expect(withHeading.getAttribute('data-heading')).toBe('Details')

    const plain = render('[[Known]]', vaultCtx).querySelector('a')!
    expect(plain.textContent).toBe('Known')
    expect(plain.hasAttribute('data-heading')).toBe(false)
  })

  it('treats [[#Heading]] as a same-note link', () => {
    const el = render('[[#Later]]', { ...vaultCtx, currentPath: 'Known.md' })
    const a = el.querySelector('a.internal-link')!
    expect(a.textContent).toBe('Later')
    expect(a.getAttribute('data-href')).toBe('Known.md')
    expect(a.classList.contains('is-unresolved')).toBe(false)
  })

  it('does not fire inside code spans or fences', () => {
    const span = render('Literal `[[Known]]` here.', vaultCtx)
    expect(span.querySelector('a.internal-link')).toBeNull()
    expect(span.querySelector('code')?.textContent).toBe('[[Known]]')

    const fence = render('```md\n[[Known]]\n```', vaultCtx)
    expect(fence.querySelector('a.internal-link')).toBeNull()
    expect(fence.querySelector('pre.code-block')?.textContent).toContain('[[Known]]')
  })

  it('ignores an escaped or unterminated bracket run', () => {
    const el = render('\\[\\[Known]] and [[unclosed', vaultCtx)
    expect(el.querySelector('a.internal-link')).toBeNull()
  })

  it('does not memoize resolution across contexts', () => {
    const source = '[[Known]]'
    const resolved = render(source, vaultCtx).querySelector('a')!
    const unresolved = render(source, { resolveLink: () => null }).querySelector('a')!
    expect(resolved.classList.contains('is-unresolved')).toBe(false)
    expect(unresolved.classList.contains('is-unresolved')).toBe(true)
  })
})

/* ------------------------------------------------------------------ *
 * Tags
 * ------------------------------------------------------------------ */

describe('tags', () => {
  it('renders nested tags', () => {
    const el = render('Filed under #project/alpha today.')
    const a = el.querySelector('a.tag')!
    expect(a.getAttribute('data-tag')).toBe('project/alpha')
    expect(a.getAttribute('href')).toBe('#')
    expect(a.textContent).toBe('#project/alpha')
  })

  it('does not turn ATX headings into tags', () => {
    const el = render('# Heading\n\n### Deeper')
    expect(el.querySelector('a.tag')).toBeNull()
    expect(el.querySelector('h1')).not.toBeNull()
    expect(el.querySelector('h3')).not.toBeNull()
  })

  it('ignores all-digit tags', () => {
    const el = render('Issue #1 and #42 remain numbers, #v2 does not.')
    const tags = Array.from(el.querySelectorAll('a.tag')).map((a) => a.getAttribute('data-tag'))
    expect(tags).toEqual(['v2'])
  })

  it('ignores url fragments', () => {
    const el = render('See https://example.com/docs#install for details.')
    expect(el.querySelector('a.tag')).toBeNull()
    const link = el.querySelector('a.external-link')!
    expect(link.getAttribute('href')).toBe('https://example.com/docs#install')
  })

  it('ignores a # glued to the end of a word', () => {
    const el = render('issue#12 and C# and a#b')
    expect(el.querySelector('a.tag')).toBeNull()
  })

  it('still matches after emphasis markers and brackets', () => {
    const el = render('**#bold** and (#paren)')
    const tags = Array.from(el.querySelectorAll('a.tag')).map((a) => a.getAttribute('data-tag'))
    expect(tags).toEqual(['bold', 'paren'])
  })

  it('trims trailing punctuation and separators', () => {
    const el = render('End with #tag. And #nested/ too.')
    const tags = Array.from(el.querySelectorAll('a.tag')).map((a) => a.getAttribute('data-tag'))
    expect(tags).toEqual(['tag', 'nested'])
  })

  it('does not fire inside code spans or fences', () => {
    const span = render('Literal `#nope` here.')
    expect(span.querySelector('a.tag')).toBeNull()

    const fence = render('```py\n# comment #nope\n```')
    expect(fence.querySelector('a.tag')).toBeNull()
    expect(fence.querySelector('pre.code-block')?.textContent).toContain('# comment #nope')
  })
})

/* ------------------------------------------------------------------ *
 * Embeds
 * ------------------------------------------------------------------ */

describe('embeds', () => {
  it('renders an image embed with a size hint', () => {
    const el = render('![[diagram.png|300]]', { resolveAsset: () => '/assets/diagram.png' })
    const img = el.querySelector('img.embed-image')!
    expect(img.getAttribute('src')).toBe('/assets/diagram.png')
    expect(img.getAttribute('alt')).toBe('diagram.png')
    expect(img.getAttribute('width')).toBe('300')
    expect(img.hasAttribute('height')).toBe(false)
  })

  it('supports WIDTHxHEIGHT', () => {
    const el = render('![[diagram.png|300x120]]', { resolveAsset: () => '/a.png' })
    const img = el.querySelector('img.embed-image')!
    expect(img.getAttribute('width')).toBe('300')
    expect(img.getAttribute('height')).toBe('120')
  })

  it('falls back to embed-missing when the asset does not resolve', () => {
    const el = render('![[gone.png]]', { resolveAsset: () => null })
    expect(el.querySelector('img')).toBeNull()
    const miss = el.querySelector('span.embed-missing')!
    expect(miss.textContent).toBe('![[gone.png]]')
  })

  it('falls back to embed-missing when no resolveAsset is supplied', () => {
    const el = render('![[gone.png]]')
    expect(el.querySelector('span.embed-missing')?.textContent).toBe('![[gone.png]]')
  })

  it('transcludes a note recursively', () => {
    const el = render('![[Known]]', { ...vaultCtx, currentPath: 'Host.md' })
    const embed = el.querySelector('div.embed')!
    expect(embed.getAttribute('data-href')).toBe('Known')
    expect(embed.querySelector('.embed-title')?.textContent).toBe('Known Note')
    const body = embed.querySelector('.embed-body')!
    expect(body.textContent).toContain('Known body.')
    // The embedded note is rendered, not pasted: its heading became an <h1>.
    expect(body.querySelector('h1')).not.toBeNull()
    // …and the embedded note's own frontmatter is not repeated as a table.
    expect(body.querySelector('.frontmatter')).toBeNull()
  })

  it('embeds only the requested heading section', () => {
    const el = render('![[Sections#Two]]', { ...vaultCtx, currentPath: 'Host.md' })
    const body = el.querySelector('.embed-body')!
    expect(body.textContent).toContain('second para')
    expect(body.textContent).not.toContain('first para')
    expect(body.textContent).not.toContain('third para')
    // A `#` inside a fence must not end the section early.
    expect(body.querySelector('pre.code-block')?.textContent).toContain('# not a heading')
  })

  it('takes the size behind the words of a Markdown picture', () => {
    const el = render('![the hall|300x120](hall.png) ![b|60](https://example.com/b.png) ![a|b](c.png)', { resolveAsset: () => '/a.png' })
    expect([...el.querySelectorAll('img')].map((img) => ['alt', 'width', 'height'].map((name) => img.getAttribute(name)))).toEqual([
      ['the hall', '300', '120'],
      ['b', '60', null],
      ['a|b', null, null],
    ])
  })

  it('breaks a two-note cycle', () => {
    const el = render(VAULT['Loop1.md']!, { ...vaultCtx, currentPath: 'Loop1.md' })
    const inner = el.querySelector('.embed .embed .embed')
    expect(inner).toBeNull()
    const cycle = el.querySelector('div.embed.embed-cycle')!
    expect(cycle.getAttribute('data-href')).toBe('Loop1')
    expect(el.textContent).toContain('two')
  })

  it('breaks a direct self-embed', () => {
    const el = render('me\n\n![[Self]]', {
      currentPath: 'Self.md',
      resolveLink: () => 'Self.md',
      getEmbedContent: () => 'me\n\n![[Self]]',
    })
    expect(el.querySelector('div.embed.embed-cycle')).not.toBeNull()
    expect(el.querySelectorAll('div.embed').length).toBe(1)
  })

  it('embeds another part of the same note, and a part that holds itself once', () => {
    const own = 'Top ![[#^one]] and ![[#Part]]\n\nFirst thing. ^one\n\n## Part\n\nIn the part.\n\n![[#Part]]\n'
    const el = render(own, { currentPath: 'Own.md', resolveLink: () => 'Own.md', getEmbedContent: () => own })
    const embeds = Array.from(el.querySelectorAll('div.embed'))
    expect(embeds[0]!.querySelector('.embed-body')!.textContent).toContain('First thing.')
    expect(embeds[1]!.querySelector('.embed-body')!.textContent).toContain('In the part.')
    // The part shows itself once more, and there it ends.
    expect(embeds[1]!.querySelectorAll('.embed-cycle')).toHaveLength(1)
  })

  it('stops recursing at depth 3', () => {
    const el = render(VAULT['A.md']!, { ...vaultCtx, currentPath: 'A.md' })
    const hrefs = Array.from(el.querySelectorAll('div.embed')).map((d) => d.getAttribute('data-href'))
    expect(hrefs).toEqual(['B', 'C', 'D', 'E'])
    // B, C and D expanded; E is the fourth level and is cut off.
    const cycle = el.querySelector('div.embed.embed-cycle')!
    expect(cycle.getAttribute('data-href')).toBe('E')
    expect(el.textContent).toContain('D body')
    expect(el.textContent).not.toContain('E body')
  })

  it('marks a note embed missing when the target does not exist', () => {
    const el = render('![[Ghost]]', vaultCtx)
    expect(el.querySelector('div.embed')).toBeNull()
    expect(el.querySelector('span.embed-missing')?.textContent).toBe('![[Ghost]]')
  })

  it('survives a throwing vault callback', () => {
    const el = render('![[Known]]', {
      resolveLink: () => {
        throw new Error('vault exploded')
      },
    })
    expect(el.querySelector('span.embed-missing')).not.toBeNull()
  })
})

/* ------------------------------------------------------------------ *
 * Task lists
 * ------------------------------------------------------------------ */

describe('task lists', () => {
  it('renders checkboxes with source line numbers', () => {
    const el = render('- [ ] one\n- [x] two')
    const list = el.querySelector('ul')!
    expect(list.classList.contains('task-list')).toBe(true)

    const items = Array.from(el.querySelectorAll('li'))
    expect(items.every((li) => li.classList.contains('task-item'))).toBe(true)

    const boxes = Array.from(el.querySelectorAll('input[type="checkbox"]'))
    expect(boxes.map((b) => b.getAttribute('data-line'))).toEqual(['0', '1'])
    expect(boxes.map((b) => b.hasAttribute('checked'))).toEqual([false, true])
    expect(boxes.every((b) => b.hasAttribute('disabled'))).toBe(true)

    // the `[ ]` marker itself is consumed, the label survives
    expect(items[0]!.textContent!.trim()).toBe('one')
    expect(items[1]!.textContent!.trim()).toBe('two')
  })

  it('counts lines from the start of the note, not the paragraph', () => {
    const el = render('intro\n\nmore\n\n- [ ] a\n- [x] b')
    const boxes = Array.from(el.querySelectorAll('input[type="checkbox"]'))
    expect(boxes.map((b) => b.getAttribute('data-line'))).toEqual(['4', '5'])
  })

  it('accounts for the frontmatter offset', () => {
    const source = ['---', 'title: T', 'tags: [a, b]', '---', '', '- [ ] first', '- [x] second'].join('\n')
    // The task lives on source line 5 (0-based), frontmatter included.
    expect(source.split('\n')[5]).toBe('- [ ] first')

    const el = render(source)
    const boxes = Array.from(el.querySelectorAll('input[type="checkbox"]'))
    expect(boxes.map((b) => b.getAttribute('data-line'))).toEqual(['5', '6'])
  })

  it('handles uppercase X and inline content in the label', () => {
    const el = render('- [X] done with [[Link]] and #tag')
    const box = el.querySelector('input[type="checkbox"]')!
    expect(box.hasAttribute('checked')).toBe(true)
    expect(el.querySelector('a.internal-link')).not.toBeNull()
    expect(el.querySelector('a.tag')).not.toBeNull()
  })

  it('leaves ordinary list items alone', () => {
    const el = render('- plain\n- also plain')
    expect(el.querySelector('input[type="checkbox"]')).toBeNull()
    expect(el.querySelector('ul')!.classList.contains('task-list')).toBe(false)
    expect(el.querySelector('li')!.classList.contains('task-item')).toBe(false)
  })

  it('does not treat a bracket pair in prose as a task', () => {
    const el = render('The array is [ ] when empty.')
    expect(el.querySelector('input[type="checkbox"]')).toBeNull()
  })
})

describe('the states of a task', () => {
  it('are drawn for the lines of task-cases.json, and for no other', () => {
    for (const { line, sign, open, text } of taskCases as { line: string; sign: string | null; open?: boolean; text?: string }[]) {
      // One in a quote is drawn and can be ticked, though it is not in the list of tasks.
      if (line.startsWith('>')) continue
      // Four spaces in front make it code for the page, wherever it stands in a real list.
      const box = render(line.replace(/^[ \t]+/, '')).querySelector<HTMLInputElement>('input.task-checkbox')
      if (sign === null) {
        expect(box, line).toBeNull()
        continue
      }
      expect(box && [box.checked, box.getAttribute('aria-label')], line).toEqual([!open, taskStateOf(sign)!.name])
      if (!text!.includes('[')) expect(box!.closest('li')!.textContent!.trim(), line).toBe(text)
      // Only the plain two go without: a look of somebody's own may know those alone.
      expect(box!.dataset.task, line).toBe(' xX'.includes(sign) ? undefined : sign)
    }
  })

  it('keep what comes after a sign that means something else in a text', () => {
    const el = render('- [*] a *b* c*\n- [x] first\n- [<] a > b\n- [!] [[Target]]\n\n[x]: https://example.com')
    const [starred, done, planned, link] = [...el.querySelectorAll('li')]
    expect(starred!.innerHTML).toContain('a <em>b</em> c*')
    expect(done!.querySelector('a')).toBeNull()
    expect(done!.textContent!.trim()).toBe('first')
    expect(planned!.textContent!.trim()).toBe('a > b')
    expect(link!.querySelector('a.internal-link')).not.toBeNull()
  })
})

describe('clickTask', () => {
  it('writes what taskStates says, in that line and nowhere else', () => {
    for (const { line, click } of taskCases as { line: string; click?: string }[]) {
      const note = `- [ ] before\n${line}\n- [/] after`
      const [before, clicked, after] = clickTask(note, 1).split('\n')
      expect([before, after]).toEqual(['- [ ] before', '- [/] after'])
      if (line.startsWith('>')) continue
      const read = readTaskLine(clicked!)
      if (click === undefined) expect(clicked).toBe(line)
      else expect([read?.sign, clicked!.length], line).toEqual([click, line.length])
    }
  })

  it('knows one in a quote, and a line that is not there', () => {
    expect(clickTask('> - [-] a', 0)).toBe('> - [ ] a')
    expect(clickTask('> > 1. [?] a', 0)).toBe('> > 1. [x] a')
    expect(clickTask('- [ ] a', 5)).toBe('- [ ] a')
  })
})

describe('line breaks', () => {
  const source = 'one\ntwo\n\n- a\n  b\n\n> [!note] T\n> c\n> d'

  it('make no new line on the page, unless the context says so', () => {
    expect(render(source).querySelector('br')).toBeNull()
    const el = render(source, { breaks: true })
    expect(el.querySelectorAll('br')).toHaveLength(3)
    expect(el.querySelector('p')!.innerHTML).toBe('one<br>\ntwo')
  })

  it('do so in a note that is shown in another as well', () => {
    const el = render('![[Two]]', { ...vaultCtx, breaks: true, resolveLink: () => 'Two.md', getEmbedContent: () => 'x\ny' })
    expect(el.querySelector('.embed-body br')).not.toBeNull()
  })
})

describe('writing from right to left', () => {
  const HEBREW = '\u05e9\u05dc\u05d5\u05dd'

  it('leaves a page without such letters as it was', () => {
    expect(renderMarkdown('# A\n\n- b\n\n> c', ctx())).not.toContain('dir=')
  })

  it('goes by the first letters of each line', () => {
    const el = render(`# ${HEBREW}\n\nplain ${HEBREW}\n\n- 10 ${HEBREW} a\n- b\n\n> **${HEBREW}**\n\n| ${HEBREW} | x |\n| - | - |\n| a | b |`)
    expect(el.querySelector('h1')!.getAttribute('dir')).toBe('auto')
    expect(el.querySelector('p')!.getAttribute('dir')).toBe('auto')
    expect(el.querySelector('ul')!.getAttribute('dir')).toBe('rtl')
    expect([...el.querySelectorAll('li')].map((li) => li.getAttribute('dir'))).toEqual(['rtl', 'ltr'])
    expect(el.querySelector('blockquote')!.getAttribute('dir')).toBe('rtl')
    expect(el.querySelector('table')!.getAttribute('dir')).toBe('rtl')
    expect(el.querySelector('td')!.getAttribute('dir')).toBe('auto')
  })

  it('knows the first letters of a task and of a callout', () => {
    const el = render(`- [x] ${HEBREW}\n\n> [!note] ${HEBREW}\n> text`)
    expect(el.querySelector('li')!.getAttribute('dir')).toBe('rtl')
    expect(el.querySelector('.callout')!.getAttribute('dir')).toBe('rtl')
  })
})

/* ------------------------------------------------------------------ *
 * Task ownership: which file does a checkbox write to?
 * ------------------------------------------------------------------ */

describe('task checkbox ownership', () => {
  it('stamps the host path on the host note checkboxes', () => {
    const el = render('- [ ] one\n- [x] two', { currentPath: 'Note.md' })
    const boxes = Array.from(el.querySelectorAll('input.task-checkbox'))
    expect(boxes.map((b) => b.getAttribute('data-src'))).toEqual(['Note.md', 'Note.md'])
    expect(boxes.map((b) => b.getAttribute('data-line'))).toEqual(['0', '1'])
  })

  it('names the embedded note on checkboxes inside a transclusion', () => {
    const el = render(VAULT['Daily.md']!, { ...vaultCtx, currentPath: 'Daily.md' })
    const boxes = Array.from(el.querySelectorAll('input.task-checkbox'))

    expect(boxes.map((b) => [b.getAttribute('data-src'), b.getAttribute('data-line')])).toEqual([
      ['Daily.md', '0'],
      ['Daily.md', '1'],
      ['Tasks.md', '0'],
      ['Tasks.md', '1'],
    ])
    // Each pair addresses the task the reader sees, so ticking the first
    // transcluded box can no longer rewrite "host A" in the note on screen.
    expect(boxes.map(sourceLineOf)).toEqual([
      '- [ ] host A',
      '- [x] host B',
      '- [ ] embedded one',
      '- [ ] embedded two',
    ])
  })

  it('counts the embedded note frontmatter in data-line', () => {
    const el = render('![[Meta]]', { ...vaultCtx, currentPath: 'Host.md' })
    const box = el.querySelector('.embed-body input.task-checkbox')!
    expect(box.getAttribute('data-src')).toBe('Meta.md')
    expect(box.getAttribute('data-line')).toBe('7')
    expect(sourceLineOf(box)).toBe('- [ ] after frontmatter')
  })

  it('keeps data-line whole-file relative for ![[Note#Heading]]', () => {
    const el = render('![[Chapters#Two]]', { ...vaultCtx, currentPath: 'Host.md' })
    const boxes = Array.from(el.querySelectorAll('.embed-body input.task-checkbox'))
    expect(boxes.map((b) => b.getAttribute('data-src'))).toEqual(['Chapters.md', 'Chapters.md'])
    // Not '2'/'3': the section starts on line 4 of the embedded file.
    expect(boxes.map((b) => b.getAttribute('data-line'))).toEqual(['6', '7'])
    expect(boxes.map(sourceLineOf)).toEqual(['- [ ] under two', '- [x] also two'])
  })

  it('keeps data-line whole-file relative for ![[Note#^block]]', () => {
    const el = render('![[Blocks#^task1]]', { ...vaultCtx, currentPath: 'Host.md' })
    const box = el.querySelector('.embed-body input.task-checkbox')!
    expect(box.getAttribute('data-src')).toBe('Blocks.md')
    expect(box.getAttribute('data-line')).toBe('2')
    expect(sourceLineOf(box)).toBe('- [ ] pick me ^task1')
  })

  it('names the right file at every level of a nested embed', () => {
    const el = render(VAULT['Chain1.md']!, { ...vaultCtx, currentPath: 'Chain1.md' })
    const boxes = Array.from(el.querySelectorAll('input.task-checkbox'))
    expect(boxes.map((b) => b.getAttribute('data-src'))).toEqual([
      'Chain1.md',
      'Chain2.md',
      'Chain3.md',
    ])
    expect(boxes.map((b) => b.getAttribute('data-line'))).toEqual(['0', '0', '0'])
    expect(boxes.map(sourceLineOf)).toEqual([
      '- [ ] chain one',
      '- [ ] chain two',
      '- [x] chain three',
    ])
  })

  it('leaves the host checkboxes alone when the embed target does not exist', () => {
    const el = render('- [ ] host A\n- [x] host B\n\n![[Ghost]]\n', {
      ...vaultCtx,
      currentPath: 'Daily.md',
    })
    expect(el.querySelector('div.embed')).toBeNull()
    expect(el.querySelector('span.embed-missing')?.textContent).toBe('![[Ghost]]')
    const boxes = Array.from(el.querySelectorAll('input.task-checkbox'))
    expect(boxes.map((b) => [b.getAttribute('data-src'), b.getAttribute('data-line')])).toEqual([
      ['Daily.md', '0'],
      ['Daily.md', '1'],
    ])
  })

  it('omits data-src entirely when the context names no note', () => {
    const el = dom(renderMarkdown('- [ ] orphan', { currentPath: '', resolveLink: () => null }))
    const box = el.querySelector('input.task-checkbox')!
    // Omitted rather than empty, so the UI's `dataset.src ?? path` falls back.
    expect(box.hasAttribute('data-src')).toBe(false)
  })
})

/* ------------------------------------------------------------------ *
 * Math
 * ------------------------------------------------------------------ */

describe('math before KaTeX has been fetched', () => {
  const SOURCE = 'Einstein wrote $E = mc^2$ once.'

  it('shows the TeX its author typed, and renders it once KaTeX lands', async () => {
    // A fresh copy of the module, so its KaTeX really is unloaded — this is the
    // first frame of the first note with mathematics in it, which no other test
    // in this file can see once the library has been fetched.
    vi.resetModules()
    const fresh = await import('./render')
    expect(fresh.isMathReady()).toBe(false)

    const before = dom(fresh.renderMarkdown(SOURCE, ctx()))
    expect(before.querySelector('.katex')).toBeNull()
    expect(before.querySelector('.math-pending')?.textContent).toBe('$E = mc^2$')
    // Readable prose either way: nothing around the expression is disturbed.
    expect(before.textContent).toContain('Einstein wrote')

    await fresh.loadMath()
    expect(fresh.isMathReady()).toBe(true)
    const after = dom(fresh.renderMarkdown(SOURCE, ctx()))
    expect(after.querySelector('.math-inline')?.querySelector('.katex')).not.toBeNull()
  })

  it('tells the preview when to render again', async () => {
    vi.resetModules()
    const [fresh, { onPartReady }] = await Promise.all([import('./render'), import('./ready')])
    const told: number[] = []
    const stop = onPartReady(() => told.push(1))

    fresh.renderMarkdown(SOURCE, ctx()) // this is what starts the fetch
    await fresh.loadMath()
    expect(told).toHaveLength(1)

    stop()
    await fresh.loadMath()
    expect(told).toHaveLength(1)
  })
})

describe('math for one who draws it another way', () => {
  it('leaves the TeX in its place and does not fetch KaTeX for it', async () => {
    vi.resetModules()
    const fresh = await import('./render')
    const el = dom(
      fresh.renderMarkdown('a $x < y$ $$z$$ b\n\n$$\n\\int x\n$$\n\n![[Sums]]', {
        ...ctx(),
        math: 'source',
        resolveLink: () => 'Sums.md',
        getEmbedContent: () => '$c$',
      }),
    )
    const found = [...el.querySelectorAll('.math')].map((one) => [
      one.textContent?.replace(/\s+/g, ' ').trim(),
      one.hasAttribute('data-display'),
    ])
    expect(found).toEqual([
      ['x < y', false],
      ['z', true],
      ['\\int x', true],
      ['c', false],
    ])
    expect(el.querySelector('.math-pending, .katex')).toBeNull()
    // Long enough for a fetch that was started by mistake.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(fresh.isMathReady()).toBe(false)
  })
})

describe('math', () => {
  // KaTeX is fetched on demand rather than bundled, so a test that wants to see
  // rendered mathematics has to wait for it the way the preview does.
  beforeAll(async () => {
    await loadMath()
  })

  it('renders inline math with katex', () => {
    const el = render('Einstein wrote $E = mc^2$ once.')
    const math = el.querySelector('.math-inline')!
    expect(math.querySelector('.katex')).not.toBeNull()
    expect(el.textContent).toContain('Einstein wrote')
  })

  it('renders block math', () => {
    const el = render('before\n\n$$\n\\int_0^1 x\\,dx\n$$\n\nafter')
    const block = el.querySelector('div.math-block')!
    expect(block.querySelector('.katex')).not.toBeNull()
    expect(el.textContent).toContain('before')
    expect(el.textContent).toContain('after')
  })

  it('renders single-line $$…$$ as display math', () => {
    const el = render('$$a^2 + b^2 = c^2$$')
    expect(el.querySelector('div.math-block, .math-display')).not.toBeNull()
    expect(el.querySelector('.katex')).not.toBeNull()
  })

  it('does not treat currency as math', () => {
    const el = render('It costs $5 and $10 in total.')
    expect(el.querySelector('.katex')).toBeNull()
    expect(el.textContent).toContain('It costs $5 and $10 in total.')
  })

  it('does not open math on an escaped dollar', () => {
    const el = render('Pay \\$5 now, \\$7 later.')
    expect(el.querySelector('.katex')).toBeNull()
    expect(el.textContent).toContain('Pay $5 now, $7 later.')
  })

  it('does not open math on a lone or space-hugged dollar', () => {
    const el = render('a $ b $ c')
    expect(el.querySelector('.katex')).toBeNull()
    expect(el.textContent).toContain('a $ b $ c')
  })

  it('does not fire inside code', () => {
    const el = render('`$x^2$` and\n\n```tex\n$y^2$\n```')
    expect(el.querySelector('.katex')).toBeNull()
    expect(el.querySelector('code')!.textContent).toBe('$x^2$')
  })

  it('never throws on malformed tex', () => {
    expect(() => renderMarkdown('$\\frac{1$', ctx())).not.toThrow()
    expect(() => renderMarkdown('$$\\begin{matrix} a\n$$', ctx())).not.toThrow()
    expect(() => renderMarkdown('$\\notarealmacro{x}$', ctx())).not.toThrow()
  })

  it('degrades to the escaped raw text when katex throws', async () => {
    vi.resetModules()
    vi.doMock('katex', () => ({
      renderToString: () => {
        throw new Error('katex exploded')
      },
    }))
    try {
      const mod = await import('./render')
      // The library is fetched on demand, so it has to be there before its
      // renderer can be the thing that fails.
      await mod.loadMath()
      const html = mod.renderMarkdown('before $a<b$ after', ctx())
      const el = dom(html)
      expect(el.querySelector('.math-error')).not.toBeNull()
      expect(el.textContent).toContain('$a<b$')
      // the raw tex is escaped, never injected as markup
      expect(html).toContain('$a&lt;b$')
    } finally {
      vi.doUnmock('katex')
      vi.resetModules()
    }
  })
})

/* ------------------------------------------------------------------ *
 * Code blocks
 * ------------------------------------------------------------------ */

describe('code blocks', () => {
  it('renders a fence with its language', () => {
    const el = render('```ts\nconst x: number = 1\n```')
    const pre = el.querySelector('pre.code-block')!
    expect(pre.getAttribute('data-lang')).toBe('ts')
    const code = pre.querySelector('code')!
    expect(code.classList.contains('language-ts')).toBe(true)
    expect(code.textContent).toBe('const x: number = 1\n')
  })

  it('renders a fence without a language', () => {
    const el = render('```\nplain\n```')
    const pre = el.querySelector('pre.code-block')!
    expect(pre.getAttribute('data-lang')).toBe('')
    expect(pre.querySelector('code')!.className).toBe('')
  })

  it('leaves SpaceLink syntax inside a fence completely untouched', () => {
    const source = '```md\n[[Target]] #tag $x^2$ ![[Note]] - [ ] task\n```'
    const el = render(source, vaultCtx)
    expect(el.querySelector('a')).toBeNull()
    expect(el.querySelector('input')).toBeNull()
    expect(el.querySelector('.katex')).toBeNull()
    expect(el.querySelector('div.embed')).toBeNull()
    expect(el.querySelector('pre.code-block code')!.textContent).toBe(
      '[[Target]] #tag $x^2$ ![[Note]] - [ ] task\n',
    )
  })

  it('renders indented code blocks the same way', () => {
    const el = render('    indented [[Target]]\n')
    const pre = el.querySelector('pre.code-block')!
    expect(pre.textContent).toContain('indented [[Target]]')
    expect(el.querySelector('a')).toBeNull()
  })
})

/* ------------------------------------------------------------------ *
 * Callouts, blockquotes, tables, footnotes
 * ------------------------------------------------------------------ */

describe('callouts', () => {
  it('renders a titled callout', () => {
    const el = render('> [!note] Remember this\n> Body line one.\n> Body line two.')
    const callout = el.querySelector('div.callout')!
    expect(callout.getAttribute('data-callout')).toBe('note')
    expect(callout.querySelector('.callout-title')!.textContent).toBe('Remember this')
    const body = callout.querySelector('.callout-body')!
    expect(body.textContent).toContain('Body line one.')
    expect(body.textContent).toContain('Body line two.')
    expect(el.querySelector('blockquote')).toBeNull()
  })

  it('draws escaped signs, entities and addresses in the title and below it as anywhere else', () => {
    const line = String.raw`5 \* 3 &amp; \[x] &lt;b> https://a.org/b`
    for (const mark of ['[!note]', '[!note]-']) {
      const el = render(`> ${mark} ${line}\n> ${line}`)
      for (const place of ['.callout-title', '.callout-body p']) {
        const there = el.querySelector(place)!
        expect(there.innerHTML).toBe(render(line).querySelector('p')!.innerHTML)
        expect(there.textContent).toBe('5 * 3 & [x] <b> https://a.org/b')
        expect(there.querySelector('a')!.getAttribute('href')).toBe('https://a.org/b')
      }
    }
  })

  it('falls back to the callout kind when no title is given', () => {
    const el = render('> [!warning]\n> Careful.')
    const callout = el.querySelector('div.callout')!
    expect(callout.getAttribute('data-callout')).toBe('warning')
    expect(callout.querySelector('.callout-title')!.textContent).toBe('Warning')
    expect(callout.querySelector('.callout-body')!.textContent).toContain('Careful.')
  })

  it('records the fold marker and renders markdown inside the title', () => {
    const el = render('> [!tip]- Try [[Known]]\n> and #hint')
    const callout = el.querySelector('details.callout')!
    expect(callout.getAttribute('data-callout-fold')).toBe('-')
    expect(callout.querySelector('.callout-title a.internal-link')).not.toBeNull()
    expect(callout.querySelector('.callout-body a.tag')).not.toBeNull()
  })

  it('makes a fold marker an actual <details>, not a div nobody folds', () => {
    // The marker was recorded as `data-callout-fold` and read by nothing at
    // all. A note written in Obsidian as `> [!note]- Title` arrived collapsed
    // there and permanently open here, with no way to close it.
    const closed = render('> [!note]- Closed\n> body').querySelector('details.callout')!
    expect(closed.tagName.toLowerCase()).toBe('details')
    expect(closed.hasAttribute('open'), 'a `-` callout opened itself').toBe(false)
    // The title has to be the <summary>, or clicking it does nothing.
    const summary = closed.querySelector('summary.callout-title')!
    expect(summary.tagName.toLowerCase()).toBe('summary')
    expect(summary.textContent).toBe('Closed')
    expect(closed.querySelector('.callout-body')!.textContent).toContain('body')
  })

  it('starts a plus-marked callout open, which is what the two markers are for', () => {
    const open = render('> [!warning]+ Open\n> body').querySelector('details.callout')!
    expect(open.hasAttribute('open')).toBe(true)
    expect(open.getAttribute('data-callout-fold')).toBe('+')
  })

  it('leaves a callout without a marker as a plain div', () => {
    // Not everything should fold: a callout with no marker is a box, and
    // turning every one of them into a <details> would put an arrow on notes
    // nobody asked to make foldable.
    const plain = render('> [!note] Plain\n> body')
    expect(plain.querySelector('div.callout')).not.toBeNull()
    expect(plain.querySelector('details')).toBeNull()
    expect(plain.querySelector('div.callout-title')!.textContent).toBe('Plain')
  })

  it('survives sanitising, which is where a new tag usually dies', () => {
    // `details`, `summary` and `open` all have to clear DOMPurify. A tag the
    // sanitiser strips would leave the body with no way to be shown.
    const html = renderMarkdown('> [!tip]+ Kept\n> body', ctx())
    expect(html).toContain('<details')
    expect(html).toContain('<summary')
    expect(html).toContain('open')
  })

  it('leaves an ordinary blockquote as a blockquote', () => {
    const el = render('> just a quote')
    expect(el.querySelector('blockquote')).not.toBeNull()
    expect(el.querySelector('div.callout')).toBeNull()
  })
})

describe('tables and footnotes', () => {
  it('renders GFM tables', () => {
    const el = render('| a | b |\n| - | - |\n| 1 | 2 |')
    expect(el.querySelectorAll('table thead th').length).toBe(2)
    expect(el.querySelectorAll('table tbody td').length).toBe(2)
  })

  it('draws escaped signs, entities and addresses in a footnote as anywhere else', () => {
    const line = String.raw`5 \* 3 &amp; &lt;b> https://a.org/b ^id`
    const el = render(`a[^1] b^[${line}]\n\n[^1]: ${line}`)
    const items = el.querySelectorAll('.footnote-item')
    expect(items).toHaveLength(2)
    for (const item of items) {
      expect(item.textContent).toBe('5 * 3 & <b> https://a.org/b ^id ↩')
      expect(item.querySelector('a')!.getAttribute('href')).toBe('https://a.org/b')
    }
  })

  it('renders footnotes with refs, a list and backrefs', () => {
    const el = render('Claim[^src] and again[^src].\n\n[^src]: A *cited* source.')
    const refs = Array.from(el.querySelectorAll('sup.footnote-ref a'))
    expect(refs.length).toBe(2)
    expect(refs[0]!.getAttribute('href')).toBe('#fn-src')
    expect(refs.map((r) => r.textContent)).toEqual(['1', '1'])

    const item = el.querySelector('section.footnotes li#fn-src')!
    expect(item.textContent).toContain('A cited source.')
    expect(item.querySelector('em')).not.toBeNull()
    expect(item.querySelectorAll('a.footnote-backref').length).toBe(2)

    // the definition line is moved into the footnote section, not left inline
    const paragraphs = Array.from(el.querySelectorAll('p')).map((p) => p.textContent)
    expect(paragraphs.join(' ')).not.toContain('[^src]:')
  })

  it('leaves a reference with no definition as literal text', () => {
    const el = render('Dangling[^missing] reference.')
    expect(el.querySelector('sup.footnote-ref')).toBeNull()
    expect(el.textContent).toContain('[^missing]')
  })
})

/* ------------------------------------------------------------------ *
 * Headings and links
 * ------------------------------------------------------------------ */

describe('headings', () => {
  it('adds an id and an anchor that agree with the parser slug', () => {
    const el = render('## Hello, World!\n\ntext')
    const slug = slugifyHeading('Hello, World!')
    const h2 = el.querySelector('h2')!
    // The id is prefixed (see `headingElementId`); the anchor's href is the bare
    // slug, which is what the address bar shows.
    expect(h2.getAttribute('id')).toBe(headingElementId(slug))
    const anchor = h2.querySelector('a.heading-anchor')!
    expect(anchor.getAttribute('href')).toBe(`#${slug}`)
  })

  it('slugs headings containing wiki links and tags', () => {
    const el = render('# Notes on [[Known|Topic]] and #meta')
    const h1 = el.querySelector('h1')!
    expect(h1.getAttribute('id')).toBe(headingElementId(slugifyHeading('Notes on Topic and #meta')))
  })

  it('numbers repeated headings exactly as extractHeadings does', () => {
    const source = '# Daily\n\n## Log\n\nfirst\n\n## Log\n\nsecond\n\n## Log\n\nthird'
    const el = render(source)
    const ids = Array.from(el.querySelectorAll('h1, h2')).map((h) => slugOfHeadingId(h.getAttribute('id') ?? ''))

    expect(ids).toEqual(['daily', 'log', 'log-2', 'log-3'])
    // The outline panel and the palette look headings up by the parser's slug.
    expect(ids).toEqual(extractHeadings(source, 0).map((h) => h.slug))
    // …which only works because the ids are unique: getElementById takes one.
    expect(new Set(ids).size).toBe(ids.length)

    for (const h of Array.from(el.querySelectorAll('h2'))) {
      const anchor = h.querySelector('a.heading-anchor')!
      expect(anchor.getAttribute('href')).toBe(`#${slugOfHeadingId(h.getAttribute('id') ?? '')}`)
    }
  })

  it('numbers host headings without counting an embedded note', () => {
    const source = '## Log\n\n![[Logs]]\n\n## Log\n'
    const el = render(source, { ...vaultCtx, currentPath: 'Host.md' })
    const hostIds = Array.from(el.querySelectorAll('h2'))
      .filter((h) => h.closest('.embed-body') === null)
      .map((h) => slugOfHeadingId(h.getAttribute('id') ?? ''))

    expect(hostIds).toEqual(extractHeadings(source, 0).map((h) => h.slug))
    expect(hostIds).toEqual(['log', 'log-2'])
    // The embed numbers from its own file, so its slugs match its own parse.
    expect(el.querySelector('.embed-body h2')!.getAttribute('id')).toBe(headingElementId('log'))
  })
})

describe('links', () => {
  it('opens external links in a new tab safely', () => {
    const el = render('[GitHub](https://github.com/x)')
    const a = el.querySelector('a')!
    expect(a.classList.contains('external-link')).toBe(true)
    expect(a.getAttribute('target')).toBe('_blank')
    expect(a.getAttribute('rel')).toBe('noopener noreferrer')
    expect(a.getAttribute('href')).toBe('https://github.com/x')
  })

  it('treats linkified bare urls as external', () => {
    const el = render('Visit https://example.com today')
    const a = el.querySelector('a')!
    expect(a.classList.contains('external-link')).toBe(true)
    expect(a.getAttribute('rel')).toBe('noopener noreferrer')
  })

  it('routes relative markdown links through the vault', () => {
    const el = render('[Other](notes/Other.md)', {
      resolveLink: (target) => (target === 'notes/Other.md' ? 'notes/Other.md' : null),
    })
    const a = el.querySelector('a')!
    expect(a.classList.contains('internal-link')).toBe(true)
    expect(a.classList.contains('is-unresolved')).toBe(false)
    expect(a.getAttribute('data-href')).toBe('notes/Other.md')
    expect(a.getAttribute('href')).toBe('#')
  })

  it('marks unresolved relative links and leaves anchors alone', () => {
    const el = render('[Gone](Gone.md) and [Top](#top)')
    const [gone, top] = Array.from(el.querySelectorAll('a'))
    expect(gone!.classList.contains('is-unresolved')).toBe(true)
    expect(top!.getAttribute('href')).toBe('#top')
    expect(top!.classList.contains('internal-link')).toBe(false)
  })

  // The desktop app opens another program with it, which is only for a button of its own.
  it.each(['[x](spacelink-ask:claude?q=Hello)', '<a href="spacelink-ask:claude?q=Hello" target="_blank">x</a>', '[x]\n\n[x]: spacelink-ask:codex?q=Hello', '[x](claude://claude.ai/new?q=Hello)'])(
    'leads to no other program from a note: %s',
    (source) => {
      const el = render(source)
      expect(el.textContent).toContain('x')
      expect(el.querySelector('[href^="spacelink-ask"], [href^="claude"]')).toBeNull()
    },
  )
})

/* ------------------------------------------------------------------ *
 * Frontmatter
 * ------------------------------------------------------------------ */

describe('frontmatter', () => {
  it('renders a property table ahead of the body', () => {
    const el = render('---\ntitle: My Note\nstatus: draft\n---\n\n# Body\n\ntext')
    const table = el.querySelector('.frontmatter table')!
    const keys = Array.from(table.querySelectorAll('th')).map((th) => th.textContent)
    expect(keys).toContain('title')
    expect(keys).toContain('status')
    expect(table.textContent).toContain('My Note')

    // the frontmatter never leaks into the body
    expect(el.querySelector('h1')!.textContent).toContain('Body')
    const body = el.querySelectorAll('p')
    expect(Array.from(body).map((p) => p.textContent).join(' ')).not.toContain('title:')

    // and it comes first
    expect(el.firstElementChild!.classList.contains('frontmatter')).toBe(true)
  })

  it('renders arrays as chips and tags as tag links', () => {
    const el = render('---\ntags: [alpha, beta]\naliases: [One, Two]\n---\n\nbody')
    const tags = Array.from(el.querySelectorAll('.frontmatter a.tag'))
    expect(tags.map((a) => a.getAttribute('data-tag'))).toEqual(['alpha', 'beta'])
    expect(tags.map((a) => a.textContent)).toEqual(['#alpha', '#beta'])

    const chips = Array.from(el.querySelectorAll('.frontmatter .frontmatter-chip'))
    expect(chips.map((c) => c.textContent)).toEqual(['One', 'Two'])
  })

  it('renders nothing when there is no frontmatter', () => {
    expect(render('just body text').querySelector('.frontmatter')).toBeNull()
  })

  it('renders nothing for an empty frontmatter block', () => {
    const el = render('---\n---\n\nbody')
    expect(el.querySelector('.frontmatter')).toBeNull()
    expect(el.textContent).toContain('body')
  })
})

/* ------------------------------------------------------------------ *
 * renderInline
 * ------------------------------------------------------------------ */

describe('renderInline', () => {
  it('renders without block wrapping', () => {
    const html = renderInline('**bold** and *em*')
    expect(html).not.toContain('<p>')
    const el = dom(html)
    expect(el.querySelector('strong')!.textContent).toBe('bold')
    expect(el.querySelector('em')!.textContent).toBe('em')
  })

  it('renders wiki links and tags neutrally (no vault context)', () => {
    const el = dom(renderInline('[[Known|Alias]] and #tag'))
    const link = el.querySelector('a.internal-link')!
    expect(link.textContent).toBe('Alias')
    // Without a resolver there is nothing to be unresolved against.
    expect(link.classList.contains('is-unresolved')).toBe(false)
    expect(el.querySelector('a.tag')!.getAttribute('data-tag')).toBe('tag')
  })

  it('sanitizes its input too', () => {
    const el = dom(renderInline('<img src=x onerror="alert(1)"> text'))
    expect(el.innerHTML).not.toContain('onerror')
    expect(el.textContent).toContain('text')
  })

  it('renders inline math', () => {
    expect(dom(renderInline('$a^2$')).querySelector('.katex')).not.toBeNull()
  })
})

/* ------------------------------------------------------------------ *
 * Re-entrancy / repeat calls
 * ------------------------------------------------------------------ */

describe('repeated rendering', () => {
  const source = [
    '---',
    'title: Repeat',
    'tags: [x]',
    '---',
    '',
    '# Heading',
    '',
    'Prose with [[Known]], #tag, $a^2$ and [ext](https://e.test).',
    '',
    '- [ ] todo',
    '- [x] done',
    '',
    '```ts',
    'const a = "[[nope]] #nope"',
    '```',
    '',
    '> [!note] Callout',
    '> body',
  ].join('\n')

  it('is stable across calls (no shared state leaks between renders)', () => {
    const first = renderMarkdown(source, ctx(vaultCtx))
    for (let i = 0; i < 5; i += 1) {
      expect(renderMarkdown(source, ctx(vaultCtx))).toBe(first)
    }
    const el = dom(first)
    expect(el.querySelectorAll('a.external-link').length).toBe(1)
    expect(el.querySelector('a.external-link')!.getAttribute('rel')).toBe('noopener noreferrer')
  })

  it('does not accumulate footnote definitions between renders', () => {
    renderMarkdown('a[^one]\n\n[^one]: first', ctx())
    const el = dom(renderMarkdown('b[^one] plain', ctx()))
    expect(el.querySelector('section.footnotes')).toBeNull()
    expect(el.textContent).toContain('[^one]')
  })
})

/* ------------------------------------------------------------------ *
 * What the reading view shows has to be what the index saw
 * ------------------------------------------------------------------ */

describe('heading ids the outline can always find', () => {
  for (const heading of ['Links', 'Body', 'Title', 'Children', 'Location', 'Images', 'Style', 'Forms']) {
    it(`## ${heading} keeps an id, although the sanitizer would strip the bare slug`, () => {
      const src = `# Note\n\n## ${heading}\n\ntext`
      const slug = parseNote(src, 'A.md').headings[1]!.slug
      const el = render(src)
      expect(el.querySelector('h2')!.getAttribute('id')).toBe(headingElementId(slug))
    })
  }

  it('never puts a bare name on the page that a bundled library could mistake for a global', () => {
    // `typeof process` is tested somewhere in every bundle; an element with
    // `id="process"` would answer "object".
    const el = render('## Process\n\n## Module\n\n## Exports')
    for (const h of Array.from(el.querySelectorAll('h2'))) expect(h.id.startsWith('h-')).toBe(true)
    expect(el.querySelector('#process')).toBeNull()
  })
})

describe('the rendered id matches the parser slug for every heading spelling', () => {
  const cases = [
    '## _em_ text',
    '## __bold__ text',
    '## [[Note#Head]]',
    '## A &amp; B',
    '## <b>x</b> y',
    '## `code` and *stars*',
    '## Title ##',
    'line one\nline two\n===',
  ]
  for (const src of cases) {
    it(JSON.stringify(src), () => {
      const slug = parseNote(src, 'A.md').headings[0]!.slug
      const el = render(src)
      expect(el.querySelector('h1, h2')!.getAttribute('id')).toBe(headingElementId(slug))
    })
  }

  it('an image in one heading does not renumber a later duplicate', () => {
    const src = '## ![alt](i.png) Title\n\n## Title'
    const slugs = parseNote(src, 'A.md').headings.map((h) => h.slug)
    const ids = Array.from(render(src).querySelectorAll('h2')).map((h) => h.id)
    expect(ids).toEqual(slugs.map(headingElementId))
  })

  it('falls back to the rendered text for a heading the parser does not index', () => {
    // `> # Quoted` lives inside a container; the parser lists no heading for it,
    // and the renderer still gives it a usable id.
    expect(render('> # Quoted').querySelector('h1')!.id).toBe(headingElementId('quoted'))
  })
})

describe('nested callouts', () => {
  it('renders an inner [!warning] inside an outer [!note] as a callout too', () => {
    const el = render('> [!note] Outer\n> text\n> > [!warning] Inner\n> > inner text')
    const outer = el.querySelector('div.callout[data-callout="note"]')!
    const inner = outer.querySelector('.callout-body div.callout[data-callout="warning"]')!
    expect(inner).not.toBeNull()
    expect(inner.querySelector('.callout-title')!.textContent).toBe('Inner')
    expect(el.textContent).not.toContain('[!warning]')
  })
})

describe('![[Note#^id]] embeds the block that carries the id, and nothing above it', () => {
  const B = '# Intro\nfirst paragraph\n## Log\n- a list item\nthe block ^blk\n\n- x\n- y\nalone ^al\n\npara one\npara two ^p2\n## Head ^hd\ntext\n## Under\nright under ^ru'
  const embedCtx: Partial<RenderContext> = {
    currentPath: 'A.md',
    resolveLink: (t) => (t === 'B' ? 'B.md' : null),
    getEmbedContent: (p) => (p === 'B.md' ? B : null),
  }
  const body = (id: string): string => render(`![[B#^${id}]]`, embedCtx).querySelector('.embed-body')!.innerHTML

  it('stops at the heading above, not at the previous blank line', () => {
    const html = body('blk')
    expect(html).toContain('the block')
    expect(html).not.toContain('<h1')
    expect(html).not.toContain('<h2')
    expect(html).not.toContain('first paragraph')
    // `the block` is a lazy continuation of the list item, so the item is the
    // block — the way the reading view lays it out.
    expect(html).toContain('a list item')
  })

  it('a lazy continuation of a later item embeds that item alone', () => {
    const html = body('al')
    expect(html).toContain('alone')
    expect(html).toContain('<li>y')
    expect(html).not.toContain('<li>x')
  })

  it('a paragraph of two lines is embedded whole', () => {
    const html = body('p2')
    expect(html).toContain('para one')
    expect(html).toContain('para two')
    expect(html).not.toContain('alone')
  })

  it('a paragraph directly under a heading does not take the heading with it', () => {
    const html = body('ru')
    expect(html).toContain('right under')
    expect(html).not.toContain('<h2')
    expect(html).not.toContain('Under')
  })

  it('a heading carrying the id is a block of its own', () => {
    const html = body('hd')
    expect(html).toContain('<h2')
    expect(html).not.toContain('para two')
  })
})

describe('a fence opened on the bullet line', () => {
  it('is a code block in the reading view — and the parser masks it the same way', () => {
    const src = '- ```js\n  [[InCode]] #intag\n  ```\n'
    const el = render(src)
    expect(el.querySelector('pre.code-block')).not.toBeNull()
    expect(el.querySelector('.internal-link')).toBeNull()
    expect(parseNote(src, 'A.md').links).toEqual([])
  })
})

describe('a backslash-escaped [[link]]', () => {
  it('is literal text in the reading view, and no link in the index', () => {
    const el = render('see \\[[Not A Link]] here')
    expect(el.querySelector('.internal-link')).toBeNull()
    expect(el.textContent).toContain('[[Not A Link]]')
    expect(parseNote('see \\[[Not A Link]] here', 'A.md').links).toEqual([])
  })
})

/* ------------------------------------------------------------------ *
 * %%comments%%, ==highlights==, ^[inline footnotes], ^block-ids
 * ------------------------------------------------------------------ */

/** The text a reader sees, with whitespace as the browser shows it. */
function seen(source: string, patch: Partial<RenderContext> = {}): string {
  return (render(source, patch).textContent ?? '').replace(/\s+/g, ' ').trim()
}

describe('%%comments%% are not shown to the reader', () => {
  const HIDDEN: Array<[name: string, source: string, shown: string]> = [
    ['in a line', 'a %%secret%% b', 'a b'],
    ['glued to words', 'a%%secret%%b', 'ab'],
    ['a line of its own', 'a\n\n%%secret%%\n\nb', 'a b'],
    ['over many lines', 'a\n\n%%\nsecret\n\n# secret\n\n- secret\n%%\n\nb', 'a b'],
    ['from the middle of one paragraph to the middle of another', 'a %%secret\n\nsecret%% b', 'a b'],
    ['around a code block', 'a\n\n%%\n```js\nsecret\n```\n%%\n\nb', 'a b'],
    ['around a code block that is never closed', 'a\n\n%%\n```js\nsecret\n%%\n\nb', 'a b'],
    ['around math and an HTML comment', 'a\n\n%%\n$$ secret\n<!-- secret\n%%\n\nb', 'a b'],
    ['in a list', '- a\n- b %%secret%%\n- %%secret%%\n- c', 'a b c'],
    ['in a list, over lines', '- a %%secret\n  secret%%\n  b\n- c', 'a b c'],
    ['in a table', '| a | b |\n| --- | --- |\n| %%secret%% | c %%secret|secret%% |', 'a b c'],
    ['in a table with a stray backtick', '| a | b |\n| - | - |\n| ` | %%secret%% |\n| ` | c |', 'a b ` ` c'],
    ['in a heading', '## a %%secret%%', 'a#'],
    ['in bold', '**a %%secret%%**', 'a'],
    ['in a quote, over lines', '> a\n> %%secret\n> secret%%\n> b', 'a b'],
    ['in a link', '[a%%secret%%](https://x.dev)', 'a'],
    ['in a wiki link', '[[a%%secret%%]]', 'a'],
    ['after a stray backtick', 'it`s a %%secret%%\n\nand `b`', 'it`s a and b'],
    ['between two backticks in different blocks', '- a ` %%secret%%\n- b `', 'a ` b `'],
    ['between $$ signs in different paragraphs', 'a $$ b\n\n%%secret\n\nsecret%%\n\n$$ c', 'a $$ b $$ c'],
    ['after a code block in a quote', '> ```\n> a\n\n%%secret\n\nsecret%%', 'a'],
    ['after a code block that ends with its list', '- ```\n  a\n\nb %%secret\n\nsecret%%', 'a b'],
    ['behind an HTML comment, where a backtick makes no code', '<!-- x -->a `%%secret%%`', 'a ``'],
    ['in raw HTML, where a fence makes no code', '<div>\n```\na %%secret%%\n```\n</div>', '``` a ```'],
    ['in a footnote', 'a[^1]\n\n[^1]: b %%secret%%', 'a1 b ↩'],
    ['with Windows line ends', 'a\r\n\r\n%%\r\nsecret\r\n%%\r\n\r\nb', 'a b'],
  ]
  for (const [name, source, shown] of HIDDEN) {
    it(name, () => {
      const html = renderMarkdown(source, ctx())
      expect(html).not.toContain('secret')
      expect(html).not.toMatch(/\uFDD0|%EF%B7%90/i)
      expect(seen(source)).toBe(shown)
    })
  }

  it('leaves an open %% without an end as it is, and all after it', () => {
    expect(seen('100%% sure\n\n# Title')).toBe('100%% sure Title#')
  })

  it('leaves an escaped sign as it is', () => {
    expect(seen('a \\%\\% b \\%\\%')).toBe('a %% b %%')
  })

  it('leaves code and formulas as they are', () => {
    expect(seen('`%%a%%`')).toBe('%%a%%')
    expect(seen('```\n%%a%%\n```')).toBe('%%a%%')
    expect(seen('> ```\n> %%a%%\n> ```')).toBe('%%a%%')
    expect(seen('- b\n\n  ~~~\n  %%a%%\n  ~~~')).toBe('b %%a%%')
    expect(seen('b\n\n    %%a%%\n')).toBe('b %%a%%')
    expect(render('$$\nx %%a%%\n$$').querySelector('.math-block')).not.toBeNull()
  })

  it('does not take text between two code spans for a comment', () => {
    expect(seen('`%%` starts it and `%%` ends it')).toBe('%% starts it and %% ends it')
  })

  it('keeps a callout and a tight list in one piece', () => {
    const callout = render('> [!note] T\n> a\n> %%secret\n> secret%%\n> b')
    expect(callout.querySelectorAll('blockquote, .callout')).toHaveLength(1)
    expect(callout.querySelector('.callout-body')?.textContent).toMatch(/a\s+b/)
    expect(render('- a\n- %%secret%%\n- b').querySelectorAll('li')).toHaveLength(3)
  })

  it('makes no new structure out of what stands beside it', () => {
    expect(render('%%x%%# a').querySelector('h1')).toBeNull()
    expect(render('%%x%%    a').querySelector('pre')).toBeNull()
    expect(render('a\n- %%x%%').querySelector('h2')).toBeNull()
    expect(render('[%%x%%[a]]').querySelector('.internal-link')).toBeNull()
  })

  it('keeps the line of a task that stands under a comment', () => {
    const source = '---\na: 1\n---\n%%\nx\n\ny\n%%\n- [ ] a %%z%%\n- [x] %%z%% b'
    const boxes = [...render(source).querySelectorAll('.task-checkbox')]
    expect(boxes.map((box) => source.split('\n')[Number(box.getAttribute('data-line'))])).toEqual([
      '- [ ] a %%z%%',
      '- [x] %%z%% b',
    ])
  })

  it('hides it in an embedded note, also when only a part inside the comment is asked for', () => {
    const vault: Partial<RenderContext> = {
      resolveLink: () => 'Other.md',
      getEmbedContent: () => 'a %%secret%%\n\n%%\n# Private\n\nsecret ^x\n%%\n\nb',
    }
    expect(seen('![[Other]]', vault)).toBe('Othera b')
    expect(renderMarkdown('![[Other#Private]]', ctx(vault))).not.toContain('secret')
    expect(renderMarkdown('![[Other#^x]]', ctx(vault))).not.toContain('secret')
  })

  it('asks the vault for the name without the comment', () => {
    const asked: string[] = []
    const resolveLink = (target: string): string => {
      asked.push(target)
      return 'A.md'
    }
    renderMarkdown('[[A%%x%%b]] [c](D%%x%%e.md)', ctx({ resolveLink }))
    expect(asked).toEqual(['Ab', 'De.md'])
  })

  it('cannot be used to carry something past the sanitizer', () => {
    const html = renderMarkdown(
      '<scr%%x%%ipt>alert(1)</scr%%x%%ipt> <img src=x on%%x%%error=alert(1)> ' +
        '<a href="java%%x%%script:alert(1)">a</a> [b](java%%x%%script:alert(1)) ' +
        '<a href="java\uFDD0script:alert(1)">c</a>',
      ctx(),
    )
    const host = dom(html)
    expect(host.querySelector('script')).toBeNull()
    expect(host.querySelector('[onerror]')).toBeNull()
    for (const a of host.querySelectorAll('a')) expect(a.getAttribute('href') ?? '').not.toMatch(/script/i)
  })
})

describe('==highlights==', () => {
  it('are marked, with other marks inside and around', () => {
    expect(render('a ==b== c').querySelector('mark')?.textContent).toBe('b')
    expect(render('==a **b** [[c]]==').querySelector('mark')?.innerHTML).toContain('<strong>b</strong>')
    expect(render('**==a==**').querySelector('strong > mark')?.textContent).toBe('a')
    expect(render('| a |\n| - |\n| ==b== |').querySelector('td mark')?.textContent).toBe('b')
    expect(render('> [!note] ==T==\n> - ==b==').querySelectorAll('mark')).toHaveLength(2)
    expect(render('==a== and ==b==').querySelectorAll('mark')).toHaveLength(2)
  })

  it('need the signs to stand against the text, and to be exactly two', () => {
    for (const source of ['a == b == c', '== a ==', '==a ==', '==a', 'a === b', 'a===b and c===d', '====', '\\==a=='])
      expect(render(source).querySelector('mark')).toBeNull()
  })

  it('are not made in code or formulas', () => {
    const html = render('`==a==` $x ==y== z$ [[a|==b==]]\n\n```\n==a==\n```\n\n$$\n==a==\n$$')
    expect(html.querySelector('mark')).toBeNull()
  })
})

describe('^[inline footnotes]', () => {
  it('are numbered together with the others, in the order of the text', () => {
    const html = render('a^[one] b[^x] c^[two **bold**]\n\n[^x]: named')
    expect([...html.querySelectorAll('.footnote-ref')].map((ref) => ref.textContent)).toEqual(['1', '2', '3'])
    expect([...html.querySelectorAll('.footnote-item')].map((li) => li.textContent?.replace('↩', '').trim())).toEqual([
      'one',
      'named',
      'two bold',
    ])
    expect(html.querySelector('.footnote-item strong')?.textContent).toBe('bold')
  })

  it('link to the note and back, and share no id with a named one', () => {
    const html = render('a^[one] b[^inline-1] c^[two]\n\n[^inline-1]: named')
    const ids = [...html.querySelectorAll('[id]')].map((el) => el.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const a of html.querySelectorAll('.footnote-ref a, .footnote-backref')) {
      expect(ids).toContain(a.getAttribute('href')?.slice(1))
    }
    expect(ids).toHaveLength(6)
  })

  it('may hold links, brackets and code', () => {
    const html = render('a^[see [[B]], [c](https://c.dev) and `]`] d')
    expect(html.querySelector('p')?.textContent).toBe('a1 d')
    expect(html.querySelectorAll('.footnote-item a:not(.footnote-backref)')).toHaveLength(2)
    expect(html.querySelector('.footnote-item code')?.textContent).toBe(']')
  })

  it('are left alone in code, in formulas, empty, open, escaped, and before a wiki link', () => {
    for (const source of ['`^[a]`', '$x^[2]$', '^[]', '^[ ]', '^[a', '\\^[a]', 'see^[[B]]'])
      expect(render(source).querySelector('.footnotes')).toBeNull()
    expect(render('see^[[B]]').querySelector('.internal-link')?.textContent).toBe('B')
  })

  it('work in lists, tables and callouts, and are sanitized', () => {
    const html = render('- a^[1]\n\n| b^[2] |\n| - |\n\n> [!note] T^[3]\n> c^[<img src=x onerror=alert(1)>]')
    expect(html.querySelectorAll('.footnote-item')).toHaveLength(4)
    expect(html.querySelector('[onerror]')).toBeNull()
  })
})

describe('^block-ids', () => {
  const at = (source: string, id: string): Element | null => render(source).querySelector(`[id="block-${id}"]`)

  it('are not shown at the end of a block, and the block can be found by them', () => {
    expect(at('a\nb ^x1\n\nc', 'x1')?.outerHTML).toBe('<p id="block-x1">a\nb</p>')
    expect(at('a **b** ^x1', 'x1')?.textContent).toBe('a b')
    expect(at('a\n^x1', 'x1')?.outerHTML).toBe('<p id="block-x1">a</p>')
    expect(seen('- a ^x\n  - b ^y\n- [ ] c ^z')).toBe('a b c')
    expect(at('- a ^x\n  - b ^y', 'y')?.tagName).toBe('LI')
    expect(at('- [ ] c ^z', 'z')?.className).toBe('task-item')
    expect(at('> a ^q', 'q')?.tagName).toBe('P')
    expect(at('> [!note] T ^c\n> a', 'c')?.className).toBe('callout')
  })

  it('belong to the block above when they stand alone', () => {
    expect(at('- a\n- b\n\n^x', 'x')?.tagName).toBe('UL')
    expect(at('| a |\n| - |\n| b |\n\n^x', 'x')?.tagName).toBe('TABLE')
    expect(at('> a\n\n^x', 'x')?.tagName).toBe('BLOCKQUOTE')
    expect(at('```\na\n```\n^x', 'x')?.className).toBe('code-block')
    expect(at('$$\na\n$$\n^x', 'x')?.className).toBe('math-block')
    expect(at('> - a\n>\n> ^x', 'x')?.tagName).toBe('UL')
    for (const above of ['- a', '| a |\n| - |\n| b |', '> a']) expect(seen(`${above}\n\n^x`)).not.toContain('^')
  })

  it('directly under a table are not a row of it', () => {
    const html = render('| a | b |\n| - | - |\n| c | d |\n^x')
    expect(html.querySelectorAll('tr')).toHaveLength(2)
    expect(html.querySelector('table')?.id).toBe('block-x')
    expect(render('| a |\n| - |\n| ^x |').querySelectorAll('tr')).toHaveLength(2)
  })

  it('leave a heading the id the outline looks for', () => {
    const html = render('## Title ^x')
    expect(html.querySelector('h2')?.id).toBe('h-title')
    expect(html.querySelector('h2 [id="block-x"]')).not.toBeNull()
    expect(html.textContent).not.toContain('^x')
  })

  it('are used once, and may stand behind an embed', () => {
    const html = render('a ^x\n\nb ^x')
    expect(html.querySelectorAll('[id="block-x"]')).toHaveLength(1)
    expect(html.textContent).not.toContain('^x')
    const vault = { resolveLink: () => 'O.md', getEmbedContent: () => 'o' }
    expect(render('![[O]] ^x', vault).querySelector('[id="block-x"] .embed')).not.toBeNull()
  })

  it('stay text in the middle of a line, in code, escaped, and with nothing above', () => {
    expect(seen('a ^x b')).toBe('a ^x b')
    expect(seen('a^x')).toBe('a^x')
    expect(seen('`a ^x`')).toBe('a ^x')
    expect(seen('a \\^x')).toBe('a ^x')
    expect(seen('^x')).toBe('^x')
    expect(seen('```\na ^x\n```')).toBe('a ^x')
  })

  it('of a list or a table find it for ![[Note#^id]]', () => {
    const vault = (content: string): Partial<RenderContext> => ({
      resolveLink: () => 'O.md',
      getEmbedContent: () => content,
    })
    const list = render('![[O#^x]]', vault('p\n\n- a\n- b\n\n- c\n\n^x\n\nq'))
    expect(list.querySelectorAll('.embed-body li')).toHaveLength(3)
    expect(list.querySelector('.embed-body')?.textContent).not.toMatch(/[pq^]/)
    expect(render('![[O#^x]]', vault('p\n\n| a |\n| - |\n| b |\n^x')).querySelectorAll('tr')).toHaveLength(2)
    expect(render('![[O#^x]]', vault('```\na\n\nb\n```\n\n^x')).querySelector('pre')?.textContent).toBe('a\n\nb\n')
  })
})

describe('files of the vault that are not notes', () => {
  /** A vault with these files, whatever a note calls them. */
  const files: Partial<RenderContext> = { resolveLink: () => null, resolveFile: (target) => (/^gone/.test(target) ? null : `Docs/${target.split('#')[0]}`) }
  const place = (source: string, patch = files): HTMLElement => {
    const found = render(source, patch).querySelector<HTMLElement>('.live-embed')
    if (!found) throw new Error('no place')
    return found
  }

  it.each([
    ['![[Report.pdf]]', 'pdf'],
    ['![[talk.mp3]]', 'audio'],
    ['![[talk.OGG]]', 'audio'],
    ['![[film.mkv]]', 'video'],
    ['![[Books.base]]', 'base'],
    ['![[Board.canvas]]', 'canvas'],
  ])('%s gets a place of the kind %s, with a link in it', (source, kind) => {
    const found = place(source)
    expect(found.dataset.kind).toBe(kind)
    expect(found.dataset.from).toBe('Note.md')
    expect(found.dataset.path).toBe(`Docs/${source.slice(3, -2)}`)
    expect(found.textContent).toBe(source.slice(3, -2))
    expect(found.querySelector('a.internal-link')?.getAttribute('data-href')).toBe(found.dataset.path)
    // A block in a paragraph would be thrown out of it by the browser.
    expect(found.closest('p')).toBeNull()
  })

  it('passes on the page, the view and the size', () => {
    expect(place('![[Report.pdf#page=3&height=400]]').dataset.subpath).toBe('page=3&height=400')
    expect(place('![[Books.base#To read]]').dataset.subpath).toBe('To read')
    const sized = place('![[Report.pdf|600x400]]')
    expect([sized.dataset.size, sized.textContent]).toEqual(['600x400', 'Report.pdf'])
    const named = place('![[Report.pdf|The report]]')
    expect([named.dataset.size, named.textContent]).toEqual([undefined, 'The report'])
  })

  it('says it is missing when the file is, and when nobody can tell', () => {
    for (const el of [render('![[gone.pdf]]', files), render('![[Report.pdf]]', { resolveLink: () => null })]) {
      expect(el.querySelector('.live-embed')).toBeNull()
      expect(el.querySelector('.embed-missing')).not.toBeNull()
    }
  })

  it('is only a link for a file that cannot be shown in a note', () => {
    const el = render('![[page.html]] ![[data.csv]]', files)
    expect(el.querySelector('.live-embed')).toBeNull()
    expect([...el.querySelectorAll('a.internal-link')].map((link) => link.textContent)).toEqual(['page.html', 'data.csv'])
  })

  it('keeps the paragraph of what is only a line of text', () => {
    const el = render('![[gone.pdf]]\n\n![[page.html]]\n\n![[Report.pdf]]', files)
    expect([...el.children].map((one) => `${one.tagName} ${one.textContent}`)).toEqual(['P ![[gone.pdf]]', 'P page.html', 'DIV Report.pdf'])
  })

  it('leaves a note called Report.pdf.md in front, as a click on the link does', () => {
    const el = render('![[Report.pdf]]', { ...files, resolveLink: () => 'Report.pdf.md', getEmbedContent: () => 'the note' })
    expect(el.querySelector('.live-embed')).toBeNull()
    expect(el.textContent).toContain('the note')
  })

  it('is found in a note that is embedded, from where that note is', () => {
    const asked: string[] = []
    const found = place('![[Inner]]', {
      resolveLink: (target) => (target === 'Inner' ? 'Deep/Inner.md' : null),
      getEmbedContent: () => '![[Report.pdf]]',
      resolveFile: (target, from) => (asked.push(from), target.endsWith('.pdf') ? target : null),
    })
    expect(found.dataset.from).toBe('Deep/Inner.md')
    expect(asked).toContain('Deep/Inner.md')
  })

  it.each(['- ![[a.mp3]]', '> [!note]\n> ![[a.mp3]]', '| a |\n| - |\n| ![[a.mp3]] |', 'before ![[a.mp3]] after'])('has its place in %j', (source) => {
    expect(place(source).dataset.kind).toBe('audio')
  })

  it('links to a file that is there are not shown as missing', () => {
    const classOf = (source: string): string => render(source, files).querySelector('a')!.className
    expect(classOf('[[Report.pdf]]')).not.toContain('is-unresolved')
    expect(classOf('[the report](Report.pdf)')).not.toContain('is-unresolved')
    expect(classOf('[[gone.pdf]]')).toContain('is-unresolved')
  })

  it('does not let a name break out of the place', () => {
    const el = render('![[a"><img src=x onerror=alert(1)>.pdf]]', { ...files, resolveFile: (target) => target })
    expect(el.querySelector('img')).toBeNull()
    expect(el.querySelector<HTMLElement>('.live-embed')?.dataset.path).toContain('onerror')
  })

  it('a base in a code block keeps every sign of its text', () => {
    const text = 'filters: "scores[0]>3 && a --> b"\nviews:\n  - type: table # <b> & "x"\n'
    const found = place(`\`\`\`base\n${text}\`\`\``)
    expect([found.dataset.kind, found.dataset.path]).toEqual(['base', undefined])
    expect(found.textContent).toBe(text)
  })

  it('a base in a code block stays code without a vault, and when it is very long', () => {
    expect(render('```base\nviews: []\n```').querySelector('.live-embed')).toBeNull()
    expect(render(`\`\`\`base\n${'#'.repeat(100 * 1024)}\n\`\`\``, files).querySelector('.live-embed')).toBeNull()
  })
})

describe('spacelink: links', () => {
  it.each([
    ['spacelink:search?q=tag%3Aidea%20red', { open: 'search', query: 'tag:idea red' }],
    ['spacelink:folder?path=Books%2FNew', { open: 'folder', path: 'Books/New' }],
    ['SpaceLink:graph', { open: 'graph' }],
    ['spacelink:brain', { open: 'brain' }],
  ])('%s opens something', (href, asked) => {
    const link = render(`[go](${href})`).querySelector<HTMLElement>('a')!
    expect(link.getAttribute('href')).toBe('#')
    expect(link.className).toContain('internal-link')
    expect(readAppLink(link.dataset.app!)).toEqual(asked)
  })

  it.each(['spacelink:delete?path=a.md', 'spacelink:', 'spacelink:search', 'spacelink://graph', 'spacelink:javascript:alert(1)'])(
    '%s is plain text, with what stands around it',
    (href) => {
      const el = render(`a [**go**](${href}) and [next](https://x.test)`)
      expect(el.textContent?.trim()).toBe('a go and next')
      expect([...el.querySelectorAll('a')].map((link) => link.textContent)).toEqual(['next'])
      expect(el.querySelector('strong')?.textContent).toBe('go')
    },
  )
})

describe('time to render a hostile note', () => {
  const HOSTILE: Array<[name: string, source: string]> = [
    ['1 MB with one open %%', `${'word '.repeat(200_000)}%% word`],
    ['1 MB in one comment', `%%${'word\n'.repeat(200_000)}%%`],
    ...['%%a%% b\n\n', '%%', '%% ` ', '^[a ', ' ^a', '^a\n\n', '==a ', '[a](spacelink:b) ', '![[a.pdf]] ', '[a][', '!['].map((piece): [string, string] => [
      `${JSON.stringify(piece)} over and over`,
      piece.repeat(200_000 / piece.length),
    ]),
  ]
  // Far above what any of them takes; a rule that searches the rest from every sign would need minutes.
  for (const [name, source] of HOSTILE) {
    it(name, { timeout: 30_000 }, () => {
      const from = performance.now()
      renderMarkdown(source, ctx({ resolveFile: (target) => target }))
      expect(performance.now() - from).toBeLessThan(8_000)
    })
  }
})

describe('a part of a note', () => {
  const text = (part: string): string => (render(VAULT['Sections.md']!, { part }).textContent ?? '').replace(/\s+/g, ' ').trim()

  it('is what the heading or the block holds', () => {
    expect(text('#Two')).toBe('Two# second para # not a heading')
    expect(text('One#Two')).toBe('Two# second para # not a heading')
    expect(render(VAULT['Blocks.md']!, { part: '#^task1' }).textContent?.trim()).toBe('pick me')
  })

  it('is the whole note when it is not there', () => {
    expect(text('#Four')).toContain('third para')
    expect(text('#^none')).toContain('third para')
  })

  it('keeps the lines of the note, so that a box ticks its own task', () => {
    const box = (note: string, part: string): string =>
      sourceLineOf(render(VAULT[note]!, { part, currentPath: note }).querySelector('.task-checkbox')!)
    expect(box('Chapters.md', '#Two')).toBe('- [ ] under two')
    expect(box('Meta.md', '#Meta')).toBe('- [ ] after frontmatter')
  })

  it('has no table of properties, which are of the note', () => {
    expect(render(VAULT['Meta.md']!, { part: '#Meta' }).querySelector('table')).toBeNull()
  })

  const NOTE = '# One\n\nA claim[^a] and [a page][site].\n\n# Two\n\nmore[^b]\n\n[^a]: Because.\n[^b]: Not here.\n\n[site]: https://example.org\n'

  it('has the footnotes and the addresses that the note gives further down', () => {
    const part = render(NOTE, { part: '#One' })
    expect(part.querySelector('.footnote-ref')?.textContent).toBe('1')
    expect([...part.querySelectorAll('.footnote-item')].map((item) => item.textContent)).toEqual(['Because. ↩'])
    expect(part.querySelector('.external-link')?.getAttribute('href')).toBe('https://example.org')
  })

  it('has them in another note as well, and where a piece of a note is drawn', () => {
    const getEmbedContent = (path: string): string | null => (path === 'A.md' ? NOTE : null)
    expect(render('![[A#One]]', { resolveLink: () => 'A.md', getEmbedContent }).querySelector('.embed .footnote-item')?.textContent).toBe('Because. ↩')
    const piece = render('A claim[^a]', { whole: NOTE })
    expect(piece.querySelector('.footnote-item')?.textContent).toBe('Because. ↩')
    expect(piece.querySelectorAll('.footnote-item')).toHaveLength(1)
  })
})

describe('readBlocks', () => {
  it('tells text from code, formulas, HTML, comments and properties, by line of the note', () => {
    const note = ['---', 'a: 1', '---', 'text', '', '```', '---', '```', '$$', 'x', '$$', '', '<div>', '</div>', '', 'end %%no%%'].join('\n')
    const { lines, isText, rules } = readBlocks(note)
    expect(lines).toHaveLength(16)
    expect(lines.filter((_, line) => isText[line]).filter(Boolean)).toEqual(['text', 'end'])
    expect(rules).toEqual([])
  })

  it('finds the lines that divide the note, and the texts of the footnotes', () => {
    const { rules, footnotes } = readBlocks('a[^x]\r\n\r\n---\r\n\r\n> ---\r\n\r\n[^x]: one\r\ntwo\r\n')
    expect(rules).toEqual([2])
    expect(footnotes).toEqual([{ label: 'x', text: 'one\ntwo', from: 6, to: 8 }])
  })
})

describe('blocksOf', () => {
  /** `type from-to`, with the depth and the info where there are any. */
  const read = (...lines: string[]): string[] =>
    blocksOf(lines.join('\n')).map(
      ({ type, from, to, depth, info }) => `${'  '.repeat(depth)}${type} ${from}-${to}${info === undefined ? '' : ` "${info}"`}`,
    )

  it('names every kind of block, by the lines of the note', () => {
    const note = [
      '---',
      'a: 1',
      '---',
      '# Head',
      'one',
      'two',
      '',
      '```ts title',
      'x',
      '```',
      '$$',
      'x',
      '$$',
      '<div>',
      '</div>',
      '',
      '| a |',
      '| - |',
      '| 1 |',
      '',
      '---',
      '',
      '    indented',
      '',
      '[^1]: foot',
      '',
      '[a]: https://example.org',
      '',
      '![[Plan#Costs|costs]]',
    ]
    expect(read(...note)).toEqual([
      'properties 0-3',
      'heading 3-4',
      'paragraph 4-6',
      'code 7-10 "ts"',
      'math 10-13',
      'html 13-15',
      'table 16-19',
      'rule 20-21',
      'code 22-23',
      'footnote 24-25',
      'definition 26-27',
      'embed 28-29 "Plan"',
    ])
  })

  it('has what stands in a list, a quote or a callout behind it, and one deeper', () => {
    expect(read('> [!Tip]- Title', '> - one', '>   > deep', '> ```mermaid', '> pie', '> ```', '', '> only', '> a quote', '', '')).toEqual([
      'callout 0-6 "tip"',
      '  paragraph 0-1',
      '  list 1-3',
      '    paragraph 1-2',
      '    quote 2-3',
      '      paragraph 2-3',
      '  code 3-6 "mermaid"',
      'quote 7-9',
      '  paragraph 7-9',
    ])
  })

  it('leaves the blank lines behind a list out, and those in a fence without an end in', () => {
    expect(read('- a', '- b', '', '', 'text')).toEqual(['list 0-2', '  paragraph 0-1', '  paragraph 1-2', 'paragraph 4-5'])
    expect(read('```', 'x', '', '')).toEqual(['code 0-3 ""'])
  })

  it('takes only a paragraph of embeds for one, and pictures for text', () => {
    expect(read('![[Plan]] ^id', '', '![[a.png]]', '', 'See ![[Plan]]', '', '![[a.png]] ![[Song.mp3]]', '', '![[#Below]]')).toEqual([
      'embed 0-1 "Plan"',
      'paragraph 2-3',
      'paragraph 4-5',
      'embed 6-7 "Song.mp3"',
      'embed 8-9 ""',
    ])
  })

  it('finds the comments that stand alone, over blank lines and beside each other too', () => {
    expect(read('text %%in it%%', '', '%%one%% %%two%%', '', '%%', 'long', '', '# no head', '%%', 'text', '```', '%%code%%', '```')).toEqual([
      'paragraph 0-1',
      'comment 2-3',
      'comment 4-9',
      'paragraph 9-10',
      'code 10-13 ""',
    ])
  })

  it('counts the lines the same with Windows endings, and a note of nothing but properties', () => {
    expect(blocksOf('a\r\n\r\n> [!note]\r\n> b\r\n').map(({ from, to }) => [from, to])).toEqual([[0, 1], [2, 4], [2, 4]])
    expect(read('---', 'a: 1', '---')).toEqual(['properties 0-3'])
    expect(blocksOf('')).toEqual([])
  })

  it('agrees with what is drawn', () => {
    const note = '> [!note] A\n> b\n\n> c\n\n![[Plan]]\n\n![[a.png]]\n\n- d\n\n```\ne\n```\n'
    const page = render(note, { resolveLink: () => 'Plan.md', getEmbedContent: () => 'x' })
    const count = (type: string): number => blocksOf(note).filter((block) => block.type === type).length
    expect([count('callout'), count('quote'), count('embed'), count('code')]).toEqual([
      page.querySelectorAll('.callout').length,
      page.querySelectorAll('blockquote').length - page.querySelectorAll('blockquote.callout').length,
      page.querySelectorAll('.embed').length,
      page.querySelectorAll('pre').length,
    ])
  })
})

describe('a footnote before a colon', () => {
  it('is a mark behind a word', () => {
    expect(render('As said[^1]: yes.\n\n[^1]: There.').querySelector('p')?.textContent).toBe('As said1: yes.')
  })
})

describe('a note that may ask no website for anything', () => {
  const WEB = [
    '![A cat](https://example.org/cat.png) ![](//example.org/dog.png)',
    '',
    '<img src="https:example.org/x.png" srcset="https://example.org/y.png 2x"><video src="https://example.org/v.mp4" poster="https://example.org/p.png"></video>',
    '<div style="background: url(https://example.org/b.png)">a</div><div style="background: u\\72l(https://example.org/b.png)">b</div>',
    '<svg><image href="https://example.org/s.png"/><rect fill="url(https://example.org/f.svg#a)"/></svg>',
    '',
    '![[here.png]] [a page](https://example.org/page)',
  ].join('\n')
  const resolveAsset = (): string => 'blob:here'

  it('has words where a picture from the web would be, and all else', () => {
    const page = render(WEB, { web: false, resolveAsset })
    expect(page.querySelector('a.external-link')?.getAttribute('href')).toBe('https://example.org/page')
    page.querySelector('a.external-link')!.remove()
    expect(page.innerHTML).not.toContain('example.org')
    expect([...page.querySelectorAll('img')].map((image) => [image.getAttribute('src'), image.alt])).toEqual([
      [null, 'A cat'],
      [null, 'Picture'],
      [null, 'Picture'],
      ['blob:here', 'here.png'],
    ])
  })

  it('is asked for: any other note shows them', () => {
    render(WEB, { web: false })
    expect(render(WEB).querySelector('img')?.getAttribute('src')).toBe('https://example.org/cat.png')
  })
})

describe('code in colours', () => {
  const fence = '```js\nconst a = "<b>"\n```\n\n```nosuch\nconst a\n```\n\n```\nplain\n```'
  const codes = (html: string): string[] => [...new DOMParser().parseFromString(html, 'text/html').querySelectorAll('pre > code')].map((code) => code.innerHTML)

  it('is plain until the language is there, and has classes and the same letters then', async () => {
    expect(codes(renderMarkdown(fence, ctx()))[0]).toBe('const a = "&lt;b&gt;"\n')
    await vi.waitFor(() => expect(codes(renderMarkdown(fence, ctx()))[0]).toContain('<span class="tok-keyword">const</span>'))
    const [js, unknown, plain] = codes(renderMarkdown(fence, ctx()))
    expect(js!.replace(/<[^>]*>/g, '')).toBe('const a = "&lt;b&gt;"\n')
    expect(js).toContain('<span class="tok-string">"&lt;b&gt;"</span>')
    expect(unknown).toBe('const a\n')
    expect(plain).toBe('plain\n')
  })

  it('is plain for one who reads the source of a note, unless they bring the colours', () => {
    expect(codes(renderMarkdown(fence, ctx({ math: 'source' })))[0]).toBe('const a = "&lt;b&gt;"\n')
    const colour = (info: string, code: string): string => `<span class="tok-${info}">${code.length}</span>`
    expect(codes(renderMarkdown(fence, ctx({ math: 'source', colour })))[0]).toBe('<span class="tok-js">16</span>')
    const html = renderMarkdown('![[b]]', ctx({ math: 'source', colour, resolveLink: () => 'b.md', getEmbedContent: () => fence }))
    expect(codes(html)[0]).toBe('<span class="tok-js">16</span>')
  })
})

describe('a diagram', () => {
  const note = 'Before\n\n```mermaid\nflowchart LR\n A["[[b|<the b>]]"]-->B["[[none]]"]\n```\n^flow'
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><script>alert(1)</script><text>Hello</text></svg>'
  afterEach(() => vi.unstubAllGlobals())

  it('is a picture with links under it, or its source for one who reads that', async () => {
    vi.stubGlobal(
      'Worker',
      class {
        onmessage?: (event: { data: unknown }) => void
        postMessage(): void {
          setTimeout(() => this.onmessage?.({ data: { svg, kind: 'Flowchart' } }))
        }
      },
    )
    const asked = ctx({ resolveLink: (target) => (target === 'b' ? 'b.md' : null) })
    const draw = (): Document => new DOMParser().parseFromString(renderMarkdown(note, asked), 'text/html')
    // Whatever stands there, a link to the block finds it.
    expect(draw().getElementById(blockElementId('flow'))!.textContent).toContain('flowchart LR')
    expect(draw().querySelector('pre.is-coming')).not.toBeNull()
    await vi.waitFor(() => expect(draw().querySelector('figure.diagram')).not.toBeNull())
    const page = draw()
    expect(page.querySelector('svg, script')).toBeNull()
    expect(page.querySelector('figure')!.id).toBe(blockElementId('flow'))
    const image = page.querySelector('img')!
    expect(image.alt).toBe('Flowchart: Hello')
    expect(atob(image.src.split(',')[1]!)).not.toContain('script')
    const links = [...page.querySelectorAll('.diagram-links a')]
    expect(links.map((a) => [a.getAttribute('data-href'), a.textContent, a.className])).toEqual([
      ['b', '<the b>', 'internal-link'],
      ['none', 'none', 'internal-link is-unresolved'],
    ])
    expect(page.querySelector('details pre')!.textContent).toBe('flowchart LR\n A["[[b|<the b>]]"]-->B["[[none]]"]\n')
    expect(renderMarkdown(note, { ...asked, math: 'source' })).toMatch(/<pre class="code-block" data-lang="mermaid" id="[^"]+"><code/)
  })
})

describe('HTML in a note that is made like that of the app', () => {
  const vault: Partial<RenderContext> = { resolveLink: (target) => `${target}.md`, getEmbedContent: () => '- [ ] of another note' }
  const box = '<input class="task-checkbox" type="checkbox" data-src="Other.md" data-line="0">'

  it.each([
    `<div class="embed" data-src="Other.md" data-href="Other"><ul><li class="task-item">${box}</li></ul></div>`,
    `> [!note]\n> <span class="task-item">${box}</span>`,
    '<div class="live-embed" data-kind="base" data-path="Other.base" data-from="Other.md">x</div>',
    '<div data-own="own-0" class="embed" data-src="Other.md">\n\n- [ ] a\n\n</div>',
  ])('has no say in where a click writes: %s', (source) => {
    const page = render(source)
    expect(page.querySelector('.embed, .live-embed, [data-src="Other.md"], [data-kind], [data-path], [data-own]')).toBeNull()
    for (const one of page.querySelectorAll('.task-checkbox')) expect(one.getAttribute('data-src')).toBe('Note.md')
  })

  it('has none of the classes that say where the app itself is in a note', () => {
    const page = render('<div class="live-embed-body mine"><i class="context-menu"></i><b class="modal-backdrop"></b></div>')
    expect(page.querySelector('.live-embed-body, .context-menu, .modal-backdrop')).toBeNull()
    expect(page.querySelector('.mine')).not.toBeNull()
  })

  // The number of the element behind it lands in the tag that was left open.
  it.each(['<div class="embed" data-src="Bad.md"', '<div class="embed" data-src="Bad.md" title=', '<div class="embed" data-src="Bad.md" title="', "<div class='embed' data-line='7' data-src='Bad.md' title='"])(
    'nor with a tag that never ends: %s',
    (tag) => {
      for (const next of ['![[Other]]', '- [ ] mine', '```base\nx\n```']) {
        const html = renderMarkdown(`${tag}\n\n${next}\n\n' " >`, ctx({ ...vault, resolveFile: () => null }))
        expect(dom(html).querySelector('[data-src="Bad.md"], [data-line="7"]')).toBeNull()
        expect(html).not.toMatch(/own[a-z0-9]{20}/)
      }
    },
  )

  it('has no field to write in, and its links leave the app where it is', () => {
    const page = render('<input type="password" placeholder="Password"><input><input type="checkbox"> <a href="https://example.com">x</a> <a href="#b">y</a>')
    expect([...page.querySelectorAll('input')].map(({ type }) => type)).toEqual(['hidden', 'hidden', 'checkbox'])
    expect([...page.querySelectorAll('a')].map(({ target, rel }) => `${target} ${rel}`)).toEqual(['_blank noopener noreferrer', ' '])
  })

  it.each(['ht&#9;tps://example.com', '/\\example.com', '\\\\example.com', '/&#9;/example.com', '&#1;https://example.com', 'Beds.md', '?a', '/other', ''])(
    'nor does a link that only a browser knows for one: "%s"',
    (href) => {
      for (const link of render(`<a href="${href}">x</a> <map><area href="${href}"></map> <svg><a xlink:href="${href}"><text>x</text></a></svg>`).querySelectorAll('a, area')) {
        if (link.hasAttribute('href') || link.hasAttribute('xlink:href')) expect(link.getAttribute('target')).toBe('_blank')
      }
    },
  )
})

describe('notes that show each other', () => {
  it('are drawn up to a number, and each one beyond it has its title and its link', () => {
    const names = Array.from({ length: 20 }, (_, at) => `N${at}`)
    const every = names.map((name) => `![[${name}]]`).join('\n\n')
    const page = render(every, { resolveLink: (target) => `${target}.md`, getEmbedContent: () => every })
    expect(page.querySelectorAll('.embed').length).toBeGreaterThanOrEqual(300)
    expect(page.querySelectorAll('.embed').length).toBeLessThan(400)
    const last = [...page.children].at(-1)!
    expect(last.getAttribute('data-href')).toBe('N19')
    expect(last.textContent).toBe('N19Not shown here: there are too many notes in this one.')
  })

  it('counts the letters too, and begins anew with the next drawing', () => {
    const vault: Partial<RenderContext> = { resolveLink: (target) => `${target}.md`, getEmbedContent: () => 'word '.repeat(120_000) }
    for (const _ of [1, 2]) expect(render('![[a]]\n\n![[b]]\n\n![[c]]', vault).querySelectorAll('.embed-cycle')).toHaveLength(1)
  })

  it('counts what is read to find a part, and leaves room for many parts of a long note', () => {
    const shownOf = (text: string): number => {
      const vault: Partial<RenderContext> = { resolveLink: (target) => `${target}.md`, getEmbedContent: () => text }
      return render('![[Big#^id]]\n\n'.repeat(100), vault).querySelectorAll('.embed:not(.embed-cycle)').length
    }
    expect(shownOf(`${`${'word '.repeat(40)}\n\n`.repeat(5_000)}last ^id`)).toBeLessThan(15)
    expect(shownOf(`${`${'word '.repeat(40)}\n\n`.repeat(300)}last ^id`)).toBe(100)
  })
})

describe('code in colours', () => {
  const colour = (_info: string, code: string): string => `<span class="tok-string">${code.replace(/</g, '&lt;')}</span>`

  it('is in the page as it was drawn, in each place its own', () => {
    const page = render('```js\n"a<b"\n```\n\n<div title="\n\n```js\nx\n```\n\n"></div>\n\n```js\nlast\n```', { colour })
    expect(page.querySelector('pre code')!.innerHTML).toBe('<span class="tok-string">"a&lt;b"\n</span>')
    expect([...page.querySelectorAll('pre')].at(-1)!.textContent).toBe('last\n')
  })

  it('stays out of an attribute that was left open before it', () => {
    for (const quote of ['"', "'", '']) {
      const html = renderMarkdown(`<div title=${quote}\n\n\`\`\`js\n" onmouseover=alert(1) x='\n\`\`\`\n\n${quote}></div>`, ctx({ colour: (_info, code) => code }))
      for (const element of dom(html).querySelectorAll('*')) expect(element.getAttributeNames().filter((name) => name.startsWith('on'))).toEqual([])
      expect(html).not.toMatch(/own[a-z0-9]{20}/)
    }
  })
})
