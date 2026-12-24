/**
 * SpaceLink — asking for a dialog, or for the card of a link, from anywhere.
 *
 * Each is an event on `window` (docs/CONTRACTS.md). Whoever asks does not load
 * what answers: `Overlays` fetches a dialog when it is first asked for.
 */
import type { NotePath } from '../types'

export const TEMPLATE_EVENT = 'spacelink:insert-template'
export const COMPOSE_EVENT = 'spacelink:compose'
export const SLIDES_EVENT = 'spacelink:slides'
export const WORKSPACES_EVENT = 'spacelink:workspaces'
export const PREVIEW_EVENT = 'spacelink:preview-link'

export interface TemplateRequest {
  /** The pane with the editor it goes into (`editorOf`). */
  paneId: string
}

export interface ComposeRequest {
  /** Join the whole note to another, or take out what is selected in its editor. */
  mode: 'merge' | 'extract'
  path: NotePath
}

export interface SlidesRequest {
  path: NotePath
}

export interface PreviewRequest {
  /** As a link is written, with its `#Heading` or `#^id`; or a path. */
  target: string
  /** The note the link is in; '' for one that is in none. */
  from: NotePath
  /** What the card is placed beside. */
  anchor: Element
}

const say = (event: string, detail?: unknown): void => void window.dispatchEvent(new CustomEvent(event, { detail }))

export const askForTemplate = (request: TemplateRequest): void => say(TEMPLATE_EVENT, request)
export const askToCompose = (request: ComposeRequest): void => say(COMPOSE_EVENT, request)
export const startSlides = (request: SlidesRequest): void => say(SLIDES_EVENT, request)
export const openWorkspaces = (): void => say(WORKSPACES_EVENT)

/** What `target`, or what it is in, leads to: an element with `data-preview`. Null when it leads nowhere. */
export function previewOf(target: EventTarget | null): PreviewRequest | null {
  const anchor = target instanceof Element ? target.closest<HTMLElement>('[data-preview]') : null
  if (!anchor) return null
  return { target: anchor.dataset.preview ?? '', from: anchor.dataset.previewFrom ?? '', anchor }
}

/** Show the card of the link at `target` now, as a key asks for it. */
export function askForPreview(target: EventTarget | null): void {
  const request = previewOf(target)
  if (request) say(PREVIEW_EVENT, request)
}
