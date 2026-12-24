/**
 * SpaceLink — where the cards of a canvas lead: the files they show, and the
 * `[[links]]` in their texts. Told as written; what a link leads to is looked
 * up when somebody asks, as notes come and go without the canvas being changed.
 */
import type { NotePath, WikiLink } from '../../types'
import { extractWikiLinks, parseFrontmatter } from '../markdown/parse'
import { kindOf, textIn } from './types'
import type { CanvasModel } from './types'

export interface CanvasLink {
  canvas: NotePath
  /** The id of the card. */
  node: string
  /** `file`: `target` is the exact path of a file. `link`: it is written as in a note, and is resolved as there. */
  kind: 'file' | 'link'
  target: string
  embed: boolean
  /** The line of the text it stands in, or the path and part a card shows. */
  context: string
}

/** More links than this one canvas does not count; a file made of nothing else would fill the memory. */
export const MOST_LINKS = 20_000

/** As long as the lines that notes show beside their links. */
const MOST_CONTEXT = 220

/**
 * The `[[links]]` in the text of a card, by their places in that very text.
 * Those in code, comments and properties are none, as in a note.
 */
export function linksInText(text: string): WikiLink[] {
  if (!text.includes('[[')) return []
  // Other line ends of the same length, so that every place stays right.
  const lines = text.includes('\r') ? text.replaceAll('\r\n', ' \n').replaceAll('\r', '\n') : text
  const { body, bodyOffset } = parseFrontmatter(lines)
  return extractWikiLinks(body, bodyOffset)
}

/** Every link of a canvas in the order of its cards. One to a heading of the text it stands in leads nowhere else. */
export function linksOfCanvas(path: NotePath, model: CanvasModel): CanvasLink[] {
  const links: CanvasLink[] = []
  for (const node of model.nodes) {
    if (links.length >= MOST_LINKS) break
    const kind = kindOf(node)
    const [file, text] = [textIn(node, 'file'), textIn(node, 'text')]
    if (kind === 'file' && file !== '') {
      const context = `${file}${textIn(node, 'subpath')}`.slice(0, MOST_CONTEXT)
      links.push({ canvas: path, node: node.id, kind: 'file', target: file, embed: true, context })
    }
    if (kind !== 'text') continue
    // One line can hold thousands of links, and is cut out once for all of them.
    let [end, context] = [-1, '']
    for (const { target, embed, start } of linksInText(text)) {
      if (target === '') continue
      if (links.length >= MOST_LINKS) break
      if (start > end) {
        const from = Math.max(text.lastIndexOf('\n', start), text.lastIndexOf('\r', start)) + 1
        end = start + text.slice(start).search(/[\r\n]|$/)
        context = text.slice(from, end).trim().slice(0, MOST_CONTEXT)
      }
      links.push({ canvas: path, node: node.id, kind: 'link', target, embed, context })
    }
  }
  return links
}
