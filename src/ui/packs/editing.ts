/**
 * SpaceLink — editing: the commands for blocks, folding and the way text
 * is pasted. The editor itself is fetched when a note is opened to write.
 */
import { TASK_STATES } from '../../core/markdown/taskStates'
import { useAppStore } from '../../state/store'
import type { CommandSpec } from '../commands'
import { editorOf } from '../editor/activeEditor'
import { MAX_DRAWN_NOTE } from '../editor/blocks/limit'
import type { Pack, PackStatus } from './types'

const store = () => useAppStore.getState()
/** The editor in front. A note that is only read has none. */
const editorHere = () => editorOf(store().activePaneId)
const canWrite = (): boolean => editorHere()?.state.readOnly === false

async function run(name: string): Promise<void> {
  const view = editorHere()
  try {
    const { editingCommand } = await import('../editor/editingCommands')
    // It can have been closed while the command was fetched.
    if (!view || view !== editorHere()) return
    // What the command opens takes the focus itself, after this.
    view.focus()
    editingCommand(name)?.(view)
  } catch {
    store().pushToast('That could not be loaded. Check the connection and try again, or reload the app.', 'error')
  }
}

const command = (name: string, title: string, enabled: () => boolean = canWrite): CommandSpec => ({
  id: `editing:${name}`,
  title,
  section: 'Editor',
  enabled,
  run: () => run(name),
})

const isOpen = (): boolean => editorHere() !== null

const setting = (name: 'liveSyntaxHiding' | 'spellcheck' | 'vimKeys', id: string, title: string): CommandSpec => ({
  id: `editing:${id}`,
  title,
  section: 'Editor',
  enabled: isOpen,
  run: () => store().updateSettings({ [name]: !store().settings[name] }),
})

const commands = (): CommandSpec[] => [
  setting('liveSyntaxHiding', 'source', store().settings.liveSyntaxHiding ? 'Show source only' : 'Show blocks and hide the signs again'),
  setting('spellcheck', 'spelling', store().settings.spellcheck ? 'Turn off the spell check' : 'Turn on the spell check'),
  setting('vimKeys', 'vim', store().settings.vimKeys ? 'Turn off the Vim keys' : 'Turn on the Vim keys'),
  command('find', 'Find in this note', isOpen),
  command('replace', 'Find and replace in this note'),
  command('fold-all', 'Fold all headings, lists and properties', isOpen),
  command('fold-more', 'Fold one level more', isOpen),
  command('fold-less', 'Fold one level less', isOpen),
  command('unfold-all', 'Unfold all', isOpen),
  ...[1, 2, 3, 4, 5, 6].map((level) => command(`heading-${level}`, `Heading ${level}`)),
  command('heading-0', 'No heading'),
  command('bullets', 'Toggle bulleted list'),
  command('numbers', 'Toggle numbered list'),
  command('math', 'Toggle formula in the line'),
  command('comment', 'Toggle comment that readers do not see'),
  ...TASK_STATES.map(({ sign, name }) => command(`task-${sign}`, `Task: ${name.toLowerCase()}`)),
]

const WHY_TEXT = 'This note is so long that callouts, tables, formulas and diagrams are shown as they are written while you edit it.'

function useStatus(): PackStatus[] | null {
  const isTooLong = useAppStore((state) => {
    const tab = state.activeTab()
    if (tab?.kind !== 'note' || !tab.path || tab.mode === 'preview' || !state.settings.liveSyntaxHiding) return false
    return (state.notes.get(tab.path)?.content.length ?? 0) > MAX_DRAWN_NOTE
  })
  return isTooLong ? [{ text: 'Blocks shown as text', title: WHY_TEXT, onPhones: true, run: () => store().pushToast(WHY_TEXT, 'info') }] : null
}

export const editing: Pack = { commands, useStatus }
