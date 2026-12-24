/** Notes that are there twice: copies a conflict left behind, and notes with the same text. */
import type { Note, NotePath } from '../../types'
import { comparePaths, dirName } from '../vault/paths'
import { trimmedOf } from './blocks'
import { copyOf, hasDateInName, isTemplate } from './notes'

/** The copies conflicts left behind, each with the note it is of, when that is still there. */
export function conflictCopies(notes: ReadonlyMap<NotePath, Note>): { copy: Note; of: Note | null }[] {
  const found: { copy: Note; of: Note | null }[] = []
  for (const note of notes.values()) {
    const name = copyOf(note.path)
    if (name === null) continue
    const folder = dirName(note.path)
    found.push({ copy: note, of: notes.get(folder === '' ? name : `${folder}/${name}`) ?? null })
  }
  return found.sort((a, b) => comparePaths(a.copy.path, b.copy.path))
}

/** What stands in a note, to find another with the same: null when it is too little to tell. */
export interface Print {
  /** Of its text without spaces and case. Equal ones are compared whole. */
  hash: string
}

/** Fewer characters than this are the same in two notes by chance. */
const ENOUGH = 200

const FIRST_HEADING = /^\s*#{1,6}[ \t][^\n]*/

/** The text of a note without its properties and its first heading. */
const textOf = (note: Note): string => note.parsed.body.replace(FIRST_HEADING, '')

export function printOf(note: Note): Print | null {
  const text = textOf(note)
  // Two sums, as one of 32 bits is met by chance among some ten thousand notes.
  let [a, b, letters, said] = [0x811c9dc5, 0x1000193, 0, 0]
  let isHeading = false
  let isLineStart = true
  let isGap = true
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at)
    if (code === 10) isLineStart = true
    if (code === 32 || (code >= 9 && code <= 13) || code === 160) {
      isGap = true
      continue
    }
    if (isLineStart) isHeading = code === 35
    isLineStart = false
    // A gap counts as one, as it does for whoever reads the text.
    if (!isHeading) said += isGap ? 2 : 1
    isGap = false
    const small = code >= 65 && code <= 90 ? code + 32 : code
    a = Math.imul(a ^ small, 0x01000193)
    b = Math.imul(b ^ small, 0x5bd1e995)
    letters += 1
  }
  return said < ENOUGH ? null : { hash: `${a} ${b} ${letters}` }
}

const normalized = (note: Note): string => textOf(note).replace(/[ \t\r\n\u000B\f\u00A0]+/g, '').replace(/[A-Z]+/g, (all) => all.toLowerCase())

/** A form that is filled in: its lines end where the answer goes. Two of these are alike until somebody writes in them. */
const isForm = (note: Note): boolean => {
  const lines = textOf(note).split('\n').filter((line) => line.trim() !== '' && !/^\s*(?:#|---)/.test(line))
  return lines.filter(endsOpen).length * 2 >= lines.length
}

/** `Name:`, `Name: ____`, `- [ ]`, `- [ ] Ask Budi`, `-` and `**Name**: *`: nothing stands where the answer goes. */
function endsOpen(line: string): boolean {
  const said = trimmedOf(line, '*_ \t\r')
  return line.includes('_', said.length) || /(?:[:：?|]|\[ \]|\.\.\.)$/.test(said.slice(-3)) || /^\s*[-+]?$/.test(said) || /^\s*(?:[-*+]|\d+[.)]) \[ \]/.test(line)
}

/**
 * The notes that look to have the same text, two or three together. More are made
 * from one form, and so are two days of a diary nobody wrote in.
 */
export function alike(notes: readonly (readonly [Note, Print | null])[]): Note[][] {
  const groups = new Map<string, Note[]>()
  for (const [note, print] of notes) {
    if (!print) continue
    const group = groups.get(print.hash)
    if (group) group.push(note)
    else groups.set(print.hash, [note])
  }
  const found: Note[][] = []
  for (const group of groups.values()) {
    if (group.length < 2 || group.length > 3 || group.some((note) => isTemplate(note.path))) continue
    if (!group.every((note) => hasDateInName(note.name))) found.push([...group].sort((a, b) => comparePaths(a.path, b.path)))
  }
  return found.sort((a, b) => comparePaths(a[0]!.path, b[0]!.path))
}

/** Whether they are: the sum of two texts can be equal by chance, or by somebody's wish. */
export function isSameText(group: readonly Note[]): boolean {
  if (isForm(group[0]!)) return false
  const text = normalized(group[0]!)
  return group.every((note) => normalized(note) === text)
}

/** What to call notes in a sentence: by their names, or by their paths when a name says too little. */
export function namesOf(notes: readonly Note[]): string[] {
  const names = notes.map((note) => note.name)
  return new Set(names.map((name) => name.toLowerCase())).size === names.length ? names : notes.map((note) => note.path)
}
