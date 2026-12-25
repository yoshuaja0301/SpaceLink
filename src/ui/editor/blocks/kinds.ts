/**
 * SpaceLink — the blocks the editor draws as the reading view does: callouts,
 * formulas, diagrams and embedded notes. How each looks comes from
 * `renderMarkdown` alone, so nothing here can run or show what Preview would not.
 */
import type { Block } from '../../../core/markdown/render'
import type { BlockKind, BlockPlace, DrawnBlock } from './types'

/** In a list its lines are further in, which on their own would make code of them. */
export function atMargin(source: string): { text: string; indent: number } {
  const lines = source.split('\n')
  const indents = lines.filter((line) => line.trim() !== '').map((line) => line.length - line.trimStart().length)
  const indent = indents.length > 0 ? Math.min(...indents) : 0
  return { text: indent === 0 ? source : lines.map((line) => line.slice(indent)).join('\n'), indent }
}

/** Begins the line itself, and not behind the bullet of a list: that would be gone with the lines. */
const startsWith = (source: string, sign: string): boolean => source.trimStart().startsWith(sign)

interface HtmlKind extends Pick<BlockKind, 'name' | 'matches' | 'whenTouched'> {
  label: (dom: HTMLElement, place: BlockPlace) => string
  /** Whether it is all there. While it is not, what was drawn before stays. */
  isReady?: (dom: HTMLElement) => boolean
}

export function htmlKind({ label, isReady = () => true, ...kind }: HtmlKind): BlockKind {
  return {
    ...kind,
    draw(place) {
      const dom = document.createElement('div')
      dom.className = 'cm-drawn-body markdown-preview'
      dom.dir = 'auto'
      let shown: string | null = null
      const block: DrawnBlock = {
        dom,
        label: '',
        update(now) {
          const { text, indent } = atMargin(now.source)
          const html = now.render(text)
          if (html !== shown) {
            const next = document.createElement('div')
            next.innerHTML = html
            if (shown !== null && !isReady(next)) return true
            const folds = [...dom.querySelectorAll('details')].map((one) => one.open)
            dom.replaceChildren(...next.childNodes)
            if (shown !== null) dom.querySelectorAll('details').forEach((one, i) => (one.open = folds[i] ?? one.open))
            shown = html
          }
          // As they come nobody can tick them. `noteDrawing.ts` does what a click asks for.
          for (const box of dom.querySelectorAll<HTMLInputElement>('.task-item input[data-line]')) box.disabled = !now.mayWrite
          dom.style.paddingInlineStart = indent === 0 ? '' : `${indent}ch`
          block.label = label(dom, now)
          return true
        },
      }
      block.update!(place)
      return block
    },
  }
}

const words = (text: string | null | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)

const callout = htmlKind({
  name: 'callout',
  matches: ({ type }, source) => type === 'callout' && startsWith(source, '>'),
  label: (dom) => `Callout: ${words(dom.querySelector('.callout-title')?.textContent)}`,
})

const formula = htmlKind({
  name: 'math',
  matches: ({ type }, source) => type === 'math' && startsWith(source, '$$'),
  label: (_dom, { source }) => `Formula: ${words(source.replace(/\$\$/g, ''))}`,
})

/** The picture, or the words that say why there is none. Until then a diagram is its text. */
const isDrawn = (dom: HTMLElement): boolean => dom.querySelector('.diagram') !== null

const diagram = htmlKind({
  name: 'diagram',
  matches: ({ type, info }, source) => type === 'code' && info === 'mermaid' && /^\s*(?:`{3}|~{3})/.test(source),
  label: (dom) => words(`Diagram: ${dom.querySelector('.diagram-picture')?.getAttribute('alt') ?? ''}`).replace(/:$/, ''),
  isReady: isDrawn,
  whenTouched: 'both',
})

/** `isNote`: whether an embed of this target leads to a note. Files stay as they are written, and pictures show in the text. */
export function drawnKinds(isNote: (target: string) => boolean): BlockKind[] {
  const embed = htmlKind({
    name: 'embed',
    matches: ({ type, info }: Block, source) => type === 'embed' && startsWith(source, '![[') && isNote(info ?? ''),
    label: (dom) => `Note: ${words(dom.querySelector('.embed-title')?.textContent)}`,
  })
  return [callout, formula, diagram, embed]
}
