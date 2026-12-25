/** SpaceLink — what the commands of `packs/editing.ts` do in an editor. Fetched with the first of them. */
import { openSearchPanel } from '@codemirror/search'
import type { Command } from '@codemirror/view'

import type { TaskSign } from '../../core/markdown/taskStates'
import { foldEverything, foldLess, foldMore, unfoldEverything } from './folding'
import { setHeading, setTaskState, toggleBulletList, toggleComment, toggleInlineMath, toggleNumberedList } from './markdownCommands'

const replace: Command = (view) => {
  openSearchPanel(view)
  view.dom.querySelector<HTMLInputElement>('.cm-search input[name="replace"]')?.focus()
  return true
}

const plain: Record<string, Command> = {
  find: openSearchPanel,
  replace,
  comment: toggleComment,
  math: toggleInlineMath,
  bullets: toggleBulletList,
  numbers: toggleNumberedList,
  'fold-all': foldEverything,
  'fold-more': foldMore,
  'fold-less': foldLess,
  'unfold-all': unfoldEverything,
}

/** `name` is the id of the command behind `editing:`. */
export function editingCommand(name: string): Command | undefined {
  if (name.startsWith('heading-')) return setHeading(Number(name.slice(8)))
  if (name.startsWith('task-')) return setTaskState(name.slice(5) as TaskSign)
  return plain[name]
}
