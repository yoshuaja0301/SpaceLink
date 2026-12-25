/**
 * SpaceLink — a block of code in the editor: its lines stand in a box, with the
 * language and a button that copies them. The text stays text, no widget, so
 * writing, searching and spell checking work in it as anywhere else.
 */
import type { EditorState, Extension, Range } from '@codemirror/state'
import type { DecorationSet, ViewUpdate } from '@codemirror/view'
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view'

import type { CodeRegion } from './drawnBlocks'
import { blockSetup, blocks, isTouched } from './drawnBlocks'

const FENCE = /(`{3,}|~{3,}).*$/

/** What the fence holds, without the fence and without the indentation or the `>` of what it stands in. */
export function codeIn(state: EditorState, { from, to }: CodeRegion): string {
  const lines = state.sliceDoc(from, to).split('\n')
  const start = FENCE.exec(lines[0] ?? '')
  if (!start) return lines.join('\n')
  const inside = lines.slice(1)
  const mark = start[1]!
  const last = inside.at(-1)?.replace(/^[\s>]*/, '').trimEnd()
  if (last && last.length >= mark.length && [...last].every((sign) => sign === mark[0])) inside.pop()
  const before = (lines[0] ?? '').slice(0, start.index)
  return inside.map((line) => (line.startsWith(before) ? line.slice(before.length) : dropBefore(line, before.length))).join('\n')
}

/** A line further out than its fence, or behind a bullet that only the first line has. */
const dropBefore = (line: string, length: number): string => line.slice(Math.min(length, /^[\s>]*/.exec(line)![0].length))

class CodeSign extends WidgetType {
  constructor(
    readonly language: string,
    readonly at: number,
  ) {
    super()
  }

  override eq(other: CodeSign): boolean {
    return other.language === this.language && other.at === this.at
  }

  override toDOM(view: EditorView): HTMLElement {
    const sign = document.createElement('span')
    sign.className = 'cm-codeSign'
    sign.contentEditable = 'false'
    if (this.language) {
      const name = document.createElement('span')
      name.className = 'cm-codeSign-language'
      name.textContent = this.language
      sign.append(name)
    }
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = 'Copy'
    button.setAttribute('aria-label', this.language ? `Copy this ${this.language} code` : 'Copy this code')
    button.addEventListener('mousedown', (event) => event.preventDefault())
    button.addEventListener('click', () => void copyFrom(view, sign, button))
    sign.append(button)
    return sign
  }

  override ignoreEvent(): boolean {
    return true
  }
}

async function copyFrom(view: EditorView, sign: HTMLElement, button: HTMLElement): Promise<void> {
  const at = view.posAtDOM(sign)
  const region = view.state.field(blocks).code.find(({ from, to }) => from <= at && at <= to)
  if (!region) return
  const isCopied = await navigator.clipboard.writeText(codeIn(view.state, region)).then(
    () => true,
    () => false,
  )
  button.textContent = isCopied ? 'Copied' : 'Not copied'
  setTimeout(() => (button.textContent = 'Copy'), 1500)
}

const LINE = Decoration.line({ class: 'cm-codeBlock' })
const FIRST = Decoration.line({ class: 'cm-codeBlock-first' })
const LAST = Decoration.line({ class: 'cm-codeBlock-last' })
const HIDDEN = Decoration.mark({ class: 'cm-hidden-syntax' })

function marks(view: EditorView): DecorationSet {
  const { state } = view
  const { code, drawn, open } = state.field(blocks)
  const hides = state.facet(blockSetup)?.draws() === true && !state.readOnly
  const isDrawn = (at: number): boolean => drawn.some((one) => !open.has(one.id) && one.from <= at && at <= one.to)
  const out: Range<Decoration>[] = []
  for (const region of code) {
    if (!view.visibleRanges.some(({ from, to }) => region.from <= to && region.to >= from) || isDrawn(region.from)) continue
    const first = state.doc.lineAt(region.from)
    const last = state.doc.lineAt(region.to)
    out.push(FIRST.range(first.from), LAST.range(last.from))
    for (let n = first.number; n <= last.number; n += 1) {
      const { from, to } = state.doc.line(n)
      if (view.visibleRanges.some((seen) => from <= seen.to && to >= seen.from)) out.push(LINE.range(from))
    }
    if (region.language === undefined) continue
    out.push(Decoration.widget({ widget: new CodeSign(region.language, region.from), side: 1 }).range(first.to))
    if (!hides || isTouched(region, state)) continue
    // The marks of the fence are seen when the cursor is in it. Their lines stay, so nothing moves.
    for (const line of first.number === last.number ? [first] : [first, last]) {
      const fence = FENCE.exec(line.text)
      if (fence) out.push(HIDDEN.range(line.from + fence.index, line.to))
    }
  }
  return Decoration.set(out, true)
}

export const codeBlocks: Extension = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = marks(view)
    }
    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged || update.selectionSet || update.startState.field(blocks) !== update.state.field(blocks)) {
        this.decorations = marks(update.view)
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
)
