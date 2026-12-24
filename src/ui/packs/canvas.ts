/**
 * SpaceLink — canvases: cards and arrows on a sheet, kept in a `.canvas` file.
 * This holds the names and the ways in; the sheet is fetched when a canvas is
 * first opened, and what follows a renamed file when one is.
 */
import { lazy, useEffect } from 'react'

import { mayMakeIn, whyNotMake } from '../../core/vault/access'
import { joinPath, plainName, useAppStore, whenMoved } from '../../state/store'
import type { NotePath } from '../../types'
import { askCanvas } from '../canvas/canvasEvents'
import type { CommandSpec } from '../commands'
import type { Pack } from './types'

const store = () => useAppStore.getState()

/** A folder is moved a file at a time; this long after the last one the canvases are looked through. */
const REST_MS = 300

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
    enabled: () => store().adapter?.writable === true && mayMakeIn(store().adapter, store().settings.newNoteFolder),
    run: () => newCanvasIn(store().settings.newNoteFolder),
  },
  { id: 'canvas:picture', title: 'Save this canvas as a picture', section: 'File', enabled: canvasHere, run: () => askCanvas('picture') },
]

/** Lets the cards of every canvas follow a file that gets another name. */
function Background(): null {
  useEffect(() => {
    let moves: { from: NotePath; to: NotePath; joined: boolean }[] = []
    let timer: ReturnType<typeof setTimeout> | undefined
    // One round at a time, or two would change the same canvas at once.
    let round = Promise.resolve()
    const start = (): void => {
      const [these, vault] = [moves, store().vaultEpoch]
      moves = []
      if (!store().attachments.some(({ path }) => /\.canvas$/i.test(path))) return
      round = round.then(async () => {
        try {
          const { followMoves } = await import('../canvas/followMoves')
          if (store().vaultEpoch === vault) await followMoves(these)
        } catch {
          store().pushToast('Could not update the links in your canvases. Check the connection, and move the file once more.', 'error')
        }
      })
    }
    const off = whenMoved((from, to, joined) => {
      moves.push({ from, to, joined })
      clearTimeout(timer)
      timer = setTimeout(start, REST_MS)
    })
    return () => {
      off()
      clearTimeout(timer)
    }
  }, [])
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
