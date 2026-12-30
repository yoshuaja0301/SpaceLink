/**
 * Words nobody here wrote, a model's or those on a picture, as Markdown that
 * shows them and does nothing.
 *
 * One line in, one line out: no link, picture, embed, tag, task, heading,
 * property or HTML can come of it. An address that begins with `http` stays as
 * it is and can be pressed; nothing is loaded from it by itself.
 * `server/testing/fixtures/inert-cases.json` holds the cases.
 */

/** What cannot be seen, or turns what stands behind it around. */
const UNSEEN = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u200b\u200e\u200f\u061c\u202a-\u202e\u2060-\u206f\ufeff\ufdd0-\ufdef]/g

/* What the renderer makes a link of by itself. The name of the host with nobody before an `@`, or it would lead elsewhere than it seems. */
const IN_ADDRESS = '[^\\s<>[\\]"\'`\\\\]'
const HOST = '[\\p{L}\\p{N}](?:[\\p{L}\\p{N}\\p{M}\\p{So}._-]*[\\p{L}\\p{N}\\p{M}])?'
const WEB = `(?:https?|ftp):\\/\\/(?![^\\s/?#]*@)${HOST}(?::\\d+)?(?:[/?#]${IN_ADDRESS}*)?`
const MAIL = `mailto:${IN_ADDRESS}+|[\\p{L}\\p{N}._+-]+@[\\p{L}\\p{N}_-]+(?:\\.[\\p{L}\\p{N}_-]+)+`

const tidy = (line: string): string => line.normalize('NFC').replace(UNSEEN, '').replace(/\s+/gu, ' ').trim()

/** An address without what is no part of it: the sign at the end of the sentence, a bracket that was opened before it, a tag. */
function trimmed(address: string): string {
  const open: number[] = []
  let end = address.length
  for (let at = address.indexOf('/'); at >= 0 && at < end; at += 1) {
    const sign = address[at]!
    if (sign === '(' || sign === '{') open.push(at)
    else if (sign === ')' || sign === '}') {
      if (open.length > 0 && address[open.at(-1)!] === (sign === ')' ? '(' : '{')) open.pop()
      else end = at
    }
  }
  if (open.length > 0) end = Math.min(end, open[0]!)
  const tag = /[^\p{L}\p{N}/=?&-]#/u.exec(address.slice(0, end))
  if (tag) end = tag.index + tag[0].length - 1
  while (end > 0 && /[.,;:!?*_~|$^]/.test(address[end - 1]!)) end -= 1
  return address.slice(0, end)
}

/** The words and the addresses of a line in turn; the first and the last are words, and may be empty. */
function parted(line: string, withMail: boolean): string[] {
  const start = new RegExp(withMail ? `${WEB}|${MAIL}` : WEB, 'giu')
  const parts = ['']
  let at = 0
  for (let found = start.exec(line); found; found = start.exec(line)) {
    const address = /^(?:https?|ftp):/i.test(found[0]) ? trimmed(found[0]) : found[0]
    // One right behind another is one address to whoever reads it.
    if (found.index === at && parts.length > 1) parts[parts.length - 2] += address
    else {
      parts[parts.length - 1] = line.slice(at, found.index)
      parts.push(address, '')
    }
    at = found.index + address.length
    start.lastIndex = at
  }
  parts[parts.length - 1] = line.slice(at)
  return parts
}

const isLetter = (sign: string | undefined): boolean => sign !== undefined && /[\p{L}\p{N}]/u.test(sign)

/** Words with each sign held back that would shape them. `isBeforeMore`: something else follows them. */
function plain(words: string, isBeforeMore = false): string {
  return words
    .replace(/[\\*[<~|^]|\$(?!\d)|&(?=#|[a-z\d]+;)/gi, '\\$&')
    .replace(/_/g, (sign, at: number, all: string) => (isLetter(all[at - 1]) && isLetter(all[at + 1]) ? sign : '\\_'))
    .replace(/==|%%/g, (both) => `\\${both[0]}\\${both[1]}`)
    .replace(isBeforeMore ? /(^|[^\p{L}\p{N}])#(?=\S|$)/gu : /(^|[^\p{L}\p{N}])#(?=\S)/gu, '$1\\#')
    // A backslash does nothing within code, so a run of these could still begin some.
    .replace(/`/g, '&#96;')
    .replace(
      isBeforeMore
        ? /(?<=(?:https?|ftp):)\/\/(?=\S|$)|(?<![:/])\/\/(?=[^\s/]*\.\S|localhost|$)/giu
        : /(?<=(?:https?|ftp):)\/\/(?=\S)|(?<![:/])\/\/(?=[^\s/]*\.\S|localhost)/giu,
      '/\\/',
    )
}

/** What only does something at the start of a line: a list, a heading, a quote, a property, a number. */
const begun = (line: string): string => line.replace(/^[-+=#:>]/, '\\$&').replace(/^(\d{1,9})([.)])(?= |$)/, '$1\\$2')

const inHex = (signs: string): string => [...signs].map((sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`).join('')

/** An address that leads to the same place, without the signs that would shape it. */
const kept = (address: string): string =>
  address.replace(/[*~|$^]|==|%(?![\da-f]{2})|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/giu, inHex)

export function inert(line: string): string {
  const parts = parted(tidy(line), false)
  return begun(
    parts
      .map((part, nth) => {
        if (nth % 2 === 0) return plain(part, nth + 1 < parts.length)
        // Where what follows it would change its end, it is told where that is.
        const next = parts[nth + 1]!
        const rest = /^\S*/.exec(next)![0]
        return plain(rest, rest === next && nth + 2 < parts.length) === rest ? kept(part) : `<${kept(part)}>`
      })
      .join(''),
  )
}

/** The same, but with each address as code: it can be read, and leads nowhere. For what is kept in a note, where a model wrote it. */
export function inertWithCode(line: string): string {
  const parts = parted(tidy(line), true)
  // A sum could begin at a price and end within an address.
  const hasSum = parts.some((part, nth) => nth % 2 === 1 && part.includes('$'))
  return begun(
    parts
      .map((part, nth) => {
        if (nth % 2 === 1) return `\`${part}\``
        const words = plain(part, nth + 1 < parts.length)
        return hasSum ? words.replace(/(?<!\\)\$/g, '\\$') : words
      })
      .join(''),
  )
}
