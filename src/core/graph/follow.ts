/**
 * SpaceLink — the links in a text follow what they lead to, when that or the
 * text itself gets another name or another folder.
 *
 * One rule for notes, their properties and the cards of a canvas, and for every
 * way a link is written. What leads there still stays as it is, to the letter.
 * Else only the path in the link is written anew, in the way it was: a bare name
 * as a bare name while that finds it, `../B/Plan.md` from where the text is now,
 * `My%20plan.md` with its signs. Its heading, its words and its size stay.
 */
import type { NotePath } from '../../types'
import { isPlain } from '../markdown/frontmatter'
import { isInternalUrl } from '../markdown/parse'
import type { LinkPlace } from '../markdown/linkPlaces'
import { linkPlaces } from '../markdown/linkPlaces'
import { folderOf, isRelative, joinFrom, nameOf, pathIn, pathTo, plainAddress, staysRight } from './paths'
import { spellLink } from './index'

/** What a link finds from the file at `from`; `isPicture`: as the preview looks for a picture. */
export type Lead = (target: string, from: NotePath, isPicture: boolean) => NotePath | null

export interface Follow {
  before: Lead
  after: Lead
  /** Where what was at a path is now. */
  ends: (path: NotePath) => NotePath
  /**
   * The names, in small letters and without `.md`, that a link has to end with
   * to be led elsewhere, while the text stays where it is. Else every link in
   * the vault would be looked up twice. Left out: any may be.
   */
  names?: ReadonlySet<string> | undefined
}

export interface Followed {
  text: string
  /** Whether a link led to something that is at another place now, though it may say it already. */
  led: boolean
  /** How many links nothing can write so that they lead there still, and that lead to something else by now. */
  lost: number
}

/** What a picture is called, as opposed to what `![[…]]` shows else. */
export const PICTURE = /[^/]\.(?:png|jpe?g|gif|svg|webp|bmp|ico|avif)$/i

/** The last part of a path, as `names` has it. */
export const lastName = (path: string): string => nameOf(path).replace(/\.md$/i, '').toLowerCase()

/** Everything a link to the note or file at `path` can end with. */
export const namesFor = (path: NotePath, aliases: unknown): string[] => [
  lastName(path),
  ...(Array.isArray(aliases) ? aliases.filter((alias) => typeof alias === 'string').map((alias) => lastName(alias.trim())) : []),
]

const signs = (text: string): string => Array.from(new TextEncoder().encode(text), (byte) => `%${byte.toString(16).toUpperCase().padStart(2, '0')}`).join('')

