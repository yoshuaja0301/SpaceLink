/**
 * What takes and leaves out notes in a search: `[status:open]`, `tag:x`, `path:`, `folder:`. The
 * memory of the AI apps has the same rules in another language and runs the same cases
 * (`crates/spacelink-memory/src/filters.rs`), so a rule changed here has to change there.
 */
import { describe, expect, it } from 'vitest'
import type { Note } from '../../types'
import { parseNote } from '../markdown/parse'
import { searchNotes } from './engine'
import cases from './filter-cases.json'

const notes = new Map(
  cases.notes.map(({ path, text }): [string, Note] => {
    const name = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, '')
    return [path, { path, name, content: text, lineEnding: '\n', mtime: 0, parsed: parseNote(text, `${name}.md`) }]
  }),
)

describe('the filters of a search', () => {
  it.each(cases.cases)('$query', ({ query, fits }) => {
    const found = searchNotes(query, notes, { limit: 100 }).map((hit) => hit.path)
    expect(found.sort()).toEqual(fits)
  })
})
