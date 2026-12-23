/**
 * SpaceLink — what a base changes in the notes.
 *
 * Only ever through `editProperty`, so that whatever else is in the properties
 * of a note stays as it is.
 */
import type { NotePath } from '../../types'
import { editProperty, type PropertyEdit, type PropertyScalar, type PropertyValue } from '../markdown/frontmatter'
import { baseName, joinPath } from '../vault/paths'
import { readTest } from './filterForm'
import type { BaseFilter, BaseGroup, BaseModel, BaseViewModel, PropertyId, Value } from './types'
import { dateText } from './values'

const WORKED_OUT = 'This is worked out from the file and cannot be changed here.'

const keyOf = (property: PropertyId): string | null =>
  property.startsWith('note.') ? property.slice('note.'.length) : null

/**
 * `source`, the text of a note, with a property set or taken out (`undefined`).
 * To be run on the text `changeNote` hands over, and not on that of the note on
 * the screen, which may be older.
 */
export function editRow(source: string, property: PropertyId, value: PropertyValue | undefined): PropertyEdit {
  const key = keyOf(property)
  return key === null ? { source, refused: WORKED_OUT } : editProperty(source, key, value)
}

/* ------------------------------------------------------------------ *
 * A card in another column
 * ------------------------------------------------------------------ */

function scalarOf(value: Value): PropertyScalar | undefined {
  if (value === null || typeof value !== 'object') return value
  if (value.t === 'date') return dateText(value).replace(' ', 'T')
  if (value.t === 'link') return `[[${value.target}${value.display === undefined ? '' : `|${value.display}`}]]`
  return undefined
}

/** A value as a property says it; undefined for one that no property can hold. */
function asProperty(value: Value): PropertyValue | undefined {
  if (value === null || typeof value !== 'object' || value.t !== 'list') return scalarOf(value)
  const items = value.items.map(scalarOf)
  return items.includes(undefined) ? undefined : (items as PropertyScalar[])
}

const isScalar = (value: unknown): value is PropertyScalar => value === null || typeof value !== 'object'

/**
 * What a card dropped in `group` changes. `value: undefined` takes the property
 * out, which is what the group `None` is. Undefined when nothing can: the
 * columns are worked out. `file.folder` is no property but a move: `movedTo`.
 */
export function groupChange(
  view: BaseViewModel,
  group: BaseGroup,
): { property: PropertyId; value: PropertyValue | undefined } | undefined {
  const property = view.groupBy?.property
  if (property === undefined) return undefined
  if (property === 'file.folder') return { property, value: group.key ?? '' }
  const key = keyOf(property)
  if (key === null) return undefined
  if (group.key === null) return { property, value: undefined }

  // As a note in the group spells it: `[[People/Ann|Ann]]`, a time to the second.
  const written = group.rows[0]?.facts.properties[key]
  if (written !== undefined && written !== null) {
    if (isScalar(written)) return { property, value: written }
    if (Array.isArray(written) && written.every(isScalar)) return { property, value: written }
  }
  const value = asProperty(group.value)
  return value === undefined || value === null ? undefined : { property, value }
}

/** `path` in another folder, `''` for the top of the vault. */
export function movedTo(path: NotePath, folder: string): NotePath {
  return joinPath(folder, baseName(path))
}

/* ------------------------------------------------------------------ *
 * A new note
 * ------------------------------------------------------------------ */

/** The expressions that must all be true, whatever else must be. */
function needed(filter: BaseFilter | undefined): string[] {
  if (filter === undefined) return []
  if (typeof filter === 'string') return [filter]
  if ('and' in filter) return filter.and.flatMap(needed)
  // Any of one is that one.
  return 'or' in filter && filter.or.length === 1 ? needed(filter.or[0]) : []
}

/**
 * What a new note needs to be shown by the view, and in `group`. Only what the
 * filters say outright is taken from them, and the group goes before them.
 * The names are those in the note, without `note.`.
 */
export function newRowProperties(
  model: BaseModel,
  view: BaseViewModel,
  group?: BaseGroup,
): { folder?: string; properties: Record<string, PropertyValue> } {
  const properties = new Map<string, PropertyValue>()
  const tags: string[] = []
  let folder: string | undefined

  for (const expression of [...needed(model.filters), ...needed(view.filters)]) {
    const test = readTest(expression)
    if (!test || test.not) continue
    const { property, call, operator, literal } = test
    const key = keyOf(property)
    if (operator === '==' && literal !== undefined) {
      const value = literal.t === 'date' ? (/^\d/.test(literal.value) ? literal.value : undefined) : literal.value
      if (key !== null && value !== undefined) properties.set(key, value)
      if (property === 'file.folder' && typeof value === 'string') folder = value
    } else if (literal?.t === 'text' && literal.value !== '') {
      const tagged = call === 'contains' && (property === 'file.tags' || property === 'note.tags')
      if ((property === 'file.file' && call === 'hasTag') || tagged) tags.push(literal.value.replace(/^#/, ''))
      if (property === 'file.file' && call === 'inFolder') {
        const named = literal.value.replace(/^\/+|\/+$/g, '')
        // Of a folder and one inside it, the inner one is in both.
        if (folder === undefined || named.startsWith(`${folder}/`)) folder = named
      }
    }
  }
  if (tags.length > 0) properties.set('tags', [...new Set(tags)])

  const change = group && groupChange(view, group)
  if (change?.property === 'file.folder') folder = String(change.value)
  else if (change) {
    const key = keyOf(change.property)!
    if (change.value === undefined) properties.delete(key)
    else properties.set(key, change.value)
  }
  return { ...(folder === undefined ? {} : { folder }), properties: Object.fromEntries(properties) }
}
