/**
 * SpaceLink — a filter of a base, as rows to choose from.
 *
 * What is typed here stays here until it says something: a row without a value
 * yet is not written, and a value that is half typed leaves the filter in the
 * file as it was. A filter that is more than one property and one test is shown
 * as the text it is, and nobody rewrites it but the reader.
 */
import type { JSX } from 'react'
import { useId, useRef, useState } from 'react'

import { compile } from '../../core/bases/evaluate'
import { FILTER_OPERATORS, readFilterRow, writeFilterRow } from '../../core/bases/filterForm'
import type { FilterKind, FilterRow } from '../../core/bases/filterForm'
import type { BaseFilter, PropertyId } from '../../core/bases/types'
import { Icon } from '../Icon'
import type { KnownProperty } from './labels'
import { PropertySelect } from './PropertySelect'

type Join = 'and' | 'or' | 'not'

const JOINS: readonly [Join, string][] = [
  ['and', 'All of these are true'],
  ['or', 'Any of these is true'],
  ['not', 'None of these is true'],
]

interface GroupNode {
  id: number
  kind: 'group'
  join: Join
  items: Node[]
  /** It was in the file, so it stays there even with nothing in it. */
  written: boolean
}
interface TestNode {
  id: number
  kind: 'row' | 'text'
  row: FilterRow
  /** As typed, for one that is shown as text. */
  text: string
  /** What the file has. Undefined for one that has said nothing yet. */
  expression?: string
}
type Node = GroupNode | TestNode

let nodes = 0
const newId = (): number => (nodes += 1)

type KindOf = (property: PropertyId) => FilterKind | undefined

const PLAIN: FilterRow = { property: 'file.file', kind: 'file', operator: 'has tag', value: '' }

function nodeOf(filter: BaseFilter, kindOf: KindOf): Node {
  if (typeof filter === 'string') {
    const row = readFilterRow(filter, kindOf)
    return { id: newId(), kind: row ? 'row' : 'text', row: row ?? PLAIN, text: filter, expression: filter }
  }
  const join: Join = 'and' in filter ? 'and' : 'or' in filter ? 'or' : 'not'
  const items = (filter as Record<Join, BaseFilter[]>)[join]
  return { id: newId(), kind: 'group', join, items: items.map((item) => nodeOf(item, kindOf)), written: true }
}

/** The whole of a part: always a group, so that there is somewhere to add to. */
function rootOf(filter: BaseFilter | undefined, kindOf: KindOf): GroupNode {
  const node = filter === undefined ? null : nodeOf(filter, kindOf)
  if (node?.kind === 'group') return node
  return { id: newId(), kind: 'group', join: 'and', items: node ? [node] : [], written: false }
}

function filterOf(node: Node): BaseFilter | undefined {
  if (node.kind !== 'group') return node.expression
  const items = node.items.map(filterOf).filter((item) => item !== undefined)
  if (items.length === 0 && !node.written) return undefined
  return { [node.join]: items } as unknown as BaseFilter
}

/** `node` with the one called `id` changed; `null` takes it out. */
function withNode(node: GroupNode, id: number, change: (node: Node) => Node | null): GroupNode {
  if (node.id === id) return (change(node) as GroupNode | null) ?? node
  return {
    ...node,
    items: node.items.flatMap((item) => {
      if (item.id === id) return change(item) ?? []
      return item.kind === 'group' ? withNode(item, id, change) : item
    }),
  }
}

const problemOf = (text: string): string | null => {
  const read = compile(text)
  return read.ok ? null : read.message
}

export interface FilterEditorProps {
  title: string
  filter: BaseFilter | undefined
  known: readonly KnownProperty[]
  onChange(filter: BaseFilter | undefined): void
}

export function FilterEditor({ title, filter, known, onChange }: FilterEditorProps): JSX.Element {
  const kindOf: KindOf = (id) => known.find((property) => property.id === id)?.kind
  const [root, setRoot] = useState(() => rootOf(filter, kindOf))
  const [asText, setAsText] = useState(false)
  /** The filter this form stands for. Another one came from elsewhere, and is shown instead. */
  const stands = useRef(JSON.stringify(filter))
  const now = JSON.stringify(filter)
  if (now !== stands.current) {
    stands.current = now
    setRoot(rootOf(filter, kindOf))
  }

  const update = (next: GroupNode): void => {
    setRoot(next)
    const made = filterOf(next)
    // The last one was taken out: no filter, and no empty list that says so.
    const value = made !== undefined && typeof made !== 'string' && next.items.length === 0 ? undefined : made
    // A single filter that was written without a list stays without one.
    const plain = typeof filter === 'string' && next.join === 'and' && next.items.length === 1 && typeof next.items[0] === 'object' && next.items[0].kind !== 'group'
    const result = plain ? filterOf(next.items[0]!) : value
    if (JSON.stringify(result) === stands.current) return
    stands.current = JSON.stringify(result)
    onChange(result)
  }
  const set = (id: number, change: (node: Node) => Node | null): void => update(withNode(root, id, change))

  const addTo = (group: GroupNode, kind: 'row' | 'group'): void => {
    // The most used property is the likeliest.
    const first = known.find(({ id }) => id.startsWith('note.'))
    const row: FilterRow = first ? { property: first.id, kind: first.kind, operator: FILTER_OPERATORS[first.kind][0]!.name, value: '' } : PLAIN
    const item: Node =
      kind === 'group'
        ? { id: newId(), kind: 'group', join: 'and', items: [{ id: newId(), kind: 'row', row, text: '' }], written: false }
        : { id: newId(), kind: asText ? 'text' : 'row', row, text: '' }
    set(group.id, (node) => ({ ...(node as GroupNode), items: [...(node as GroupNode).items, item] }))
  }

  const drawGroup = (group: GroupNode, depth: number): JSX.Element => (
    <fieldset key={group.id} className="base-filter-group">
      <legend className="base-spoken">{JOINS.find(([join]) => join === group.join)![1]}</legend>
      <div className="base-filter-top">
        <select
          className="select base-select"
          aria-label="How these go together"
          value={group.join}
          onChange={(event) => set(group.id, (node) => ({ ...(node as GroupNode), join: event.target.value as Join }))}
        >
          {JOINS.map(([join, words]) => (
            <option key={join} value={join}>
              {words}
            </option>
          ))}
        </select>
        {depth > 0 && (
          <button type="button" className="btn btn-ghost base-icon-button" aria-label="Remove this group" onClick={() => set(group.id, () => null)}>
            <Icon name="close" size={14} />
          </button>
        )}
      </div>
      {group.items.map((item) =>
        item.kind === 'group' ? (
          drawGroup(item, depth + 1)
        ) : (
          <Test key={item.id} node={item} asText={asText} known={known} onChange={(next) => set(item.id, () => next)} />
        ),
      )}
      <div className="base-filter-add">
        <button type="button" className="btn" onClick={() => addTo(group, 'row')}>
          <Icon name="plus" size={12} /> Add filter
        </button>
        <button type="button" className="btn" onClick={() => addTo(group, 'group')}>
          <Icon name="plus" size={12} /> Add group
        </button>
      </div>
    </fieldset>
  )

  return (
    <section className="base-filter" aria-label={title}>
      <div className="base-filter-title">
        <h4>{title}</h4>
        <button
          type="button"
          className="btn btn-ghost"
          aria-pressed={asText}
          onClick={() => {
            // Read anew on the way back: a text that became a simple one is a row again.
            if (asText) setRoot(reread(root, kindOf))
            setAsText(!asText)
          }}
        >
          Edit as text
        </button>
      </div>
      {drawGroup(root, 0)}
    </section>
  )
}

