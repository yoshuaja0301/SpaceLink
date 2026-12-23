/**
 * SpaceLink — pictures in a base, and the HTML of `html()`: the one door they
 * come in by.
 *
 * A formula can put the properties of a note into the address of a picture, and
 * a base may come from an AI app or from somebody else. The browser asks for a
 * picture as soon as it is on the page, so the website would have those values
 * without a click. That is why nothing that comes out of a formula asks another
 * host by itself, not even at an address written out in the base: which of two
 * was asked for tells as much. In its place stands a button that names the host.
 *
 * Every other file of a base must take its pictures from here. A test looks for
 * an `<img>` or `innerHTML` in them.
 */
import type { JSX, MouseEvent as ReactMouseEvent, ReactNode, SyntheticEvent } from 'react'
import { createContext, useContext, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'

import type { PropertyId } from '../../core/bases/types'
import { renderInline } from '../../core/markdown/render'
import { useAppStore } from '../../state/store'

/* ------------------------------------------------------------------ *
 * What asks the web
 * ------------------------------------------------------------------ */

/** For an address that is there and cannot be read as one. */
const SOMEWHERE = 'the web'

/**
 * The host that would be asked for `address`, or null when nothing leaves the
 * app for it. Read by the browser's own rules, as `//host`, `\\host` and an
 * address with a line break in it are all of the web.
 */
export function webHost(address: string): string | null {
  let url: URL
  const page = new URL(document.baseURI)
  try {
    url = new URL(address, page)
  } catch {
    return SOMEWHERE
  }
  if (url.protocol === 'data:' || url.protocol === 'blob:') return null
  if (url.protocol === page.protocol && url.host === page.host) return null
  return url.host || SOMEWHERE
}

/**
 * The functions of CSS that fetch nothing. Named one by one, so that one that is
 * new to the browsers (`image-set()` and `src()` were) is not let through.
 */
const CALM = new Set(
  (
    'rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix light-dark var env calc min max clamp round abs sign minmax repeat fit-content ' +
    'linear-gradient radial-gradient conic-gradient repeating-linear-gradient repeating-radial-gradient repeating-conic-gradient ' +
    'translate translatex translatey translatez translate3d scale scalex scaley scalez scale3d rotate rotatex rotatey rotatez rotate3d ' +
    'skew skewx skewy matrix matrix3d perspective blur brightness contrast drop-shadow grayscale hue-rotate invert opacity saturate sepia ' +
    'circle ellipse inset polygon path rect cubic-bezier steps linear counter counters'
  ).split(' '),
)

function hostInCss(css: string): string | null {
  const rest = css.replace(/url\(\s*(["']?)([^"'()\\]*)\1\s*\)/gi, (all, _, address: string) => (webHost(address) === null ? ' ' : all))
  // With a backslash any name can be spelled, `u\72l(` for one.
  if (!rest.includes('\\') && [...rest.matchAll(/([-\w]+)\(/g)].every(([, name]) => CALM.has(name!.toLowerCase()))) return null
  const [address] = /(?:https?:)?[\\/]{2}[^\s"'()]+/i.exec(rest) ?? []
  return (address === undefined ? null : webHost(address)) ?? SOMEWHERE
}

/** Words for a reader or a program, and never fetched. Whatever is not named here is looked through. */
const WORDS = /^(?:title|alt|class|id|name|label|placeholder|value|summary|abbr|cite|xmlns(?::\w+)?|aria-.+|data-.+)$/

function hostIn(element: Element, { name, value }: Attr): string | null {
  if (WORDS.test(name)) return null
  // A link is followed by a click and not before.
  if (/^(?:xlink:)?href$/.test(name) && /^(?:a|area)$/.test(element.localName)) return null
  const inCss = hostInCss(value)
  if (name === 'style' || inCss !== null) return inCss
  // `srcset` holds several, with or without a space between them.
  return [value, ...value.split(/[\s,]+/)].map(webHost).find((host) => host !== null) ?? null
}

/** Nothing is left of these without what they fetch, or nothing can stand in them. */
const WHOLE = 'picture, video, audio, svg, math, img, input, hr, br, wbr, col'

const wordsFor = (host: string, kind = ''): string => `${kind === 'video' ? 'Video' : kind === 'audio' ? 'Sound' : 'Picture'} from ${host}. Show`
const WHY = 'A formula made this address, and it can hold values from your notes. No website has been asked for anything yet. A click shows all such pictures in this base, also those from other websites.'

/** `html`, which is safe already, as elements that ask nobody, with a button for each that would. They are not on the page yet. */
export function quiet(html: string): DocumentFragment {
  // What is in a template belongs to no page, so nothing is fetched for it while it is looked through.
  const template = document.createElement('template')
  template.innerHTML = html
  const places = new Map<Element, string>()
  for (const element of template.content.querySelectorAll('*')) {
    for (const attribute of [...element.attributes]) {
      const host = hostIn(element, attribute)
      if (host === null) continue
      element.removeAttributeNode(attribute)
      let place = element
      for (let up = element.parentElement; up; up = up.parentElement) if (up.matches(WHOLE)) place = up
      if (!places.has(place)) places.set(place, host)
    }
  }
  for (const [place, host] of places) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'base-web'
    button.title = WHY
    button.textContent = wordsFor(host, place.localName)
    if (place.matches(WHOLE)) place.replaceWith(button)
    else place.prepend(button)
  }
  return template.content
}

/* ------------------------------------------------------------------ *
 * The yes of the reader
 * ------------------------------------------------------------------ */

/** The bases whose web pictures are shown, each with its formulas as they were then. In memory only: gone when the app is closed. */
const allowed = new Set<string>()
const listeners = new Set<() => void>()
const listen = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** Without a base around it, nothing is shown and nothing can be. */
const Web = createContext({ shown: false, show: (): void => {} })

/** Around all that is drawn of a base. `of` says which one it is, `formulas` are those its values were worked out with. */
export function WebPictures({ of, formulas, children }: { of: string; formulas: Readonly<Record<string, string>>; children: ReactNode }): JSX.Element {
  const vault = useAppStore((state) => state.listsOf[0])
  const key = useMemo(() => JSON.stringify([vault, of, formulas]), [vault, of, formulas])
  const shown = useSyncExternalStore(listen, () => allowed.has(key))
  const web = useMemo(
    () => ({
      shown,
      show: () => {
        allowed.add(key)
        for (const listener of [...listeners]) listener()
      },
    }),
    [key, shown],
  )
  return <Web.Provider value={web}>{children}</Web.Provider>
}

/** The button goes with the click, so the keys go to what is around it. */
function press(event: SyntheticEvent, button: Element, show: () => void): void {
  // It may stand in a link, or in a cell that is changed by a click.
  event.preventDefault()
  event.stopPropagation()
  if (button === document.activeElement) {
    const next = button.closest('[data-card]')?.querySelector<HTMLElement>('.base-card-title') ?? button.closest<HTMLElement>('[role="grid"]')
    next?.focus({ preventScroll: true })
  }
  show()
}

/** Presses the button in a cell, for Enter on it. False when there is none. */
export function showWebIn(cell: Element | null): boolean {
  const button = cell?.querySelector<HTMLElement>('.base-web')
  button?.click()
  return button != null
}

/** A table is one stop of the Tab key. */
const stop = (button: HTMLElement | null): void => {
  if (button?.closest('[role="grid"]')) button.tabIndex = -1
}

/* ------------------------------------------------------------------ *
 * Drawing
 * ------------------------------------------------------------------ */

export interface BasePictureProps {
  url: string
  /**
   * Where the address was read. A property of a note is shown as a picture in
   * the note itself is. Left out, it counts as made by a formula.
   */
  property?: PropertyId | undefined
  className?: string
  tabIndex?: number
  onError?(): void
}

export function BasePicture({ url, property, className, tabIndex, onError }: BasePictureProps): JSX.Element {
  const { shown, show } = useContext(Web)
  const host = shown || property?.startsWith('note.') ? null : webHost(url)
  if (host === null) return <img className={className} src={url} alt="" draggable={false} loading="lazy" onError={onError} />
  return (
    <button ref={stop} type="button" className="base-web" data-no-drag="" title={WHY} tabIndex={tabIndex} onClick={(event) => press(event, event.currentTarget, show)}>
      {wordsFor(host)}
    </button>
  )
}

/** What `html()` gives, made safe by the same rules as a note. */
export function BaseHtml({ html }: { html: string }): JSX.Element {
  const { shown, show } = useContext(Web)
  const box = useRef<HTMLSpanElement | null>(null)
  const safe = useMemo(() => renderInline(html), [html])
  useLayoutEffect(() => {
    if (shown) box.current!.innerHTML = safe
    else {
      // As elements and not as text again: what was looked through is what is drawn.
      box.current!.replaceChildren(document.importNode(quiet(safe), true))
      box.current!.querySelectorAll('button').forEach(stop)
    }
  }, [safe, shown])
  const onClick = (event: ReactMouseEvent): void => {
    // No other button can be in it: those of the HTML are taken out.
    const button = (event.target as Element).closest('button')
    if (button && box.current!.contains(button)) press(event, button, show)
  }
  return <span ref={box} className="base-html" onClick={onClick} />
}
