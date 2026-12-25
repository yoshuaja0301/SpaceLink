/**
 * SpaceLink — Markdown as the parser of the editor reads it: code in a fence has
 * its own language, fetched when a note first has it, and the properties of a
 * note are one block that folds from its first `---`.
 *
 * To Markdown the properties are a rule and a heading underlined with `---`. A
 * parser of a block cannot look ahead for the `---` that ends them, and once a
 * rule was read there it is kept while the lines below are written. So there are
 * two parsers, and the one that knows properties is only in use while the note
 * has them.
 */
import { markdown } from '@codemirror/lang-markdown'
import { foldEffect, foldNodeProp, language } from '@codemirror/language'
import type { Extension } from '@codemirror/state'
import { EditorSelection, EditorState } from '@codemirror/state'
import type { MarkdownConfig } from '@lezer/markdown'

import { languageFor } from '../../core/code/languages'
import { frontmatterEnd } from './blockRange'

/** The line that ends them, as `frontmatterEnd` reads it. */
const LAST = /^(?:-{3}|\.{3})[ \t]*$/

const propertiesBlock: MarkdownConfig = {
  defineNodes: [{ name: 'Properties', block: true }],
  props: [foldNodeProp.add({ Properties: (node, state) => ({ from: state.doc.lineAt(node.from).to, to: node.to }) })],
  parseBlock: [
    {
      name: 'Properties',
      before: 'LinkReference',
      parse(cx, line) {
        if (cx.lineStart !== 0) return false
        while (cx.nextLine() && !LAST.test(line.text));
        const to = cx.lineStart + line.text.length
        cx.nextLine()
        cx.addElement(cx.elt('Properties', 0, to))
        return true
      },
    },
  ],
}

const plain = markdown({ codeLanguages: languageFor })
const withProperties = markdown({ codeLanguages: languageFor, extensions: propertiesBlock })

/**
 * A cursor in what is folded goes to where the fold begins, however it is
 * folded. Left inside, what is typed next would be hidden, and the browser puts
 * each letter at the edge of the fold, the last one first.
 */
const cursorBeforeFold = EditorState.transactionFilter.of((tr) => {
  const folds = tr.effects.flatMap((effect) => (effect.is(foldEffect) ? [effect.value] : []))
  if (folds.length === 0) return tr
  const place = (at: number): number => Math.min(at, ...folds.filter(({ from, to }) => from < at && at < to).map(({ from }) => from))
  const { ranges, mainIndex } = tr.newSelection
  if (ranges.every(({ anchor, head }) => place(anchor) === anchor && place(head) === head)) return tr
  return [tr, { selection: EditorSelection.create(ranges.map(({ anchor, head }) => EditorSelection.range(place(anchor), place(head))), mainIndex) }]
})

export const noteLanguage: Extension = [
  cursorBeforeFold,
  language.compute(['doc'], (state) => (frontmatterEnd(state) > 0 ? withProperties : plain).language),
  plain.support,
]
