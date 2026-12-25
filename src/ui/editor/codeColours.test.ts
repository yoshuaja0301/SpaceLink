import { highlightTree } from '@lezer/highlight'
import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { beforeAll, expect, it } from 'vitest'

import { coloured, loadLanguages } from '../../core/code/colour'
import { markdownHighlightStyle } from './editorTheme'
import { noteLanguage } from './language'

const SAMPLES: Record<string, string> = {
  ts: 'interface A<T> { b?: T }\nconst x: number = 0x1f // no\n@dec class C extends D { get y() { return `a${x}` } }',
  rust: "fn main<'a>(x: &'a str) -> u8 { println!(\"{}\\n\", x); 1u8 }",
  python: '@dec\ndef f(a: int) -> str:\n    """doc"""\n    return len(a) + 1.5',
  css: '@media print { .a::before { content: "x"; color: #fff; top: 2px } }',
  diff: '--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new',
  sh: 'for f in "$@"; do echo ${f%.*} > /dev/null; done',
}

beforeAll(() => loadLanguages(Object.keys(SAMPLES)), 60_000)

/** Each coloured word with its class, as the reading view has them. */
function read(lang: string, code: string): string[] {
  const page = document.createElement('div')
  page.innerHTML = coloured(lang, code)!
  return [...page.querySelectorAll('span')].map((word) => `${word.className} ${word.textContent}`)
}

function edited(lang: string, code: string): string[] {
  const state = EditorState.create({ doc: `\`\`\`${lang}\n${code}\n\`\`\`\n`, extensions: [noteLanguage] })
  const start = lang.length + 4
  const words: string[] = []
  highlightTree(ensureSyntaxTree(state, state.doc.length, 5000)!, markdownHighlightStyle, (from, to, classes) => {
    if (from >= start && to <= start + code.length && classes.includes('tok-')) words.push(`${classes} ${state.sliceDoc(from, to)}`)
  })
  return words
}

it.each(Object.entries(SAMPLES))('%s has the colours in the editor that it has when it is read', (lang, code) =>
  expect(edited(lang, code)).toEqual(read(lang, code)))
