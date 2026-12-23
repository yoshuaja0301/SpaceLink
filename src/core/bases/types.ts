/**
 * SpaceLink — the types of Bases: views over notes, kept in a `.base` file.
 *
 * The file and its language, the query and the screens are written against
 * these. Types only, so importing this file costs nothing.
 */
import type { NotePath } from '../../types'

/** `note.status`, `file.name`, `formula.price`: always with its prefix. */
export type PropertyId = string
export type Direction = 'ASC' | 'DESC'

export type BaseFilter = string | { and: BaseFilter[] } | { or: BaseFilter[] } | { not: BaseFilter[] }

export interface BaseViewModel {
  /** `table`, `list`, `cards`, `kanban`, `spacelink-calendar`, or one that is not known here. */
  type: string
  name: string
  filters?: BaseFilter
  groupBy?: { property: PropertyId; direction: Direction }
  groupOrder?: (string | null)[]
  /** The properties that are shown. */
  order: PropertyId[]
  sort: { property: PropertyId; direction: Direction }[]
  limit?: number
  summaries: Record<PropertyId, string>
  columnSize: Record<PropertyId, number>
  /** Every other key, as read. Layouts read theirs from here: `image`, `cardSize`, `dateProperty`. */
  extra: Record<string, unknown>
}

export interface BaseModel {
  filters?: BaseFilter
  formulas: Record<string, string>
  properties: Record<PropertyId, { displayName?: string }>
  summaries: Record<string, string>
  views: BaseViewModel[]
}

export type BaseReadResult =
  | { ok: true; model: BaseModel; warnings: string[] }
  | { ok: false; line: number; message: string }

/** A change to the file. Applied to the YAML document, so that everything else stays. */
export type BaseChange =
  /** `undefined` takes the key out. */
  | { kind: 'view'; index: number; key: string; value: unknown }
  | { kind: 'addView'; view: BaseViewModel }
  | { kind: 'removeView'; index: number }
  | { kind: 'moveView'; from: number; to: number }
  | { kind: 'filters'; value: BaseFilter | undefined }
  | { kind: 'formula'; name: string; value: string | undefined }
  | { kind: 'displayName'; property: PropertyId; value: string | undefined }

export type Value =
  | null
  | boolean
  | number
  | string
  /** `time`: whether it has a time of day, or is a whole day. */
  | { t: 'date'; at: Date; time: boolean }
  /** Months apart from the rest: they move by the calendar and have no fixed length. */
  | { t: 'duration'; ms: number; months: number }
  | { t: 'list'; items: Value[] }
  | { t: 'object'; entries: Record<string, Value> }
  | { t: 'link'; target: string; display?: string }
  | { t: 'file'; path: NotePath }
  | { t: 'regexp'; source: string; flags: string }
  | { t: 'image'; source: string }
  | { t: 'icon'; name: string }
  | { t: 'html'; html: string }
  | { t: 'error'; message: string }

/** What a base knows of one file. */
export interface FileFacts {
  path: NotePath
  name: string
  basename: string
  folder: string
  ext: string
  size: number
  mtime: number
  /** From the property `created`: no vault knows when a file was made. */
  ctime: number | null
  tags: string[]
  /** Where they lead, or the target as written when that is nowhere. */
  links: string[]
  embeds: string[]
  properties: Record<string, unknown>
}

export interface EvaluateContext {
  file: FileFacts
  /** What `this` means here; null when there is nothing. */
  self: FileFacts | null
  formulas: Record<string, Compiled>
  facts(path: NotePath): FileFacts | null
  resolve(target: string, from: NotePath): NotePath | null
  backlinks(path: NotePath): NotePath[]
  now: Date
  /** Counted down while a cell is worked out, so that no formula runs for ever. */
  steps: { left: number }
  /** What `values` means in a formula of `summaries`: a list of them all. */
  values?: Value
}

export interface Compiled {
  source: string
  run(context: EvaluateContext): Value
}

export interface BaseRow {
  path: NotePath
  facts: FileFacts
  values: Record<PropertyId, Value>
}

export interface BaseGroup {
  /** The value as shown; null for the files without one. */
  key: string | null
  label: string
  value: Value
  rows: BaseRow[]
  summaries: Record<PropertyId, Value>
}

export interface BaseResult {
  /** One group with the key null and an empty label when the view is not grouped. */
  groups: BaseGroup[]
  /** After the filters, before the limit. */
  total: number
  shown: number
  summaries: Record<PropertyId, Value>
  problems: string[]
}
