/**
 * SpaceLink — the properties of all notes together: which ones there are, and
 * which notes a new name for one would reach.
 */
import type { Note, NoteFrontmatter, NotePath } from '../types'
import { editPropertyName } from './markdown/frontmatter'

export type PropertyKind = 'text' | 'number' | 'date' | 'checkbox' | 'list'

export interface PropertyUse {
  name: string
  /** The notes that have it. */
  count: number
  /** What most of them have in it. */
  kind: PropertyKind
  /** The notes with something in it that is of no such kind. */
  others: NotePath[]
}

const DATE = /^\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?$/

/** Lists by nature, whatever stands in them now. */
const LISTS = new Set(['tags', 'aliases'])

/** null: there is nothing in it. */
export function kindOf(value: unknown): PropertyKind | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number') return 'number'
  if (typeof value === 'boolean') return 'checkbox'
  if (Array.isArray(value)) return value.length === 0 ? null : 'list'
  if (value instanceof Date || (typeof value === 'string' && DATE.test(value))) return 'date'
  return 'text'
}

/** Every property, by its name as written: `Status` and `status` are two. */
export function listProperties(notes: ReadonlyMap<NotePath, Note>): PropertyUse[] {
  const all = new Map<string, { count: number; kinds: Map<PropertyKind, NotePath[]> }>()
  for (const [path, note] of notes) {
    const { frontmatter } = note.parsed
    for (const name of Object.keys(frontmatter)) {
      let use = all.get(name)
      if (!use) all.set(name, (use = { count: 0, kinds: new Map() }))
      use.count += 1
      const kind = kindOf(frontmatter[name])
      if (kind === null) continue
      const paths = use.kinds.get(kind)
      if (paths) paths.push(path)
      else use.kinds.set(kind, [path])
    }
  }
  return [...all].map(([name, { count, kinds }]) => {
    const most = [...kinds].sort((a, b) => b[1].length - a[1].length)[0]?.[0]
    const kind = LISTS.has(name.toLowerCase()) ? 'list' : (most ?? 'text')
    return { name, count, kind, others: [...kinds].flatMap(([one, paths]) => (one === kind ? [] : paths)) }
  })
}

export type PropertyOrder = 'name' | 'count'

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

export function sortProperties(list: readonly PropertyUse[], order: PropertyOrder): PropertyUse[] {
  return [...list].sort((a, b) => (order === 'count' ? b.count - a.count : 0) || byName.compare(a.name, b.name))
}

/* ------------------------------------------------------------------ *
 * Another name for one
 * ------------------------------------------------------------------ */

/** The properties by which SpaceLink and the AI apps know a task. */
const TASK_KEYS = new Set([
  'type',
  'status',
  'owner',
  'project',
  'priority',
  'due',
  'needs',
  'part_of',
  'created',
  'by',
  'claimed_by',
  'claimed_until',
  'claim',
])

const isTask = (frontmatter: NoteFrontmatter): boolean => /^\s*task\s*$/i.test(String(frontmatter.type ?? ''))

/** Whether SpaceLink itself needs this property to have this name in this note. */
export const isNeeded = (frontmatter: NoteFrontmatter, name: string): boolean => TASK_KEYS.has(name) && isTask(frontmatter)

export interface RenamePlan {
  from: string
  to: string
  /** The notes that would have it by its new name. */
  rename: NotePath[]
  /** Those left as they are: they have one of the new name already, */
  both: NotePath[]
  /** they are tasks, which need this name, */
  tasks: NotePath[]
  /** this reader may not change them, */
  denied: NotePath[]
  /** or their properties are written in a way that cannot be changed safely. */
  unsafe: NotePath[]
}

/** What to call `name`, or the sentence that says why it is no name. */
export function propertyNameProblem(from: string, to: string): string | null {
  if (to === '') return 'A property needs a name.'
  if (/[\0-\x1f\x7f]/.test(to) || to.length > 200) return 'This cannot be the name of a property.'
  return to === from ? 'This is its name already.' : null
}

export function planRename(
  notes: ReadonlyMap<NotePath, Note>,
  from: string,
  to: string,
  mayChange: (path: NotePath) => boolean,
): RenamePlan {
  const plan: RenamePlan = { from, to, rename: [], both: [], tasks: [], denied: [], unsafe: [] }
  for (const [path, note] of notes) {
    const { frontmatter } = note.parsed
    if (!Object.hasOwn(frontmatter, from)) continue
    if (isNeeded(frontmatter, from)) plan.tasks.push(path)
    else if (Object.hasOwn(frontmatter, to)) plan.both.push(path)
    else if (!mayChange(path)) plan.denied.push(path)
    else if (renameIn(note.content, from, to) === null) plan.unsafe.push(path)
    else plan.rename.push(path)
  }
  return plan
}

/** The note with the property by its new name; null when that is not to be, or it has no such property. */
export function renameIn(text: string, from: string, to: string): string | null {
  const { source, refused } = editPropertyName(text, from, to)
  return refused !== undefined || source === text ? null : source
}

/** The notes that would be left as they are. */
export const leftOf = (plan: RenamePlan): NotePath[] => [...plan.both, ...plan.tasks, ...plan.denied, ...plan.unsafe]

const count = (number: number): string => number.toLocaleString('en')
const notesOf = (number: number): string => `${count(number)} note${number === 1 ? '' : 's'}`

/** The question before a rename, and what is said with it. `bases`: how many of them use the name. */
export function askingRename(plan: RenamePlan, bases: number): { title: string; message: string } {
  const { from, to, both, tasks, denied, unsafe } = plan
  const all = plan.rename.length + leftOf(plan).length
  const theyAre = (number: number): string => (number === 1 ? 'It is left as it is.' : 'They are left as they are.')
  const lines = [
    both.length > 0 && `${notesOf(both.length)} already ${both.length === 1 ? 'has' : 'have'} "${to}". ${theyAre(both.length)}`,
    tasks.length > 0 &&
      `${count(tasks.length)} of them ${tasks.length === 1 ? 'is a task' : 'are tasks'}, where SpaceLink needs this name.`,
    denied.length > 0 && `You can read ${count(denied.length)} of them but not change ${denied.length === 1 ? 'it' : 'them'}.`,
    unsafe.length > 0 &&
      `${notesOf(unsafe.length)} ${unsafe.length === 1 ? 'is' : 'are'} written in a way SpaceLink cannot change safely. ${theyAre(unsafe.length)}`,
    bases > 0 && `${count(bases)} base${bases === 1 ? ' uses' : 's use'} the name and ${bases === 1 ? 'is' : 'are'} changed as well.`,
  ]
  return { title: `Rename "${from}" to "${to}" in ${notesOf(all)}?`, message: lines.filter(Boolean).join(' ') }
}

/** What came of it, for the notes. */
export function saidRename(renamed: number, left: number, failed: number): string {
  const rest = [
    left > 0 && `${count(left)} ${left === 1 ? 'was left as it is' : 'were left as they are'}`,
    failed > 0 && `${count(failed)} could not be saved`,
  ].filter(Boolean)
  return `Renamed in ${notesOf(renamed)}.${rest.length > 0 ? ` ${rest.join(', ')}.` : ''}`
}
