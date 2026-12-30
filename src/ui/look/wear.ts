/**
 * SpaceLink — a look of somebody's own goes on the page, and comes off again.
 *
 * A sheet can hide or move anything on the page, by mistake or on purpose. So
 * what decides about it stands where no sheet of the page reaches: in a closed
 * shadow root, with colours of its own, in the layer the browser draws above
 * everything. And what is not answered with "Keep" goes back by itself.
 */
import { checkCss } from '../../core/ownCss'
import { useAppStore } from '../../state/store'
import themeCss from '../../styles/theme.css?inline'
import questionCss from '../../styles/look-question.css?inline'
import type { NotePath } from '../../types'
import { SAFE_EVENT } from '../ask'
import { storeLook } from './agreed'
import type { AgreedLook } from './agreed'

/** How long the question waits. */
export const SECONDS = 15

/* ------------------------------------------------------------------ *
 * On the page
 * ------------------------------------------------------------------ */

/**
 * Without the page itself nothing is shown, not even what the browser draws above
 * it. What stands in the element with `!important` wins against any sheet.
 */
const KEPT: readonly [string, string][] = [
  ['display', 'block'],
  ['content-visibility', 'visible'],
  ['zoom', '1'],
  ['interactivity', 'auto'],
  // A picture in the place of the page, and of all that is in it.
  ['content', 'normal'],
  // Moves everything a little to the side.
  ['scrollbar-gutter', 'auto'],
]

let sheet: CSSStyleSheet | null = null

function putOn(css: string | null): void {
  const others = [...(document.adoptedStyleSheets ?? [])].filter((one) => one !== sheet)
  for (const element of [document.documentElement, document.body]) {
    for (const [name, value] of KEPT) {
      if (css === null) element.style.removeProperty(name)
      else element.style.setProperty(name, value, 'important')
    }
  }
  sheet = null
  if (css !== null) {
    // Not on paper. After the sheets of the app, so that the same selector is enough.
    sheet = new CSSStyleSheet({ media: 'screen' })
    sheet.replaceSync(css)
  }
  document.adoptedStyleSheets = sheet ? [...others, sheet] : others
  // The graph paints with the colours of the theme, and reads them again when this changes.
  document.documentElement.classList.remove('has-own-look')
  if (sheet) document.documentElement.classList.add('has-own-look')
}

/**
 * Where a person signs in or types a key, or decides about something that
 * cannot simply be taken back: what an AI wants to change, a text from outside,
 * a website, an undo, another look, what is sent to an AI model. A look that
 * was agreed to could write `Accept` over `Reject` there, or hide what it is
 * about. It could do so from anywhere on the page, so all of it comes off while
 * one of these stands there. Not the settings: there one sees what one has
 * chosen.
 */
export const PLAIN = [
  '.vault-picker',
  '.changes-view',
  '.change-question',
  '.outside-intro',
  '.website',
  '.undo-choose',
  '.undo-running',
  '.undo-ended',
  '.dialog-message',
  '.dialog-actions .btn-danger',
  '.nav-confirm',
  '.look-file',
  '.model-setup',
]

/** What the open vault wears, and what is only being tried over it. */
let agreed: string | null = null
let tried: string | null = null
/** What is on the page now. */
let worn: string | null = null

/** Tried ones go on anywhere: their question lets nothing else be pressed. */
function putOnWhatFits(): void {
  const css = tried ?? (agreed !== null && document.querySelector(PLAIN.join()) ? null : agreed)
  if (css === worn) return
  worn = css
  putOn(css)
}

/** It hears of a change of the page before that is drawn, so nothing flickers. */
let watcher: MutationObserver | null = null

/** `css` as `checkCss` gave it back; null for the plain look. */
export function wear(css: string | null): void {
  agreed = css
  if (css === null) {
    watcher?.disconnect()
    watcher = null
  } else if (!watcher) {
    watcher = new MutationObserver(putOnWhatFits)
    watcher.observe(document.body, { childList: true, subtree: true })
  }
  putOnWhatFits()
}

/* ------------------------------------------------------------------ *
 * Out of its reach
 * ------------------------------------------------------------------ */

function make<Name extends keyof HTMLElementTagNameMap>(name: Name, className: string, text = ''): HTMLElementTagNameMap[Name] {
  const element = document.createElement(name)
  if (className) element.className = className
  element.textContent = text
  return element
}

function button(label: string, className: string, run: () => void): HTMLButtonElement {
  const made = make('button', className, label)
  made.type = 'button'
  // The second click of two was for what was there before.
  made.addEventListener('click', (event) => event.detail > 1 || run())
  return made
}

/** A place on the page that no sheet of the page can change. */
function outOfReach(content: HTMLElement): HTMLElement {
  const host = document.createElement('div')
  // `all` leaves out the two that turn a text round.
  host.style.cssText =
    'all: initial !important; display: block !important; direction: ltr !important; unicode-bidi: normal !important'
  // Its keys run nothing in the app, and Escape does not close what is behind.
  host.dataset.ownKeys = 'escape'
  const root = host.attachShadow({ mode: 'closed' })
  const own = new CSSStyleSheet()
  // The theme once more, as the page may have given its names other colours.
  own.replaceSync(`${themeCss.replaceAll(':root', '.look')}\n${questionCss}`)
  root.adoptedStyleSheets = [own]
  const theme = document.documentElement.getAttribute('data-theme')
  if (theme !== null) content.setAttribute('data-theme', theme)
  content.classList.add('look')
  root.append(content)
  document.body.append(host)
  return host
}

