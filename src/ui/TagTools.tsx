/**
 * SpaceLink — what can be done with a tag in the tag pane, and how it goes. The
 * pane itself is part of the first download and holds only the ways in.
 */
import type { JSX } from 'react'
import { useMemo } from 'react'

import { useAppStore } from '../state/store'
import { ContextMenu } from './ContextMenu'
import { RenameNotice } from './PropertiesSection'
import { askToRenameTag, putTagRenameAway, undoTagRename, useTagRename } from './renameTag'

/** A tag somebody asked the menu of, and where. */
export interface AskedTag {
  tag: string
  x: number
  y: number
  /** Gets the focus back: the questions give it to whatever had it. */
  row: HTMLElement
}

export function TagTools({ asked, onClose }: { asked: AskedTag | null; onClose: () => void }): JSX.Element {
  const rename = useTagRename()
  const writable = useAppStore((state) => state.adapter?.writable === true)
  // The same one while it is open, or it would be placed anew.
  const menu = useMemo(
    () =>
      asked && {
        x: asked.x,
        y: asked.y,
        items: [
          {
            id: 'rename',
            label: `Rename "${asked.tag}" everywhere…`,
            icon: 'edit' as const,
            ...(!writable && { disabled: true, title: 'This vault is read-only.' }),
            onSelect: () => {
              asked.row.focus()
              void askToRenameTag(asked.tag)
            },
          },
        ],
      },
    [asked, writable],
  )
  return (
    <>
      {rename && (
        <RenameNotice
          {...rename}
          from={`#${rename.from}`}
          to={`#${rename.to}`}
          rest={rename.rest === null ? null : `tag:${rename.rest}`}
          onUndo={() => void undoTagRename()}
          onDismiss={putTagRenameAway}
        />
      )}
      <ContextMenu menu={menu} onClose={onClose} label="Tag" />
    </>
  )
}

export default TagTools
