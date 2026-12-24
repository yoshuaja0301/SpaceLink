/** Holds the findings of a set of notes against what is worth a look in it. */
import { buildIndex } from '../../graph/index'
import { baseName } from '../../vault/paths'
import { inspectNow, type Finding } from '../index'
import { NOW, notesOf, type NoteSet, type Worth } from './notes'

export interface Measured {
  right: Finding[]
  wrong: Finding[]
  /** Worth a look, and not found. */
  missed: Worth[]
}

export function measure(set: NoteSet): Measured {
  const notes = notesOf(set.notes)
  const names = new Set(set.files.map((file) => baseName(file).toLowerCase()))
  const hasFile = (target: string): boolean => names.has(baseName(target).toLowerCase())
  const { findings } = inspectNow({ notes, index: buildIndex(notes), now: NOW, hasFile })
  const left = [...set.worth]
  const measured: Measured = { right: [], wrong: [], missed: left }
  for (const finding of findings) {
    const at = left.findIndex(
      ([rule, path, part]) =>
        rule === finding.rule && finding.places.some((place) => place.path === path && place.quote.includes(part)),
    )
    if (at !== -1) left.splice(at, 1)
    ;(at === -1 ? measured.wrong : measured.right).push(finding)
  }
  return measured
}
