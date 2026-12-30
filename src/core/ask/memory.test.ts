import { describe, expect, it } from 'vitest'

import type { Note, NotePath } from '../../types'
import { parseNote } from '../markdown/parse'
import { memoryFolder } from '../tasks'
import { memoryFolderIn } from './memory'

function noteOf(path: NotePath, content: string): Note {
  return { path, name: path.slice(path.lastIndexOf('/') + 1, -3), content, lineEnding: '\n', mtime: 0, parsed: parseNote(content, path) }
}
/** The same numbers every time, from 0 up to 1. */
function dice(seed: number): () => number {
  let state = seed
  return () => (state = (state * 48271) % 2147483647) / 2147483647
}
function folderOf(notes: ReadonlyMap<NotePath, Note>): { folder: string; steps: number } {
  const looking = memoryFolderIn(notes)
  for (let steps = 1; ; steps += 1) {
    const step = looking.next()
    if (step.done) return { folder: step.value, steps }
  }
}

const FOLDERS = ['Memory', 'memory', 'AI', 'Work/AI', 'Work', 'My notes/Memory', 'Templates', 'Zettel']
const PLACES = ['', 'Tasks/', 'tasks/', 'Conversations/', 'Sub/']
const NAMES = ['Review', 'review', 'Plan', 'Memory', 'Plan (conflict 2026-12-01 10-00-00 ab12)']
const FILED = '\n- [ ] Two notes disagree ^r-0123456789abcdef\n'
const TEXTS = [
  'Nothing.', '---\ntype: task\nstatus: open\n---\nDo it.', '---\ntype: " Task "\n---\nx', `---\ntype: Review\n---\n${FILED}`, '---\ntype: review\n---\nA book.', FILED,
  'A talk. #conversation', '---\ntags: [Conversation]\n---\nx', '---\ntype: [task]\n---\nx', '---\ntype: 3\ntags: [other]\n---\n', '---\nstatus: open\n---\n', '## Dismissed\n',
]

describe('looking for the folder of the memory a little at a time', () => {
  it('finds the same as in one go, whatever tells it', () => {
    const next = dice(11)
    const one = <T>(of: readonly T[]): T => of[Math.floor(next() * of.length)]!
    const found = new Map<string, number>()
    for (let nth = 0; nth < 3_000; nth += 1) {
      const vault = new Map<NotePath, Note>()
      for (let many = 1 + Math.floor(next() * 6); many > 0; many -= 1) {
        const path = `${one(FOLDERS)}/${one(PLACES)}${one(NAMES)}.md`
        vault.set(path, noteOf(path, one(TEXTS)))
      }
      const folder = memoryFolder(vault)
      if (folderOf(vault).folder !== folder) throw new Error(`${[...vault].map(([path, { content }]) => `${path}: ${JSON.stringify(content)}`).join('\n')}\nis ${folder}, not ${folderOf(vault).folder}`)
      found.set(folder, (found.get(folder) ?? 0) + 1)
    }
    // Or it would be the usual one each time, and nothing was tried.
    expect(found.size).toBeGreaterThan(5)
  })

  it('stops on the way in a big vault', () => {
    const notes = new Map(Array.from({ length: 10_000 }, (_, nth): [NotePath, Note] => [`N${nth}.md`, noteOf(`N${nth}.md`, 'x')]))
    expect(folderOf(notes)).toEqual({ folder: 'Memory', steps: 21 })
  })
})
