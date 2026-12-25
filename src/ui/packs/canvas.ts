/**
 * SpaceLink — canvases: cards and arrows on a sheet, kept in a `.canvas` file.
 * This holds the names and the ways in; the sheet is fetched when a canvas is
 * first opened, and what follows a renamed file when one is.
 */
import { lazy, useEffect } from 'react'

import { mayMakeIn, whyNotMake } from '../../core/vault/access'
import { folderOfNewNotes, joinPath, plainName, useAppStore } from '../../state/store'
import { askCanvas } from '../canvas/canvasEvents'
import type { CommandSpec } from '../commands'
import { followInRounds } from '../files/afterMoves'
import type { Pack } from './types'

const store = () => useAppStore.getState()

async function newCanvasIn(folder: string): Promise<void> {
  // An empty file is an empty canvas, in every app that knows the format.
  const path = await store().createTextFile(joinPath(folder, 'Untitled.canvas'), '')
  if (path !== null) store().openFile(path)
}

const canvasHere = (): boolean => {
  const tab = store().activeTab()
  return tab?.kind === 'canvas' && tab.mode !== 'edit'
}

const commands = (): CommandSpec[] => [
  {
    id: 'canvas:new',
    title: 'New canvas',
    section: 'File',
    enabled: () => store().adapter?.writable === true && mayMakeIn(store().adapter, folderOfNewNotes(store())),
    run: () => newCanvasIn(folderOfNewNotes(store())),
  },
  { id: 'canvas:picture', title: 'Save this canvas as a picture', section: 'File', enabled: canvasHere, run: () => askCanvas('picture') },
]

/** Lets the cards of every canvas follow a file that gets another name. */
function Background(): null {
  useEffect(
    () =>
      followInRounds(
        () => store().attachments.some(({ path }) => /\.canvas$/i.test(path)),
        async () => (await import('../canvas/followMoves')).followMoves,
        'Could not update the links in your canvases. Check the connection, and move the file once more.',
      ),
    [],
  )
  return null
}

export const canvas: Pack = {
  commands,
  folderMenu(node) {
    const { adapter } = store()
    if (adapter?.writable !== true) return []
    const folder = node.path ?? ''
    const refusal = whyNotMake(adapter, joinPath(folder, 'Untitled.canvas'), 'files')
    return [
      {
        id: 'new-canvas',
        label: 'New canvas here',
        icon: 'canvas',
        ...(refusal === null ? {} : { disabled: true, title: refusal }),
        onSelect: () => void newCanvasIn(folder),
      },
    ]
  },
  tabs: {
    canvas: {
      title: (tab) => plainName(tab.path ?? ''),
      icon: 'canvas',
      view: lazy(() => import('../canvas/CanvasView').then((m) => ({ default: m.CanvasTab }))),
    },
  },
  background: Background,
}
