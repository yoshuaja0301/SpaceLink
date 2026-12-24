/**
 * SpaceLink — text and addresses of strangers, written so that they stay what
 * they are when they stand in a note.
 *
 * A page may hold `[[Private]]`, `%%`, `#tag`, `---` or `![[Note]]` as plain
 * words. In a note each would mean something: a link into the vault, a remark
 * that hides the rest of the clip from its reader, properties. So every sign
 * that can begin such a thing gets a `\`, whether or not it would have here.
 */

/** Longer than this no address is meant to be followed, and it would fill the note. */
const MAX_ADDRESS = 2000

/** What would end a link, or begin something, inside an address. */
const RISKY_IN_ADDRESS = /[()<>[\]{}|\\^`"'$*~\s]|%(?![0-9a-f]{2})/gi

/**
 * `raw` as a whole address, made with `base` when it is only the end of one; ''
 * unless it is of the web or a mail address. A name and a password in it go.
 */
export function wholeAddress(raw: string, base = ''): string {
  if (raw.length > MAX_ADDRESS) return ''
  let url: URL
  try {
    url = base === '' ? new URL(raw) : new URL(raw, base)
  } catch {
    return ''
  }
  const isMail = url.protocol === 'mailto:'
  if (!isMail && url.protocol !== 'https:' && url.protocol !== 'http:') return ''
  // The host stays as it is: `[::1]` has its brackets by right.
  const start = isMail ? url.protocol : url.origin
  const address = start + (url.pathname + url.search + url.hash)
    .replace(RISKY_IN_ADDRESS, encodeSign)
    // The app takes a `#` for a tag unless a letter or a sign such as `/` stands before it.
    .replace(/[^\p{L}\p{N}/.\-&=?%#](?=#)/gu, encodeSign)
  return address.length > MAX_ADDRESS ? '' : address
}

/** `new URL` has made ASCII of everything behind the host, so there is one byte to a sign. */
const encodeSign = (sign: string): string => `%${sign.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`

/** For `[words](address)`, where `&lt;` in an address would be read as `<`. Not for `<address>`, where it is not. */
export function inLink(address: string): string {
  return address.replace(/&(?=#?[a-z0-9]+;)/gi, '&amp;')
}

/** Signs nobody sees, and one that the reading view takes out after it has read the rest: `finish` in render.ts. */
// eslint-disable-next-line no-control-regex
const UNSEEN = /[\u0000-\u0008\u000e-\u001f\u007f-\u0084\u0086-\u009f\ufdd0-\ufdef\ufffe\uffff]/g

/**
 * Signs that write a text nobody sees, for a program that reads the note later,
 * and the two that show a text in another order than it has. The first group is
 * what they are for: the flag of Scotland, and the form of a Chinese character.
 */
const HIDDEN = /(\u{1F3F4}[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]{1,6}\u{E007F}|\p{Script=Han}[\u{E0100}-\u{E01EF}])|[\u202d\u202e\u{E0000}-\u{E01EF}]/gu

export const withoutHidden = (text: string): string => text.replace(HIDDEN, '$1')

export const withoutUnseen = (text: string): string => withoutHidden(text.replace(UNSEEN, ''))

/** On one line, and with one space where there were several. */
export const onOneLine = (text: string): string => withoutUnseen(text).replace(/\s+/g, ' ')

/**
 * `text`, which is on one line, with a `\` before every sign that Markdown or
 * the app may read. Also in `https:`, or the reading view would look for the end
 * of an address there itself, and find it behind the end of a link. A backtick is
 * written by its number: the app counts one with a `\` as well when it looks for
 * code, and would then take the words between two pieces of code for a third.
 */
export function escapeText(text: string): string {
  return text
    .replace(/[\\*_[\]<>#|~$=%&^]/g, '\\$&')
    .replace(/`/g, '&#96;')
    .replace(/\b(https?|ftp|mailto):/gi, '$1\\:')
}

/** `!` and a link behind it would be a picture. */
export const beforeLink = (text: string): string => text.replace(/!$/, '\\!')

/** What only means something at the start of a line: `- `, `+ `, `1. `, `---`, the `:--` of a table and the `[!` of a callout. */
export function escapeLineStart(line: string): string {
  return line.replace(/^(?=[-+]|:-)/, '\\').replace(/^\[!(?!\[)/, '[\\!').replace(/^(\d{1,9})(?=[.)](?:\s|$))/, '$1\\')
}

/**
 * An address standing in the text. The parts of a mail address have an end, so
 * that a long row of letters is not looked through again from each of them.
 */
const ADDRESS_IN_TEXT = /https?:\/\/[^\s<>"]+|(?<![\w.+-])[\w.+-]{1,64}@(?:[a-z0-9][a-z0-9-]{0,62}(?<!-)\.){1,8}[a-z]{2,63}(?![\w-])/gi

/** `text` escaped, and each address in it as a link of its own: escaped, `x_y` in it would lead elsewhere. */
export function textWithLinks(text: string): string {
  let out = ''
  let done = 0
  for (const found of text.matchAll(ADDRESS_IN_TEXT)) {
    const words = withoutEnd(found[0])
    const isMail = !/^https?:/i.test(words)
    const address = wholeAddress(isMail ? `mailto:${words}` : words)
    if (address === '') continue
    const plain = isMail ? address.slice('mailto:'.length) : address
    // `<address>` shows the address, so what was written differently there gets its words.
    const link = plain === words || plain === `${words}/` ? `<${words}>` : `[${escapeText(words)}](${inLink(address)})`
    out += beforeLink(escapeText(text.slice(done, found.index))) + link
    done = found.index + words.length
  }
  return out + escapeText(text.slice(done))
}

/** Without the full stop or the bracket of the sentence it stands in. */
function withoutEnd(address: string): string {
  let opened = address.split('(').length - address.split(')').length
  let end = address.length
  for (; end > 0; end -= 1) {
    const last = address[end - 1] as string
    if (last === ')' && opened < 0) opened += 1
    else if (!/[.,;:!?'"*_~\]}»”’]/.test(last)) break
  }
  return address.slice(0, end)
}
