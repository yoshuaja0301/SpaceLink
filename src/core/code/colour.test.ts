import { beforeAll, describe, expect, it, vi } from 'vitest'

import { MAX_COLOURED, coloured, loadLanguages } from './colour'
import { LANGUAGES } from './languages'

/** The words a reader sees and copies. */
function textOf(html: string): string {
  const page = document.createElement('div')
  page.innerHTML = html
  return page.textContent!
}

/** A little of everything, and what trips one up who writes HTML. */
const SAMPLES: Record<string, string> = {
  ts: 'interface A<T> { b?: T }\nconst x: number = 0x1f // no </code></pre> <script>\n@dec class C extends D { get y() { return `a${x}&amp;` } }\n',
  tsx: 'const A = () => <p title="a&b">{1 < 2 ? "é" : null}</p>\n',
  html: '<!doctype html>\n<p class="a" onclick="x()">b &lt; c</p><script>let a = "</p>"</script><style>p{color:red}</style>\n',
  php: '<?php\n$a = "b"; // c\necho $a ?>\n<p>',
  rust: "fn main<'a>(x: &'a str) -> u8 { println!(\"{}\", x); 1u8 }\n",
  python: '@dec\ndef f(a: int) -> str:\n    """doc"""\n    return f"{a!r}" # \u05e9\n',
  css: '@media print { .a::before { content: "\\201c"; color: #fff } }\n',
  sql: "SELECT a.b, COUNT(*) FROM t WHERE c = 'd''e' -- f\n",
  sh: '#!/bin/sh\nfor f in "$@"; do echo ${f%.*} > /dev/null; done <<EOF\na\nEOF\n',
  diff: '--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new\n',
  yaml: 'a: 1\nb: [x, "y"] # c\n',
}
/** For the languages without a sample of their own: letters, marks, an emoji, tabs, and no end of the line. */
const ANY = 'name = "text" + 42; // <b>&amp;</b>\n\tif (a < b && c > d) { \'x\' }\n\n  # é 日本 \ud83d\ude00 \u05e9\u05dc\u05d5\u05dd\n/* open'

beforeAll(() => loadLanguages(LANGUAGES.map((one) => one.alias[0]!)), 60_000)

describe('coloured code', () => {
  it('is letter for letter what was written, in every language', () => {
    for (const { name, alias } of LANGUAGES) {
      for (const code of [ANY, ...Object.values(SAMPLES)]) {
        const html = coloured(alias[0]!, code)
        expect(html, name).not.toBeNull()
        expect(textOf(html!), name).toBe(code)
      }
    }
  })

  it('has spans with a class, and nothing else', () => {
    for (const { alias } of LANGUAGES) {
      for (const code of [ANY, ...Object.values(SAMPLES)]) {
        const rest = coloured(alias[0]!, code)!.replace(/<span class="tok-[a-z]+(?: tok-[a-z]+)*">|<\/span>/g, '')
        expect(rest).not.toMatch(/[<>]/)
      }
    }
  })

  it('finds what is worth a colour', () => {
    const classes = (lang: string): string[] => [...coloured(lang, SAMPLES[lang]!)!.matchAll(/tok-([a-z]+)/g)].map((m) => m[1]!)
    expect(classes('ts')).toEqual(expect.arrayContaining(['keyword', 'type', 'number', 'comment', 'string', 'operator']))
    expect(classes('html')).toEqual(expect.arrayContaining(['tag', 'property', 'string', 'keyword', 'meta']))
    expect(classes('rust')).toEqual(expect.arrayContaining(['keyword', 'type', 'function', 'string', 'number']))
    expect(classes('python')).toEqual(expect.arrayContaining(['keyword', 'function', 'comment', 'string']))
    expect(classes('diff')).toEqual(expect.arrayContaining(['inserted', 'deleted']))
    // Every one that is loaded colours something: a language that never does is a mistake in the list.
    for (const { name, alias } of LANGUAGES) {
      const any = [ANY, ...Object.values(SAMPLES)].some((code) => coloured(alias[0]!, code)!.includes('tok-'))
      expect(any, name).toBe(true)
    }
  })

  it('stays plain when the language is unknown or the code is long', () => {
    expect(coloured('brainfuck', '+')).toBeNull()
    expect(coloured('', 'a')).toBeNull()
    expect(coloured('js', 'a'.repeat(MAX_COLOURED + 1))).toBeNull()
    expect(coloured('js', '1'.repeat(MAX_COLOURED))).not.toBeNull()
  })

  it('tells when a language has arrived', async () => {
    vi.resetModules()
    const [fresh, ready] = await Promise.all([import('./colour'), import('../markdown/ready')])
    const arrived = new Promise<void>((resolve) => void ready.onPartReady(resolve))
    expect(fresh.coloured('lua', 'local a = 1')).toBeNull()
    await arrived
    expect(fresh.coloured('lua', 'local a = 1')).toContain('tok-keyword')
  })
})
