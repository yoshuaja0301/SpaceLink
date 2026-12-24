/**
 * SpaceLink — the note that a saved page becomes: where it came from, its name
 * and its text.
 */
import { serializeFrontmatter } from '../markdown/frontmatter'
import { tidyTitle } from './htmlToMarkdown'
import type { Clip } from './htmlToMarkdown'
import { escapeText, inLink, wholeAddress } from './safeText'

/**
 * The address a page says it has, to show and to keep; '' unless it is one of
 * the web. A name and a password in it go. The page can say what it wants here.
 */
export function sourceOf(url: string): string {
  const address = wholeAddress(url.trim())
  return address.startsWith('mailto:') ? '' : address
}

/**
 * The name for the note, without `.md`. `clean` makes a name of any text, as
 * `sanitizeFileName` does; it is handed in, since it belongs to the store.
 * `day` is `YYYY-MM-DD`.
 */
export function clipName(title: string, day: string, clean: (name: string) => string): string {
  const words = tidyTitle(title)
  // Asked for a title without a word in it, `clean` would call the note `Untitled`.
  if (!/[\p{L}\p{N}]/u.test(words)) return `Clip ${day}`
  // A leading dot would hide the note, and half an emoji is no name.
  return clean(words).replace(/^[\s.]+|[\ud800-\udbff]$/g, '').trim() || `Clip ${day}`
}

/** A note of its own: the address and the day as properties, then the page. */
export function clipNote(clip: Pick<Clip, 'markdown'>, source: string, day: string): string {
  const properties = serializeFrontmatter({ ...(source !== '' && { source }), clipped: day })
  return `---\n${properties}\n---\n\n${clip.markdown}\n`
}

/** The text for the end of a note that is there already. */
export function clipAddition(clip: Pick<Clip, 'title' | 'markdown'>, source: string): string {
  const words = escapeText(tidyTitle(clip.title) || source)
  const from = source === '' ? words : `[${words}](${inLink(source)})`
  return [clip.markdown, from && `Source: ${from}`].filter(Boolean).join('\n\n')
}
