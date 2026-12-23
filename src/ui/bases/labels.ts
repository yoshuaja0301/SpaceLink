/**
 * SpaceLink — what the properties of a base are called on the screen, and which
 * ones there are to choose from.
 */
import type { BaseModel, FileFacts, PropertyId, Value } from '../../core/bases/types'
import { valueOf } from '../../core/bases/values'

/** What is known of a file without opening it, in the order it is offered. */
export const FILE_PROPERTIES: ReadonlyMap<PropertyId, string> = new Map([
  ['file.name', 'Name'],
  ['file.basename', 'Name without extension'],
  ['file.path', 'Path'],
  ['file.folder', 'Folder'],
  ['file.ext', 'Extension'],
  ['file.size', 'Size'],
  ['file.mtime', 'Modified time'],
  ['file.ctime', 'Created time'],
  ['file.tags', 'Tags of the file'],
  ['file.links', 'Links'],
  ['file.embeds', 'Embeds'],
])

export type PropertyKind = 'text' | 'number' | 'date' | 'checkbox' | 'list' | 'file'

const FILE_KINDS: Record<string, PropertyKind> = {
  'file.size': 'number',
  'file.mtime': 'date',
  'file.ctime': 'date',
  'file.tags': 'list',
  'file.links': 'list',
  'file.embeds': 'list',
}

/** `status` of `note.status`: what the note itself calls it. */
export const nameOf = (id: PropertyId): string => id.slice(id.indexOf('.') + 1)

export function labelOf(model: BaseModel, id: PropertyId): string {
  return model.properties[id]?.displayName || FILE_PROPERTIES.get(id) || nameOf(id)
}

export function kindOf(value: Value | undefined): PropertyKind | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number') return 'number'
  if (typeof value === 'boolean') return 'checkbox'
  if (typeof value === 'string') return 'text'
  if (value.t === 'date') return 'date'
  if (value.t === 'list') return value.items.length === 0 ? null : 'list'
  return value.t === 'error' ? null : 'text'
}

/** The kind most of these have, or null when all of them are empty. */
export function commonKind(values: Iterable<Value | undefined>): PropertyKind | null {
  const seen = new Map<PropertyKind, number>()
  for (const value of values) {
    const kind = kindOf(value)
    if (kind) seen.set(kind, (seen.get(kind) ?? 0) + 1)
  }
  return [...seen].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
}

export interface KnownProperty {
  id: PropertyId
  label: string
  kind: PropertyKind
}

/** Lists by nature, even in a vault where no note has one yet. */
const LISTS = new Set(['tags', 'aliases'])

/**
 * Every property there is to choose: those of the notes, most used first, the
 * formulas, and what is known of any file. What the base names and no note has
 * is among them too, or it could not be taken out again.
 */
export function knownProperties(
  model: BaseModel,
  files: readonly FileFacts[],
  formulaKind: (id: PropertyId) => PropertyKind | null,
): KnownProperty[] {
  const used = new Map<PropertyId, { count: number; values: Value[] }>()
  for (const file of files) {
    for (const [name, raw] of Object.entries(file.properties)) {
      const id = `note.${name}`
      const entry = used.get(id) ?? { count: 0, values: [] }
      used.set(id, entry)
      entry.count += 1
      // Enough to tell the kind by; a vault can have a hundred thousand of them.
      if (entry.values.length < 50) entry.values.push(valueOf(raw))
    }
  }
  const named = [
    ...Object.keys(model.properties),
    ...model.views.flatMap((view) => [...view.order, ...view.sort.map((sort) => sort.property), view.groupBy?.property ?? '']),
  ]
  for (const id of named) if (id.startsWith('note.') && !used.has(id)) used.set(id, { count: 0, values: [] })
  const notes = [...used]
    .sort(([a, x], [b, y]) => y.count - x.count || a.localeCompare(b))
    .map(([id, { values }]) => ({ id, kind: commonKind(values) ?? (LISTS.has(nameOf(id)) ? 'list' : 'text') }) as const)
  const formulas = Object.keys(model.formulas).map((name) => {
    const id = `formula.${name}`
    return { id, kind: formulaKind(id) ?? 'text' }
  })
  const file = [...FILE_PROPERTIES.keys()].map((id) => ({ id, kind: FILE_KINDS[id] ?? ('text' as const) }))
  return [file[0]!, ...notes, ...formulas, ...file.slice(1)].map((entry) => ({ ...entry, label: labelOf(model, entry.id) }))
}
