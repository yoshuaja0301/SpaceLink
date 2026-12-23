/**
 * SpaceLink — a view of a base as a list: the first property begins the line,
 * the rest follow, separated by commas.
 *
 * The keys Obsidian keeps for the marker and the separator are not written down
 * anywhere, so they stay in the file, unread.
 */
import type { JSX } from 'react'
import { Fragment, useState } from 'react'

import type { BaseRow, PropertyId } from '../../core/bases/types'
import { isEmpty } from '../../core/bases/values'
import { Icon } from '../Icon'
import { CellValue } from './Cell'
import { groupId } from './layoutProps'
import type { LayoutProps } from './layoutProps'

/** Drawn at a time; more when the end is reached. */
const BATCH = 200

export function ListLayout({ view, result, collapsed, toggleGroup, open, edit, locked, label }: LayoutProps): JSX.Element {
  const [shown, setShown] = useState(BATCH)
  const grouped = view.groupBy !== undefined
  let left = shown
  let more = 0

  const line = (row: BaseRow): JSX.Element => {
    const [first, ...rest] = view.order
    const value = (property: PropertyId): JSX.Element => (
      <CellValue
        row={row}
        property={property}
        kind={null}
        label={label(property)}
        locked={locked(row, property)}
        onTick={(at, of, ticked) => void edit(at, of, ticked)}
        onOpen={(at, newTab) => open(at.path, newTab ? { newTab } : undefined)}
      />
    )
    const said = rest.filter((property) => !isEmpty(row.values[property] ?? null))
    return (
      <li key={row.path} title={row.path}>
        <span className="base-list-first">{value(first!)}</span>
        {said.map((property, at) => (
          <Fragment key={property}>
            {at === 0 && isEmpty(row.values[first!] ?? null) ? '' : ', '}
            <span className="base-list-rest" title={label(property)}>
              {value(property)}
            </span>
          </Fragment>
        ))}
      </li>
    )
  }

  const groups = result.groups.map((group) => {
    const id = groupId(group)
    const folded = grouped && collapsed.has(id)
    const rows = folded ? [] : group.rows.slice(0, Math.max(0, left))
    if (!folded) more += group.rows.length - rows.length
    left -= rows.length
    const list = rows.length > 0 && <ul className="base-list-rows">{rows.map(line)}</ul>
    if (!grouped) return <Fragment key={id}>{list}</Fragment>
    return (
      <section key={id} aria-label={group.label}>
        <button type="button" className="base-list-group" aria-expanded={!folded} onClick={() => toggleGroup(id)}>
          <Icon name={folded ? 'chevron-right' : 'chevron-down'} size={14} />
          <span>{group.label}</span>
          <span className="base-count">{group.rows.length.toLocaleString('en')}</span>
        </button>
        {list}
      </section>
    )
  })

  return (
    <div
      className="base-list"
      onScroll={(event) => {
        const { scrollTop, clientHeight, scrollHeight } = event.currentTarget
        if (more > 0 && scrollTop + clientHeight > scrollHeight - 400) setShown((now) => now + BATCH)
      }}
    >
      {groups}
      {more > 0 && (
        <button type="button" className="btn base-list-more" onClick={() => setShown((now) => now + BATCH)}>
          Show more ({more.toLocaleString('en')})
        </button>
      )}
    </div>
  )
}