/** A path as the address of a link. Letters of any language stay, unless `written` had them in signs too. */
export function addressFor(path: string, written: string, isAngled: boolean): string {
  const address = path
    .replace(isAngled ? /[%<>#\\&`\p{Cc}]/gu : /[%<>#\\&()"?[\]|`^{}\p{Cc}\s]/gu, signs)
    // `Plan: b.md` would be an address of the web.
    .replace(/^([a-z][a-z0-9+.-]*):/i, '$1%3A')
  return /%[89a-f]/i.test(written) ? address.replace(/[^\0-\x7f]+/g, signs) : address
}

/**
 * What cannot stand in a link in brackets, or in a property without quotes that
 * can be given none. And `#inbox/a.png` would be a part of the note itself.
 */
const cannotHold = (path: string, { way, property, embed, quote, plain }: LinkPlace): boolean =>
  (way === 'wiki' && /[[\]|\n]/.test(path)) ||
  // In the text those begin code and a comment.
  (way === 'wiki' && property === undefined && /`|%%/.test(path)) ||
  // `B: c/a.png` would be a picture of the web. The address of a link says its `:` with a sign.
  (way !== 'url' && embed && (way === 'cover' || PICTURE.test(path)) && !isInternalUrl(path)) ||
  (quote === '' && !plain && /: | #|:$/.test(path)) ||
  (quote === '{' && /: | #|:$|[,{}]/.test(path)) ||
  (way !== 'cover' && pathIn(path) === '')

/** What another program could read as a time, or as a number of minutes. */
const TIME = /^(?:\d{4}-\d\d?-\d\d?(?:[Tt\s].*)?|[-+]?\d+(?::[0-5]?\d)+(?:\.\d*)?)$/

/** The part of `said` that is a path, and that path: as what finds something, with a `#` in its name or not. */
function partsOf(said: string, way: LinkPlace['way']): { at: number; length: number; path: string }[] {
  const upTo = (end: number): { at: number; length: number; path: string } => {
    const cut = end === -1 ? said : said.slice(0, end)
    const text = cut.trim().replace(/\\$/, '').trim()
    return { at: cut.indexOf(text), length: text.length, path: way === 'url' ? plainAddress(text) : text }
  }
  if (way === 'cover') return [upTo(-1)]
  const pipe = way === 'wiki' ? said.indexOf('|') : -1
  const target = pipe === -1 ? said : said.slice(0, pipe)
  const hash = target.search(way === 'wiki' ? /[#^]/ : /#/)
  // As `resolveFileTarget` tries them, but what is shorter first, so that the part stays.
  return hash === -1 ? [upTo(pipe)] : [upTo(hash), upTo(target.lastIndexOf('#')), upTo(pipe)]
}

/** The signs that stand for others in quotes, as they are read. */
const unquoted = (said: string, quote = ''): string =>
  quote === "'" ? said.replaceAll("''", "'") : quote === '"' ? said.replace(/\\(["\\/])/g, '$1') : said
const requoted = (path: string, quote = ''): string =>
  quote === "'" ? path.replaceAll("'", "''") : quote === '"' ? path.replace(/["\\]/g, '\\$&') : path

/** Where in `raw` the sign is that is at `count` in `unquoted(raw)`. */
function rawAt(raw: string, quote: string | undefined, count: number): number {
  const sign = quote === "'" ? /''|[^]/y : quote === '"' ? /\\["\\/]|[^]/y : null
  if (!sign) return count
  for (; count > 0; count -= 1) sign.test(raw)
  return sign.lastIndex
}

/** What finds a link that may end with one of `names`, for each set of them once. */
const finders = new WeakMap<ReadonlySet<string>, RegExp>()

/** Whether `text` may have a link that ends with one of `names`: most notes have none, and need not be read. */
function mayName(text: string, names: ReadonlySet<string>): boolean {
  let finder = finders.get(names)
  if (!finder) {
    const any = [...names].map((name) => name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|')
    // Small letters for all of the text are only made where a name needs more than those of English.
    finder = new RegExp(`(?:${any})(?:\\.md)?(?:$|[\\s\\])|#^>"'\\\\])`, /[^\0-\x7f]/.test(any) ? 'm' : 'im')
    finders.set(names, finder)
  }
  const small = finder.ignoreCase ? text : text.toLowerCase()
  if (finder.test(small)) return true
  if (!/%[0-9a-f]{2}|\\|&amp;|''/i.test(small)) return false
  return finder.test(
    small.replace(/(?:%[0-9a-f]{2})+|\\(?=[!-/:-@[-`{-~])|&amp;|''/gi, (sign) =>
      sign === '\\' ? '' : sign === "''" ? "'" : plainAddress(sign).toLowerCase(),
    ),
  )
}

/**
 * The text of the file that was at `was` and is at `is`, with every link leading
 * where it led. `skip`: properties somebody else sees to.
 */
export function follow(text: string, was: NotePath, is: NotePath, how: Follow, skip: readonly string[] = []): Followed {
  const { before, after, ends, names } = how
  const only = was === is ? names : undefined
  if (!/\[\[|\]\(|\]:|^cover *:/m.test(text) || (only && !mayName(text, only))) return { text, led: false, lost: 0 }
  const parts: string[] = []
  let at = 0
  let led = false
  let lost = 0
  /** The value without quotes that has some of these links, from its place in `parts`. */
  let open: { value: NonNullable<LinkPlace['plain']>; from: number } | undefined
  const close = (): void => {
    if (!open) return
    const { value, from } = open
    const now = parts.splice(from).join('') + text.slice(at, value.end)
    parts.push(isPlain(now) && !TIME.test(now) ? now : `"${requoted(now, '"')}"`)
    at = value.end
    open = undefined
  }
  for (const place of linkPlaces(text)) {
    if (place.property !== undefined && skip.includes(place.property)) continue
    const raw = text.slice(place.start, place.end)
    const said = unquoted(raw, place.quote)
    const ways = partsOf(said, place.way)
    for (const [nth, { at: from, length, path }] of ways.entries()) {
      // `[[#Part]]` leads to the note itself.
      if (length === 0) break
      if (only && !only.has(lastName(pathIn(path))) && !only.has(lastName(path))) continue
      // `![[a.png.md]]` shows a note, and `![[a.png]]` the picture. `![[C# a.png]]` shows the note `C`, if any.
      const isPicture = (target: string): boolean => place.embed && (place.way !== 'wiki' || PICTURE.test(target.split('#', 1)[0]!))
      // `a^b.png` is only found where a `#` comes after it.
      const asked = (target: string): string => (target.includes('^') && said[from + length] === '#' ? `${target}#` : target)
      const lead = (target: string): NotePath | null => before(asked(target), was, isPicture(target))
      // It leads to what a shorter part of it finds, though that is none of `names`.
      if (only && ways.slice(0, nth).some((shorter) => lead(shorter.path) !== null)) break
      const old = lead(path)
      if (old === null) continue
      const to = ends(old)
      led ||= to !== old
      // An alias is no name of the file, and stays while it finds the note. So does the
      // name of one that did not move, unless another has taken it.
      const isNamed = to !== old && lastName(pathTo(path, old)) === lastName(old)
      const now = (target: string): NotePath | null => after(asked(target), is, isPicture(target))
      if (now(path) === to && staysRight(path, is, old, to)) break
      // `./Plan.md` may still find the note by its name, though it is not next door any more.
      const isLost = isAt(path, was, old) && !isAt(path, is, to)
      if (!isNamed && !isLost && now(path) === to) break
      const find = (target: string): NotePath | null => (cannotHold(target, place) ? null : now(target))
      // Nothing finds what this device may not see. Its new name is still the better one,
      // but only where it can be read back.
      const name = /\.md$/i.test(pathIn(path)) ? to : to.replace(/\.md$/i, '')
      const spelled =
        spellLink(to, path, find, folderOf(is), isNear(path, was, old)) ??
        (isNamed && pathIn(name) === name && !cannotHold(name, place) && now(name) === null ? name : null)
      if (spelled === null || spelled === path) {
        if (now(path) !== to && now(path) !== null) lost += 1
        break
      }
      const next = place.way === 'url' ? addressFor(spelled, said.slice(from, from + length), place.angled === true) : spelled
      if (open && open.value !== place.plain) close()
      if (place.plain && !open) {
        parts.push(text.slice(at, place.plain.start))
        at = place.plain.start
        open = { value: place.plain, from: parts.length }
      }
      const [first, last] = [from, from + length].map((count) => place.start + rawAt(raw, place.quote, count))
      parts.push(text.slice(at, first), requoted(next, place.quote))
      at = last!
      break
    }
  }
  close()
  return { text: parts.length === 0 ? text : parts.join('') + text.slice(at), led, lost }
}

/** Whether `file` is at the place a relative path in `from` says. */
function isAt(path: string, from: NotePath, file: NotePath): boolean {
  const said = pathTo(path, file)
  const place = isRelative(said) ? joinFrom(folderOf(from), said)?.toLowerCase() : undefined
  return place !== undefined && (place === file.toLowerCase() || `${place}.md` === file.toLowerCase())
}

/** Whether `path` led to `old` from the folder of the note, and not from the top of the vault. */
function isNear(path: string, was: NotePath, old: NotePath): boolean {
  const said = pathTo(path, old)
  if (!said.includes('/') || said.startsWith('/') || isRelative(said)) return false
  const [there, small] = [[old, old.replace(/\.md$/i, '')].map((one) => one.toLowerCase()), said.toLowerCase()]
  return !there.includes(small) && there.includes(joinFrom(folderOf(was).toLowerCase(), small)!)
}
