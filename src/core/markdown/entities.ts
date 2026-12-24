/**
 * What `&copy;` stands for, asked of the browser, which knows all 2,125 names.
 *
 * This takes the place of the package `entities` for markdown-it, the one that
 * uses it (`vite.config.ts`). The table in there says the same as the browser
 * and was a twelfth of all that is downloaded before the first note is shown.
 */

let field: HTMLTextAreaElement | undefined
/** A note says the same few over and over, and is drawn again with every letter typed. */
const known = new Map<string, string>()

/** `text`, one reference as markdown-it finds it (`&name;`), or that very text when it names nothing. */
export function decodeHTMLStrict(text: string): string {
  const before = known.get(text)
  if (before !== undefined) return before
  field ??= document.createElement('textarea')
  // All that is read in a text area are such references: no tag in it ever becomes one.
  field.innerHTML = text
  const said = field.textContent
  // `&notit;` is `¬it;` to a browser, which knows some names without their `;`. In Markdown it is no name.
  const decoded = said.length > 1 && said.endsWith(';') ? text : said
  if (known.size < 5_000) known.set(text, decoded)
  return decoded
}
