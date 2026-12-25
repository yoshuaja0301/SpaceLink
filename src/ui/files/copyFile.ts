/** SpaceLink — a copy of a file, beside it and under the next free name. */
import { editProperty } from '../../core/markdown/frontmatter'
import { parseNote } from '../../core/markdown/parse'
import { readTask } from '../../core/tasks'
import { whyNotMake } from '../../core/vault/access'
import { extensionOf, isMarkdown } from '../../core/vault/paths'
import { documentAt } from '../../state/documents'
import { basename, dirname, fileName, joinPath, toFileText, useAppStore } from '../../state/store'
import type { NotePath } from '../../types'

const store = () => useAppStore.getState()

/**
 * `Plan 2.md` for `Plan.md`, and `Plan 3.md` for `Plan 2.md` when that is a copy
 * itself. Free in the whole vault, for a link names a file without its folder.
 */
export function copyName(path: NotePath, taken: Iterable<NotePath>): NotePath {
  const names = new Set([...taken].map((one) => fileName(one).toLowerCase()))
  const name = fileName(path)
  const extension = extensionOf(name) === '' ? '' : name.slice(name.lastIndexOf('.'))
  const stem = name.slice(0, name.length - extension.length)
  const isFree = (one: string): boolean => !names.has((one + extension).toLowerCase())
  const [, first = '', last = ''] = /^(.*\S) (\d{1,3})$/.exec(stem) ?? []
  const isCopy = first !== '' && !isFree(first)
  const base = isCopy ? first : stem
  let nth = isCopy ? Number(last) + 1 : 2
  while (!isFree(`${base} ${nth}`)) nth += 1
  return joinPath(dirname(path), `${base} ${nth}${extension}`)
}

/**
 * The text of a task without the claim an AI has on it, which then waits to be
 * done: with the id of the claim in two notes, the AI would report to either.
 * Null when it cannot be taken out.
 */
export function withoutClaim(text: string): string | null {
  const parsed = parseNote(text, 'Copy.md')
  const task = readTask({ path: 'Copy.md', name: 'Copy', content: text, lineEnding: '\n', mtime: 0, parsed })
  if (task === null || (parsed.frontmatter.claim ?? null) === null) return text
  let left = text
  const edits = [...(task.status === 'doing' ? [['status', 'todo'], ['claimed_by', undefined]] : []), ['claimed_until', undefined], ['claim', undefined]] as const
  for (const [key, value] of edits as readonly (readonly [string, string | undefined])[]) {
    const edited = editProperty(left, key, value)
    if (edited.refused !== undefined) return null
    left = edited.source
  }
  return left
}

async function copyText(path: NotePath, to: NotePath, text: string): Promise<NotePath | null> {
  if (!isMarkdown(path)) return store().createTextFile(to, text)
  const free = withoutClaim(text)
  if (free !== null) return store().createNote(to, free, { typed: false })
  store().pushToast('An AI app is doing this task, and its claim could not be taken out of a copy. Change the status first.', 'error')
  return null
}

async function copyBytes(path: NotePath, to: NotePath): Promise<NotePath | null> {
  const { vaultEpoch } = store()
  const data = await store().adapter!.readBinary(path)
  if (store().vaultEpoch !== vaultEpoch) return null
  return (await store().restoreAttachments([[to, data]])) === 1 ? to : null
}

/** The names that are taken, those in the vault that this window has not heard of included. */
async function freeCopyName(path: NotePath): Promise<NotePath> {
  const { adapter, notes, attachments } = store()
  const taken = [...notes.keys(), ...attachments.map((file) => file.path)]
  for (;;) {
    const to = copyName(path, taken)
    if (!(await adapter!.exists(to))) return to
    taken.push(to)
  }
}

/** Copy the file and open the copy. Its path; null when it was not made, which has been said. */
export async function copyFile(path: NotePath): Promise<NotePath | null> {
  const { adapter, vaultEpoch, notes, pushToast } = store()
  const refusal = adapter?.writable ? whyNotMake(adapter, copyName(path, [path]), isMarkdown(path) ? 'notes' : 'files') : 'This vault is read-only.'
  if (refusal !== null) {
    pushToast(refusal, 'error')
    return null
  }
  try {
    const to = await freeCopyName(path)
    if (store().vaultEpoch !== vaultEpoch) return null
    // What is typed and not saved yet is in the copy as well.
    const note = store().notes.get(path) ?? notes.get(path)
    const doc = documentAt(path)
    const text = note ? toFileText(note) : doc?.status === 'ready' ? doc.text : null
    const made = await (text === null ? copyBytes(path, to) : copyText(path, to, text))
    if (made !== null && store().vaultEpoch === vaultEpoch) store().openFile(made)
    return made
  } catch (error) {
    const why = error instanceof Error ? error.message : 'Check the connection and try again.'
    store().pushToast(`Could not copy "${isMarkdown(path) ? basename(path) : fileName(path)}". ${why}`, 'error')
    return null
  }
}
