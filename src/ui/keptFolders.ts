/**
 * SpaceLink — the folders that are never sent to a service. A server knows them
 * by their names, so one that gets another name has to be put on the list anew.
 * It does so itself when a file of such a folder moves. Here it is asked to once
 * for the whole folder, and its owner is told.
 */
import { accessBy } from '../core/vault/access'
import { useAppStore } from '../state/store'
import type { ModelsSet, NotePath, VaultModels } from '../types'
import { askModels, learnModels, modelsState } from './useModels'

/** Whether a folder on the list holds a path back, as the server decides it. */
function holds(folder: NotePath): (path: NotePath) => boolean {
  const access = accessBy([{ folder: '', access: 'write' }, { folder, access: 'none' }], 'ai')
  return (path) => access(path) === 'none'
}

/** Those of the list that hold nothing back here, as there is no such folder or note. */
export const heldForNothing = (keep: readonly NotePath[], paths: readonly NotePath[]): NotePath[] => keep.filter((folder) => !paths.some(holds(folder)))

/** All that is held back: the list, and what an AI app may not see, which the server knows by its name as well. */
const heldBack = ({ keep, hidden, keepHidden }: ModelsSet): NotePath[] => [...keep, ...(keepHidden ? hidden : [])]

/** What has to be on the list as well once the folder `from` is called `to`. */
export function alsoKept(keep: readonly NotePath[], from: NotePath, to: NotePath): NotePath[] {
  const depth = from.split('/').length
  const inIt = keep.filter(holds(from)).map((folder) => [to, ...folder.split('/').slice(depth)].join('/'))
  // Moved out of a folder on the list, it would no longer be held back either.
  const all = keep.some((folder) => holds(folder)(from)) ? [to] : inIt
  return all.filter((path) => !keep.some((folder) => holds(folder)(path)))
}

/**
 * Before a folder gets another name or place, so that there is no moment at which
 * it could be sent. The old name stays: another vault of the server may have such a folder.
 */
export async function keepUnder(models: VaultModels, from: NotePath, to: NotePath): Promise<void> {
  const { pushToast } = useAppStore.getState()
  // Only its owner is told what is on the list, and nobody becomes that while a vault is open.
  if (modelsState(models)?.mayChange === false) return
  await askModels(models)
  const state = modelsState(models)
  if (!state?.mayChange) return
  const also = alsoKept(heldBack(state), from, to)
  if (also.length === 0) return
  const names = also.map((folder) => `"${folder}"`).join(', ')
  try {
    learnModels(models, await models.set({ keepAdd: also }))
    pushToast(`Never sent to a service either, as before the move: ${names}`, 'info')
  } catch {
    pushToast(`The server did not put ${names} on its list of folders that are never sent. Look at it under Settings, AI models.`, 'error')
  }
}