/** `Keep this look?` above everything. False also when nobody answers. */
function askToKeep(show: () => void): Promise<boolean> {
  return new Promise((resolve) => {
    const dialog = make('dialog', 'question')
    dialog.tabIndex = -1
    dialog.setAttribute('aria-labelledby', 'title')
    dialog.setAttribute('aria-describedby', 'text')
    const title = make('h2', '', 'Keep this look?')
    title.id = 'title'
    const text = make('p', '', `It goes back by itself after ${SECONDS} seconds.`)
    text.id = 'text'
    const goBack = button('', '', () => end(false))
    // The seconds are for the eye: read out, each would be news.
    goBack.setAttribute('aria-label', 'Go back')
    const buttons = make('div', 'buttons')
    buttons.append(button('Keep', 'main', () => end(true)), goBack)
    dialog.append(title, text, buttons)

    const { vaultEpoch } = useAppStore.getState()
    const until = performance.now() + SECONDS * 1000
    const count = (): void => {
      const left = Math.ceil((until - performance.now()) / 1000)
      if (left <= 0) end(false)
      else goBack.textContent = `Go back (${left})`
    }
    const back = (): void => end(false)
    // What is behind holds the focus with keys of its own, and closes with Escape. The
    // browser does both for this one. Every key: after the last button Tab leaves the page.
    const keys = (event: KeyboardEvent): void => event.stopPropagation()
    const leave = useAppStore.subscribe((state) => {
      if (state.vaultEpoch !== vaultEpoch) end(false)
    })
    // The settings are put aside, or they would stand before the look that is asked about.
    const aside = [...document.querySelectorAll<HTMLElement>('.modal-backdrop')]
    let over = false
    const end = (keep: boolean): void => {
      if (over) return
      over = true
      // Before the dialog closes, which gives the focus back to what had it.
      for (const modal of aside) modal.style.removeProperty('visibility')
      clearInterval(timer)
      leave()
      window.removeEventListener('keydown', keys, true)
      window.removeEventListener(SAFE_EVENT, back)
      dialog.close()
      host.remove()
      resolve(keep)
    }

    const host = outOfReach(dialog)
    const timer = setInterval(count, 200)
    window.addEventListener('keydown', keys, true)
    window.addEventListener(SAFE_EVENT, back)
    // Escape.
    dialog.addEventListener('close', back)
    count()
    dialog.showModal()
    // Not on a button: the key that led here may still be down.
    dialog.focus()
    for (const modal of aside) modal.style.setProperty('visibility', 'hidden', 'important')
    show()
  })
}

/** One line with buttons at the edge of the screen. Returns the way to take it away. */
export function showBar(words: string, buttons: readonly (readonly [label: string, run: () => void])[]): () => void {
  const bar = make('div', 'bar')
  bar.setAttribute('role', 'region')
  bar.setAttribute('aria-label', 'Your own look')
  const said = make('p', '')
  said.setAttribute('role', 'status')
  const row = make('div', 'buttons')
  row.append(...buttons.map(([label, run]) => button(label, '', run)))
  bar.append(said, row)
  bar.popover = 'manual'
  const host = outOfReach(bar)
  // An older browser shows it where it stands.
  bar.showPopover?.()
  // Said when it comes into a place that is there already.
  const timer = setTimeout(() => (said.textContent = words), 60)
  return () => {
    clearTimeout(timer)
    host.remove()
  }
}

/* ------------------------------------------------------------------ *
 * Using one
 * ------------------------------------------------------------------ */

/** Whether a look can be put on here at all; `checkCss` says it in words where the browser is too old. */
const canAsk = (): boolean => typeof HTMLDialogElement === 'function' && typeof HTMLDialogElement.prototype.showModal === 'function'

let asking = false

/** Whether it was kept, or the sentence that says why it cannot be used. */
export type Tried = { kept: boolean } | { why: string }

/** Put `text` on and ask whether to keep it. It is kept only for a press on `Keep`. */
export async function tryLook(path: NotePath, text: string): Promise<Tried> {
  if (asking) return { kept: false }
  const check = checkCss(text)
  if (!check.ok) return { why: check.why }
  if (!canAsk()) return { why: 'This browser is too old for your own look.' }
  const { pushToast } = useAppStore.getState()
  asking = true
  let keep = false
  let kept = false
  try {
    keep = await askToKeep(() => {
      tried = check.css
      putOnWhatFits()
    })
  } finally {
    asking = false
    tried = null
    const look: AgreedLook = { path, css: text }
    // Stored first: what is put on by that is the same look, so nothing flickers.
    kept = keep && storeLook(JSON.stringify(look))
    if (kept) wear(check.css)
    else putOnWhatFits()
    if (kept) pushToast('Your own look is on.', 'success')
    else if (keep) pushToast('This browser has no room to keep your look, so the one before is back.', 'error')
    else pushToast('The look from before is back.', 'info')
  }
  return { kept }
}
