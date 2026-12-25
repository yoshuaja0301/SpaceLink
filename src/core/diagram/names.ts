/**
 * SpaceLink — links to notes in a diagram. `A["[[Work/Plan|the plan]]"]` shows
 * "the plan", and the link itself stands under the picture, where a keyboard
 * and a finger reach it. Such a link is not one of the note: the graph and the
 * renaming of notes know nothing of it.
 */
export interface NamedLink {
  /** As it was typed, `Work/Plan#Tomatoes`. */
  target: string
  words: string
}

const QUOTED = /"[^"\n]*"/g
const LINK = /\[\[([^[\]|\n]+)(?:\|([^[\]\n]*))?\]\]/g

const plainName = (target: string): string => target.replace(/^[^#]*\//, '').replace(/\.md(?=#|$)/i, '').replace('#', ' > ')

/** Only in quotes: `A[[Plan]]` is how Mermaid writes a box with two edges. */
export function withNames(text: string, wordsFor: (link: NamedLink) => string = ({ words }) => words): { text: string; links: NamedLink[] } {
  const links: NamedLink[] = []
  const shown = text.replace(QUOTED, (quoted) =>
    quoted.replace(LINK, (_, typed: string, words?: string) => {
      const target = typed.trim()
      const link = { target, words: words?.trim() || plainName(target) }
      const said = wordsFor(link)
      links.push({ ...link, words: said })
      return said.replace(/"/g, "'")
    }),
  )
  return { text: shown, links }
}
