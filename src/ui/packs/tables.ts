/**
 * SpaceLink — tables: the commands for the rows and columns of the table
 * the cursor is in. What they do is fetched with the editor.
 */
import { useAppStore } from '../../state/store'
import type { CommandSpec } from '../commands'
import { editorOf } from '../editor/activeEditor'
import { TABLE_ACTIONS, type TableActionId } from '../editor/tables/labels'
import type { Pack } from './types'

const store = () => useAppStore.getState()
const editorHere = () => editorOf(store().activePaneId)

/** A look at the line of the cursor: whether it is a table for sure is known when the command runs. */
const isInTable = (): boolean => {
  const state = editorHere()?.state
  return state?.readOnly === false && state.doc.lineAt(state.selection.main.head).text.includes('|')
}

async function run(id: TableActionId): Promise<void> {
  const view = editorHere()
  try {
    const { runTableCommand } = await import('../editor/tables/command')
    if (view && view === editorHere()) runTableCommand(view, id)
  } catch {
    store().pushToast('That could not be loaded. Check the connection and try again, or reload the app.', 'error')
  }
}

const commands = (): CommandSpec[] =>
  TABLE_ACTIONS.map(([id, title]) => ({ id: `tables:${id}`, title: `Table: ${title.charAt(0).toLowerCase()}${title.slice(1)}`, section: 'Editor', enabled: isInTable, run: () => run(id) }))

export const tables: Pack = { commands }
