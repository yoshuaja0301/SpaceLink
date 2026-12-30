/**
 * The folder the AI apps keep their notes in, looked for a little at a time.
 */
import type { Note, NotePath } from '../../types'
import { memoryFolder } from '../tasks'

/** After how many notes the page may draw. */
const AT_ONCE = 500

/** Whether a note can tell where that folder is. It may say yes too often, never no wrongly. */
function mayTell({ path, parsed }: Note): boolean {
  const { type } = parsed.frontmatter
  return (
    (typeof type === 'string' && /^\s*(?:task|review)\s*$/i.test(type)) ||
    /^memory\/|(?:^|\/)review\.md$/i.test(path) ||
    parsed.allTags.some((tag) => tag.toLowerCase() === 'conversation')
  )
}

/**
 * As `memoryFolder`, which reads all notes in one go: of ten thousand that
 * alone takes longer than a page may stand still on a slow device. Hardly any
 * note has a say in it, so it is given only those.
 */
export function* memoryFolderIn(notes: ReadonlyMap<NotePath, Note>): Generator<undefined, string> {
  const telling = new Map<NotePath, Note>()
  let seen = 0
  for (const [path, note] of notes) {
    if (mayTell(note)) telling.set(path, note)
    seen += 1
    if (seen % AT_ONCE === 0) yield
  }
  return memoryFolder(telling)
}
