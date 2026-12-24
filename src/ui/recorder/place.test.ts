import { describe, expect, it } from 'vitest'

import { renderMarkdown } from '../../core/markdown/render'
import { lineInto, placeAfter, withLine } from './place'

const LINE = '![[Recording.webm]]'

/** `|` is the cursor. */
function put(marked: string): string | null {
  const at = marked.indexOf('|')
  const text = marked.replace('|', '')
  const change = lineInto(text, LINE, at)
  return change && text.slice(0, change.from) + change.insert + text.slice(change.from)
}

describe('a recording in a note', () => {
  it.each([
    ['an empty note', '|', `${LINE}\n`],
    ['an empty line', 'One\n\n|\n\nTwo', `One\n\n${LINE}\n\n\nTwo`],
    ['an empty line right below text', 'One\n|\nTwo', `One\n\n${LINE}\n\nTwo`],
    ['the middle of a paragraph', 'One li|ne\nand more\n\nTwo', `One line\nand more\n\n${LINE}\n\nTwo`],
    ['the end of the note', 'One|', `One\n\n${LINE}\n`],
    ['a list', '- a|\n- b\n\nTwo', `- a\n- b\n\n${LINE}\n\nTwo`],
    ['the properties', '---\ntitle: |x\n---\n# One\n\nTwo', `---\ntitle: x\n---\n# One\n\n${LINE}\n\nTwo`],
    ['an empty line of code', '```\na\n|\nb\n```\nTwo', `\`\`\`\na\n\nb\n\`\`\`\nTwo\n\n${LINE}\n`],
    ['a formula', '$$\na\n|\n$$\n\nTwo', `$$\na\n\n$$\n\n${LINE}\n\nTwo`],
    ['code that never ends', 'One\n\n```\na|', `One\n\n${LINE}\n\n\`\`\`\na`],
    ['a quote', '> a|\n> b\n\nTwo', `> a\n> b\n\n${LINE}\n\nTwo`],
  ])('goes with the cursor in %s', (_where, text, expected) => expect(put(text)).toBe(expected))

  it('goes below a table, and not into it', () => {
    const text = 'One\n\n| a |\n|---|\n| b |\n\nTwo'
    const change = lineInto(text, LINE, text.indexOf('b'))!
    expect(text.slice(0, change.from).endsWith('| b |')).toBe(true)
  })

  it('goes to the end where there is no cursor', () => {
    expect(withLine('One\n', LINE)).toBe(`One\n\n${LINE}\n`)
    expect(withLine('---\na: 1\n---\n', LINE)).toBe(`---\na: 1\n---\n\n${LINE}\n`)
  })

  it('goes below the file it goes on from, wherever the cursor is', () => {
    const text = `One\n\n${LINE}\n\nTwo`
    const next = '![[Recording 2.webm]]'
    // With the cursor in "One" it would come before it.
    expect(withLine(text, next, 0)).toBe(`One\n\n${next}\n\n${LINE}\n\nTwo`)
    expect(withLine(text, next, placeAfter(text, 'Recording.webm'))).toBe(`One\n\n${LINE}\n\n${next}\n\nTwo`)
    expect(placeAfter(text, 'Other.webm')).toBeUndefined()
    expect(placeAfter(text, undefined)).toBeUndefined()
  })

  it('is there once', () => {
    expect(withLine(`One\n\n${LINE}\n`, LINE)).toBeNull()
    expect(lineInto(`One ${LINE}`, LINE, 0)).toBeNull()
  })

  it('is shown wherever it was put', () => {
    for (const text of ['# One', '- a\n- b', '```\ncode', '> [!note]\n> a', 'a\nb', '| a |\n|---|\n| b |']) {
      const html = renderMarkdown(withLine(text, LINE)!, {
        currentPath: 'A.md',
        resolveLink: () => null,
        resolveFile: () => 'files/Recording.webm',
      })
      expect(html, text).toContain('class="live-embed" data-kind="video"')
    }
  })
})
