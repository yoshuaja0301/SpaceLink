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
export const SAVE_EVENT = 'spacelink:save-to-notes'
export const WEBSITE_EVENT = 'spacelink:website'
export const LOOK_EVENT = 'spacelink:look'
export const COMMENT_EVENT = 'spacelink:comment'
export const MOVE_EVENT = 'spacelink:move-to'
export const CONVERT_EVENT = 'spacelink:convert'
/** A dialog comes, but what has to ask for it is not here yet. */
export const COMING_EVENT = 'spacelink:dialog-coming'
/** Somebody followed `#/safe` in a window that is open: the look of their own goes off in it. */
export const SAFE_EVENT = 'spacelink:safe'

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

export interface SaveRequest {
  /** The address that asks for it, as `onAddress` tells it; `#/clip?` for an empty dialog. */
  raw: string
}

export interface WebsiteRequest {
  /** Its notes become the pages; '' for the whole vault. */
  folder: NotePath
}

export interface LookRequest {
  /** The CSS file to look at. */
  path: NotePath
}

/** On the block the cursor is in, or on a card of a canvas. */
export type CommentRequest = {
  path: NotePath
} & ({ paneId: string } | { card: string })

export interface MoveRequest {
  path: NotePath
  isFolder: boolean
}

export interface ConvertRequest {
  /** Only the notes in it; '' for the whole vault. */
  folder: NotePath
}

const say = (event: string, detail?: unknown): void => void window.dispatchEvent(new CustomEvent(event, { detail }))

export const askForTemplate = (request: TemplateRequest): void => say(TEMPLATE_EVENT, request)
export const askToCompose = (request: ComposeRequest): void => say(COMPOSE_EVENT, request)
export const startSlides = (request: SlidesRequest): void => say(SLIDES_EVENT, request)
export const askToSave = (request: SaveRequest): void => say(SAVE_EVENT, request)
export const askForWebsite = (request: WebsiteRequest): void => say(WEBSITE_EVENT, request)
export const lookAtCss = (request: LookRequest): void => say(LOOK_EVENT, request)
export const takeLookOff = (): void => say(SAFE_EVENT)
export const openWorkspaces = (): void => say(WORKSPACES_EVENT)
export const askToComment = (request: CommentRequest): void => say(COMMENT_EVENT, request)
export const askWhereTo = (request: MoveRequest): void => say(MOVE_EVENT, request)
/** Until `here`, keep what is typed for the dialog that is asked for then. It would go into the note. */
export const dialogComing = (here: Promise<unknown>): void => say(COMING_EVENT, here)
export const askToConvert = (request: ConvertRequest): void => say(CONVERT_EVENT, request)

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
