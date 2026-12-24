/**
 * SpaceLink — addresses that lead into the app from outside.
 *
 * `https://notes.example/#/open?path=Work%2FPlan.md` and, for the desktop app,
 * `spacelink://open?path=…`. Anybody can put one in a web page or a mail, so
 * this reads what is on the list and nothing else: a key or a server in it is
 * not even looked at. What an address asks for is not done here either.
 */
import { withoutHidden } from './clip/safeText'

export type AppAddress =
  | { action: 'open'; path: string; heading?: string; block?: string; vault?: string }
  | { action: 'new'; folder?: string; name?: string; text: string; cut: boolean; vault?: string }
  | { action: 'add'; to: { path: string } | 'daily'; text: string; cut: boolean; vault?: string }
  | { action: 'daily'; vault?: string }
  | { action: 'search'; q: string; vault?: string }
  | { action: 'clip'; title: string; url: string; html?: string; text?: string; cut: boolean }
  | { action: 'shared'; not?: 'empty' | 'full' | 'failed' }
  | { action: 'safe' }

/** What is said about an address that is not followed, or not wholly. */
export const SAID = {
  unreadable: 'This link cannot be read.',
  unknown: 'This link asks for something SpaceLink does not know.',
  cut: 'The link held more text than fits. This is the first part of it.',
} as const

/** In characters, once they are decoded. */
const MAX = { path: 1_000, heading: 500, block: 500, folder: 1_000, name: 200, text: 100_000, q: 500, title: 300, url: 2_000, clip: 200_000, vault: 200 }

/** A part that is longer than it may be, or that no honest link holds. */
class Unreadable extends Error {}

const SCHEME = /^spacelink:\/\//i

/** `raw` starts with `#/` or `spacelink://`. Null: it cannot be read. `unknown`: another version may know it. */
export function readAddress(raw: string): AppAddress | 'unknown' | null {
  const isScheme = SCHEME.test(raw)
  if (!isScheme && !raw.startsWith('#/')) return null
  const rest = raw.slice(isScheme ? 'spacelink://'.length : 2)
  // The desktop app refuses these before we see them.
  if (isScheme && /[#\0-\x1f\x7f]/.test(rest)) return null
  const asks = rest.indexOf('?')
  const action = asks === -1 ? rest : rest.slice(0, asks)
  if (!/^[a-z-]{1,40}$/i.test(action)) return null
  if (isScheme && action === 'shared') return 'unknown'
  try {
    // It never throws, whatever stands behind a `%`.
    return addressOf(action, new URLSearchParams(asks === -1 ? '' : rest.slice(asks + 1)))
  } catch (error) {
    if (error instanceof Unreadable) return null
    throw error
  }
}

function addressOf(action: string, parts: URLSearchParams): AppAddress | 'unknown' {
  /** A part in one line; empty when it is not there. */
  const line = (name: keyof typeof MAX): string => {
    const value = clean(parts.get(name) ?? '').replace(/[\n\t]+/g, ' ').trim()
    if (value.length > MAX[name]) throw new Unreadable()
    return value
  }
  const some = <K extends 'heading' | 'block' | 'folder' | 'name' | 'vault'>(name: K): { [key in K]?: string } => {
    const value = name === 'folder' || name === 'name' ? place(line(name)) : line(name)
    return (value === '' ? {} : { [name]: value }) as { [key in K]?: string }
  }
  const text = (most: number): { text: string; cut: boolean } => {
    const value = clean(parts.get('text') ?? '')
    return { text: firstOf(value, most), cut: value.length > most }
  }
  /** One that has to be there. */
  const path = (): string => {
    const value = place(line('path'))
    if (value === '') throw new Unreadable()
    return value
  }

  switch (action) {
    case 'open':
      return { action, path: path(), ...some('heading'), ...some('block'), ...some('vault') }
    case 'new':
      return { action, ...some('folder'), ...some('name'), ...text(MAX.text), ...some('vault') }
    case 'add': {
      const isDaily = parts.get('daily') === '1' && !parts.get('path')
      return { action, to: isDaily ? 'daily' : { path: path() }, ...text(MAX.text), ...some('vault') }
    }
    case 'daily':
      return { action, ...some('vault') }
    case 'search':
      return { action, q: line('q'), ...some('vault') }
    case 'clip': {
      const html = clean(parts.get('html') ?? '')
      if (html.length > MAX.clip) throw new Unreadable()
      const { text: selected, cut } = text(MAX.clip)
      const url = clean(parts.get('url') ?? '').trim()
      return {
        action,
        title: firstOf(clean(parts.get('title') ?? '').replace(/\s+/g, ' ').trim(), MAX.title).trimEnd(),
        // It is written into the note, so it has to be the address of a page.
        url: url.length <= MAX.url && /^https?:\/\/[^\s/]/i.test(url) && !/\s/.test(url) ? url : '',
        ...(html !== '' ? { html } : selected !== '' ? { text: selected } : {}),
        cut: parts.get('cut') === '1' || (html === '' && cut),
      }
    }
    case 'shared': {
      // The worker says so when it did not keep the text.
      const not = (['empty', 'full', 'failed'] as const).find((one) => one === parts.get('not'))
      return { action, ...(not && { not }) }
    }
    case 'safe':
      return { action }
    default:
      return 'unknown'
  }
}

/** Without control characters but the ends of lines and tabs, and without text that nobody would see. */
const clean = (value: string): string => withoutHidden(value.replace(/\r\n?/g, '\n').replace(/[\0-\x08\x0b-\x1f\x7f-\x9f]/g, ''))

/** The first `most` characters, and never half of one. */
const firstOf = (value: string, most: number): string =>
  value.length <= most ? value : value.slice(0, most).replace(/[\uD800-\uDBFF]$/, '')

/** A path or a part of one that stays in the vault, and out of what is hidden in it. */
function place(value: string): string {
  const isOut = value.includes('..') || value.includes('\\') || value.startsWith('/')
  if (isOut || value.split('/').some((part) => part.trimStart().startsWith('.'))) throw new Unreadable()
  return value
}

/** Also what `encodeURIComponent` leaves, since a link in a sentence would end there. */
const encoded = (value: string): string =>
  encodeURIComponent(value.replace(/\p{Surrogate}/gu, '\uFFFD')).replace(/[!'()*]/g, (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`)

/**
 * The way back, for "Copy link to this note". `base` is the address of the app
 * without its fragment, or `spacelink://`. A path that `readAddress` refuses,
 * as one with `..` in a name, gives a link that cannot be read.
 */
export function writeAddress(address: AppAddress, base: string): string {
  const { action, ...rest } = address
  const parts: Record<string, unknown> = { ...rest, cut: undefined }
  if (address.action === 'add') {
    delete parts.to
    if (address.to === 'daily') parts.daily = '1'
    else parts.path = address.to.path
  }
  if (address.action === 'clip' && address.cut) parts.cut = '1'
  const query = Object.entries(parts)
    .filter((part): part is [string, string] => typeof part[1] === 'string' && part[1] !== '')
    .map(([name, value]) => `${name}=${encoded(value)}`)
  return `${base}${SCHEME.test(base) ? '' : '#/'}${action}${query.length > 0 ? `?${query.join('&')}` : ''}`
}
