/**
 * SpaceLink — a website made of a folder. This holds the ways in; the dialog and
 * all that makes the pages are fetched when they are first asked for.
 */
import { dirName } from '../../core/vault/paths'
import { useAppStore } from '../../state/store'
import { askForWebsite } from '../ask'
import type { Pack } from './types'

const store = () => useAppStore.getState()

/** The folder in front: that of a table, or the one the open file lies in. The dialog lets the person choose another. */
function folderHere(): string {
  const tab = store().activeTab()
  const path = tab?.path ?? ''
  return tab?.kind === 'table' ? path : dirName(path)
}

export const publish: Pack = {
  commands: () => [
    {
      id: 'publish:website',
      title: 'Make a website of this folder…',
      section: 'File',
      enabled: () => store().notes.size > 0,
      run: () => askForWebsite({ folder: folderHere() }),
    },
  ],
  // Whoever may read the notes may do this: nothing in the vault is changed by it.
  folderMenu: (node) => [
    {
      id: 'website',
      label: 'Make a website of this folder…',
      icon: 'globe',
      onSelect: () => askForWebsite({ folder: node.path }),
    },
  ],
}
