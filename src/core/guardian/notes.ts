/** Which notes the rules look at, and what the names and headings of a note say about its text. */
import type { Note } from '../../types'
import { baseName } from '../vault/paths'
import type { Block } from './blocks'
import { datesIn } from './dates'

/** `Home (conflict 2026-12-21 10-04-55 k3x9)`, as `conflictCopyPath` of the store names it. */
const COPY = /^(.*) \(conflict \d{4}-\d\d-\d\d \d\d-\d\d-\d\d [^()]*\)(\.md)$/i

/** The name of the note a conflict copy was made of, with `.md`; null for any other note. */
export function copyOf(path: string): string | null {
  const found = COPY.exec(baseName(path))
  return found && `${found[1]}${found[2]}`
}

/** By its folder, or by its name: `Offer template`, `Templat rapat`. */
export const isTemplate = (path: string): boolean =>
  /(?:^|\/)templates?\//i.test(path) || /(?:^|[^\p{L}])templat(?:e|es)?(?:[^\p{L}]|$)/iu.test(baseName(path))

/** Put away by whoever keeps the notes: what is old there is meant to be. */
export const isArchived = (path: string): boolean =>
  /(?:^|\/)[^/\p{L}]*(?:archives?|archived|arsip|backups?|cadangan|old|lama|trash|sampah)\//iu.test(path)

const typeOf = (note: Note): string => {
  const { type } = note.parsed.frontmatter
  return typeof type === 'string' ? type.trim().toLowerCase() : ''
}
export const isTaskNote = (note: Note): boolean => typeOf(note) === 'task'
/** `Review.md` and the notes of the weeks: they quote the others. */
export const isReview = (note: Note, folder: string): boolean =>
  typeOf(note) === 'review-week' || (typeOf(note) === 'review' && note.name.toLowerCase() === 'review') ||
  within(note.path, folder) === 'Review.md'

/** The path inside a folder, or null when it is not in there. The top of the vault holds all. */
export function within(path: string, folder: string): string | null {
  if (folder === '') return path
  return path.toLowerCase().startsWith(`${folder.toLowerCase()}/`) ? path.slice(folder.length + 1) : null
}

/** A diary, or what was said on one day: `2026-10-02`, `2026-10-02 Meeting`, `Rapat 2 Oktober 2026`. */
export const hasDateInName = (name: string): boolean =>
  datesIn(name).length > 0 || /(?:^|\D)(?:19|20)\d\d(?:[-_. ]?(?:0[1-9]|1[0-2]))[-_. ]?(?:0[1-9]|[12]\d|3[01])(?:\D|$)/.test(name)

const OVER = new Set([
  'done', 'closed', 'archived', 'archive', 'finished', 'completed', 'complete', 'cancelled', 'canceled', 'dropped', 'inactive', 'past',
  'submitted', 'published', 'released', 'launched', 'shipped', 'delivered', 'sent', 'paid', 'expired', 'rejected', 'declined', 'lost',
  'terbit', 'diterbitkan', 'dirilis', 'dikirim', 'terkirim', 'ditolak', 'kedaluwarsa', 'kadaluwarsa', 'kadaluarsa', 'berakhir',
  'selesai', 'tutup', 'ditutup', 'batal', 'dibatalkan', 'arsip', 'diarsipkan', 'lunas',
])
/** A project that is over says so in its properties. */
export function isOver(note: Note): boolean {
  const { status, archived, done } = note.parsed.frontmatter
  return archived === true || done === true || (typeof status === 'string' && OVER.has(status.trim().toLowerCase()))
}

const LOG = /^(?:done|finished|completed|closed|history|log|changelog|change log|archive|archived|past|old|previous(?:ly)?|timeline|diary|examples?|selesai|riwayat|sejarah|arsip|catatan perubahan|sudah|lama|sebelumnya|contoh)(?:\b|$)/i

/** Whether a block stands under a heading for what is over: `Done`, `Riwayat`, or the day of a meeting. */
export function isLogHeading(block: Block): boolean {
  for (let at = block.heading; at !== null; at = at.heading) {
    const said = at.text.replace(/^[^\p{L}\p{N}]+/u, '')
    if (LOG.test(said) || datesIn(said)[0]?.start === 0) return true
  }
  return false
}
