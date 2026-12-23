/**
 * SpaceLink — what the cards of a view show of a row: its title, the lines
 * under it, and its picture. No screen here.
 */
import type { BaseModel, BaseResult, BaseRow, PropertyId, Value } from '../../../core/bases/types'
import { propertyId } from '../../../core/bases/source'
import { textOf, valueOf } from '../../../core/bases/values'
import { displayName } from '../../../core/vault/paths'

/** What a property is called in the note itself, or null for one that is worked out. */
export const noteKey = (property: PropertyId): string | null => (property.startsWith('note.') ? property.slice(5) : null)

/** The query works out what the view shows; what only a layout asks for is read here. */
export function valueFor(row: BaseRow, property: PropertyId): Value {
  if (Object.hasOwn(row.values, property)) return row.values[property]!
  const key = noteKey(property)
  return key !== null && Object.hasOwn(row.facts.properties, key) ? valueOf(row.facts.properties[key]) : null
}

export const shownText = (value: Value): string => textOf(value).trim()

/** The first property is the title. A card without one could not be told apart or opened, so it has the name of the file. */
export function titleOf(row: BaseRow, order: readonly PropertyId[]): string {
  const [first] = order
  if (first === undefined || first === 'file.name' || first === 'file.basename') return displayName(row.path)
  return shownText(valueFor(row, first)) || displayName(row.path)
}

export interface Line {
  property: PropertyId
  text: string
  /** Why there is no value, for one that could not be worked out. */
  wrong?: string
}

/** The other properties, without the empty ones. */
export function linesOf(row: BaseRow, order: readonly PropertyId[]): Line[] {
  return order.slice(1).flatMap((property) => {
    const value = valueFor(row, property)
    if (value !== null && typeof value === 'object' && value.t === 'error') return [{ property, text: 'Error', wrong: value.message }]
    const text = shownText(value)
    return text === '' ? [] : [{ property, text }]
  })
}

/* ------------------------------------------------------------------ *
 * Pictures
 * ------------------------------------------------------------------ */

export type Picture =
  | { kind: 'color'; color: string }
  | { kind: 'address'; url: string }
  /** A file of the vault, as a link in the note `from` names it. */
  | { kind: 'file'; target: string }

const COLOR = /^#(?:[\da-f]{3}|[\da-f]{6})$/i
const LINK = /^!?\[\[([^\]]+)\]\]$/
const MARKDOWN = /^!?\[[^\]]*\]\(\s*<?([^\s>)]+)>?[^)]*\)$/

/** A wiki link, a path, an address or a colour. */
function pictureIn(text: string): Picture | null {
  const said = text.trim()
  if (said === '') return null
  if (COLOR.test(said)) return { kind: 'color', color: said }
  const link = LINK.exec(said)
  const target = (link ? link[1]!.split(/[|#]/, 1)[0]! : (MARKDOWN.exec(said)?.[1] ?? said)).trim()
  if (/^(?:https?:\/\/|data:image\/)/i.test(target)) return { kind: 'address', url: target }
  // Any other address could only ever be a broken picture.
  if (target === '' || /^[a-z][a-z\d+.-]*:/i.test(target)) return null
  return { kind: 'file', target }
}

export function pictureOf(value: Value): Picture | null {
  if (typeof value === 'string') return pictureIn(value)
  if (value === null || typeof value !== 'object') return null
  if (value.t === 'link') return pictureIn(value.target)
  if (value.t === 'image') return pictureIn(value.source)
  if (value.t === 'file') return { kind: 'file', target: value.path }
  if (value.t !== 'list') return null
  for (const one of value.items) {
    const found = pictureOf(one)
    if (found) return found
  }
  return null
}

export interface PictureLook {
  property: PropertyId
  /** The whole picture is shown, with room beside it. Otherwise it fills the box. */
  whole: boolean
  /** Height by width. */
  shape: number
}

const numberIn = (value: unknown, least: number, most: number): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.min(Math.max(value, least), most) : null

/** The keys a view keeps for its pictures. Square when no shape is given, as the help of Obsidian has it. */
export function pictureLook(extra: Readonly<Record<string, unknown>>): PictureLook | null {
  const property = propertyId(extra.image)
  if (property === null) return null
  return { property, whole: extra.imageFit === 'contain', shape: numberIn(extra.imageAspectRatio, 0.1, 5) ?? 1 }
}

export const CARD_SIZE = 200
export const cardSizeIn = (extra: Readonly<Record<string, unknown>>): number => numberIn(extra.cardSize, 80, 800) ?? CARD_SIZE

/* ------------------------------------------------------------------ *
 * Choosing a property
 * ------------------------------------------------------------------ */

/** Enough of a view to know its properties; reading all of a large one again for a menu would be felt. */
const LOOKED_AT = 2_000

/**
 * The properties of the notes in a view, those `fits` says yes to most often
 * first, then the formulas.
 */
export function propertiesIn(model: BaseModel, result: BaseResult, fits: (value: Value) => boolean = () => true): PropertyId[] {
  const seen = new Map<PropertyId, { fit: number; all: number }>()
  let left = LOOKED_AT
  for (const group of result.groups) {
    for (const row of group.rows) {
      if ((left -= 1) < 0) break
      for (const [key, raw] of Object.entries(row.facts.properties)) {
        const count = seen.get(`note.${key}`) ?? { fit: 0, all: 0 }
        count.all += 1
        if (raw !== null && raw !== '' && fits(valueOf(raw))) count.fit += 1
        seen.set(`note.${key}`, count)
      }
    }
  }
  const byUse = [...seen].sort(([a, x], [b, y]) => y.fit - x.fit || y.all - x.all || a.localeCompare(b))
  return [...byUse.map(([property]) => property), ...Object.keys(model.formulas).map((name) => `formula.${name}`)]
}
