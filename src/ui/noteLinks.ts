/**
 * SpaceLink — the links in a note that has been rendered: which note each was
 * written in, and what it leads to. Following one from outside the reading view
 * is in `followLink.ts`, which is not needed at the start.
 */
import { resolveLinkTarget } from '../core/graph/index'
import { blockElementId, slugifyHeading } from '../core/markdown/parse'
import { indexNow, useAppStore } from '../state/store'
import type { NotePath } from '../types'
import { openAtLine } from './openAtLine'

/** Renderer-emitted elements that name the note their content came from. */
const OWNER_SELECTOR = '.task-checkbox[data-src],.embed[data-src]'

/**
 * The note a piece of rendered markup came from. Inside a `![[Note]]`
 * transclusion that is the *embedded* note, not `path`, the one on screen: its
 * tasks live in its own file and its wiki links resolved from its own folder, so
 * a click has to act on it rather than on the host.
 *
 * The renderer stamps `data-src` wherever it already knows the answer (task
 * checkboxes; see the contract in core/markdown/render.ts). For everything
 * else the embed chain is walked outermost-first and re-resolved exactly the
 * way `renderNoteEmbed` resolved it, each level relative to the one above.
 * A `data-src` is always the renderer's own: it takes out one that HTML in a
 * note was typed with, which would lead a click to another file.
 */
export function ownerIn(element: Element | null, path: NotePath): NotePath {
  if (!element) return path
  const stamped = element.closest<HTMLElement>(OWNER_SELECTOR)?.dataset.src
  if (stamped) return stamped

  const chain: HTMLElement[] = []
  for (
    let embed = element.closest<HTMLElement>('.embed');
    embed;
    embed = embed.parentElement?.closest<HTMLElement>('.embed') ?? null
  ) {
    chain.unshift(embed)
  }

  if (chain.length === 0) return path
  const index = indexNow()
  let owner = path
  for (const { dataset } of chain) {
    if (dataset.href) owner = resolveLinkTarget(dataset.href, owner, index) ?? owner
  }
  return owner
}

/** What an `.internal-link` leads to, as a link is written: `Plan#Risks`, `Plan#^id`. */
export function targetOf(link: HTMLElement): string {
  const { href = '', heading, block } = link.dataset
  return href + (block ? `#^${block}` : heading ? `#${heading}` : '')
}

/** The note `target` leads to, and the part of it: `#Risks`, or ''. Null when it leads to none. */
export function noteAt(target: string, from: NotePath): { path: NotePath; part: string } | null {
  const { notes } = useAppStore.getState()
  // A path as it is: a name may have a `#` in it.
  if (notes.has(target)) return { path: target, part: '' }
  const path = resolveLinkTarget(target, from, indexNow())
  if (path === null || !notes.has(path)) return null
  const hash = target.indexOf('#')
  return { path, part: hash === -1 ? '' : target.slice(hash) }
}

/** Bring the block `id` of the note in the pane that is used into view, once it is drawn. */
export function showBlock(id: string, own?: Element | null): void {
  const selector = `[id="${blockElementId(id).replace(/["\\]/g, '\\$&')}"]`
  const blockIn = (root: Element | null | undefined): Element | undefined =>
    [...(root?.querySelectorAll(selector) ?? [])].find((element) => !element.closest('.embed'))
  // Two frames on: until the first one the note that was left may still be
  // there, with a block of the same name, and in it the new one goes back to
  // where it was last read. A note shown inside this one has names of its own.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const block = blockIn(own) ?? blockIn(document.querySelector('.pane.is-active .markdown-preview'))
      block?.scrollIntoView?.({ block: 'start' })
    }),
  )
}

/** The line of a part of a note, counted from 1; null when it is not there. */
function lineOf(path: NotePath, part: string): number | null {
  const note = useAppStore.getState().notes.get(path)
  const name = part.slice(part.lastIndexOf('#') + 1)
  if (!note || name === '') return null
  if (!name.startsWith('^')) return note.parsed.headings.find(({ slug }) => slug === slugifyHeading(name))?.line ?? null
  const at = note.content.split('\n').findIndex((line) => line.trimEnd().endsWith(name))
  return at === -1 ? null : at + 1
}

/** Open what a link leads to, at its part, in the mode the note is read in. */
export function openTarget(target: string, from: NotePath, newTab: boolean): void {
  const store = useAppStore.getState()
  const note = noteAt(target, from)
  const line = note && lineOf(note.path, note.part)
  if (note && line !== null) {
    openAtLine(note.path, line, { newTab })
    if (note.part.includes('^')) showBlock(note.part.slice(note.part.indexOf('^') + 1))
    return
  }
  const hash = target.indexOf('#')
  const subpath = hash > 0 ? target.slice(hash + 1) : ''
  void store.openLink(hash > 0 ? target.slice(0, hash) : target, from, { newTab, ...(subpath ? { subpath } : {}) })
}
