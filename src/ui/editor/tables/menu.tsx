/**
 * SpaceLink — the menu of a table: the one of the rest of the app, opened from
 * the editor, which React does not draw. Fetched when it is opened first.
 */
import type { JSX } from 'react'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'

import { ContextMenu } from '../../ContextMenu'
import type { ContextMenuItem } from '../../useContextMenu'
import type { FoundTable } from './actions'
import { whyBarred } from './actions'
import { TABLE_ACTIONS, type TableActionId } from './labels'

interface Opening {
  found: FoundTable | null
  isFromRight: boolean
  x: number
  y: number
  run: (id: TableActionId) => void
}

/** The first of each group has a line before it. */
const GROUPS: ReadonlySet<TableActionId> = new Set(['move-up', 'copy-row', 'sort-up', 'align-none', 'line-up', 'delete-row'])

function itemsFor({ found, isFromRight, run }: Opening): ContextMenuItem[] {
  if (!found) return []
  return TABLE_ACTIONS.flatMap(([id, label]) => {
    const why = whyBarred(id, found, isFromRight)
    const item: ContextMenuItem = {
      id,
      label,
      danger: id.startsWith('delete'),
      ...(why !== false && { disabled: true, title: why }),
      onSelect: () => run(id),
    }
    return GROUPS.has(id) ? [{ id: `line-${id}`, label: '', separator: true }, item] : [item]
  })
}

function Menu({ opening, onGone }: { opening: Opening; onGone: () => void }): JSX.Element {
  const [menu] = useState(() => ({ x: opening.x, y: opening.y, items: itemsFor(opening) }))
  return <ContextMenu menu={menu} onClose={onGone} label="Table" />
}

export function openTableMenu(opening: Opening): void {
  if (!opening.found) return
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  let isGone = false
  const close = (): void => {
    if (isGone) return
    isGone = true
    // It is closed from within itself.
    queueMicrotask(() => {
      root.unmount()
      host.remove()
    })
  }
  root.render(<Menu opening={opening} onGone={close} />)
}