function reread(node: GroupNode, kindOf: KindOf): GroupNode {
  return {
    ...node,
    items: node.items.map((item) => {
      if (item.kind === 'group') return reread(item, kindOf)
      // Typed and not right yet: it stays on the screen as it is.
      if (item.kind === 'text' && item.text !== (item.expression ?? '')) return item
      const row = readFilterRow(item.expression ?? '', kindOf)
      return row ? { ...item, kind: 'row', row } : item
    }),
  }
}

function Test({ node, asText, known, onChange }: { node: TestNode; asText: boolean; known: readonly KnownProperty[]; onChange(node: TestNode | null): void }): JSX.Element {
  const wrongId = useId()
  const remove = (
    <button type="button" className="btn btn-ghost base-icon-button" aria-label="Remove this filter" onClick={() => onChange(null)}>
      <Icon name="close" size={14} />
    </button>
  )

  if (asText || node.kind === 'text') {
    const shown = node.kind === 'text' ? node.text : (node.expression ?? '')
    const wrong = shown.trim() === '' ? null : problemOf(shown)
    return (
      <div className="base-filter-row">
        <input
          className="input base-code"
          aria-label="Filter as text"
          aria-invalid={wrong !== null}
          aria-describedby={wrong === null ? undefined : wrongId}
          placeholder={'status == "done"'}
          spellCheck={false}
          autoCapitalize="off"
          value={shown}
          onChange={(event) => {
            const text = event.target.value
            const good = text.trim() !== '' && problemOf(text) === null
            onChange({ ...node, kind: 'text', text, ...(good ? { expression: text } : {}) })
          }}
        />
        {remove}
        {wrong !== null && (
          <p id={wrongId} className="base-wrong" role="status">
            {wrong}
          </p>
        )}
      </div>
    )
  }

  const { row } = node
  const operators = FILTER_OPERATORS[row.kind]
  const takes = operators.find(({ name }) => name === row.operator)?.value ?? false
  const change = (next: FilterRow): void => {
    const expression = writeFilterRow(next)
    // A text can be compared with nothing, but a row just begun should not hide every file.
    const begun = expression !== null && (node.expression !== undefined || next.value !== '' || !FILTER_OPERATORS[next.kind].find(({ name }) => name === next.operator)?.value)
    onChange({ ...node, row: next, ...(begun ? { expression: expression! } : {}) })
  }
  const unfinished = takes && row.value.trim() !== '' && writeFilterRow(row) === null
  return (
    <div className="base-filter-row">
      <PropertySelect
        label="Property"
        known={known}
        withFile
        value={row.property}
        onChange={(property) => {
          const kind: FilterKind = property === 'file.file' ? 'file' : (known.find(({ id }) => id === property)?.kind ?? 'text')
          const same = kind === row.kind ? row.operator : FILTER_OPERATORS[kind][0]!.name
          change({ property, kind, operator: same, value: row.value })
        }}
      />
      <select className="select base-select" aria-label="Operator" value={row.operator} onChange={(event) => change({ ...row, operator: event.target.value })}>
        {operators.map(({ name }) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
      {takes && (
        <input
          className="input"
          aria-label="Value"
          aria-invalid={unfinished}
          aria-describedby={unfinished ? wrongId : undefined}
          {...(row.kind === 'number' ? { inputMode: 'decimal' as const } : {})}
          placeholder={row.kind === 'date' ? '2026-01-31 or today() - "7d"' : 'Value'}
          value={row.value}
          onChange={(event) => change({ ...row, value: event.target.value })}
        />
      )}
      {remove}
      {unfinished && (
        <p id={wrongId} className="base-wrong" role="status">
          {row.kind === 'date' ? 'Not a date yet, so the filter is not changed.' : 'Not a number yet, so the filter is not changed.'}
        </p>
      )}
    </div>
  )
}
