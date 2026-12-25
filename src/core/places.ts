/**
 * SpaceLink — where a new note and an attached file go.
 *
 * The one rule for it, so that a button which asks whether a note may be made
 * asks about the folder it is then made in. In the app `folderOfNewNotes` and
 * `folderOfAttachments` (`state/store.ts`) call these with what is open.
 */
import type { NotePath, Settings } from '../types'
import { DEFAULT_ATTACHMENT_FOLDER } from './vault/attachments'
import { dirName, joinPath } from './vault/paths'

/** The folder of a new note. `beside` the file that is in front, and in the chosen folder when there is none. */
export function newNoteFolder(
  settings: Pick<Settings, 'newNoteFolder' | 'newNotePlace'>,
  beside: NotePath | null,
): string {
  return settings.newNotePlace === 'beside' && beside !== null ? dirName(beside) : settings.newNoteFolder
}

/**
 * The folder of a file that is put into `note`: the chosen folder, the one the
 * note is in, or a folder of the chosen name in the one the note is in.
 */
export function attachmentFolder(
  settings: Pick<Settings, 'attachmentFolder' | 'attachmentPlace'>,
  note: NotePath | null,
): string {
  // Empty is a real choice, the top of the vault. Settings saved before there was one have none.
  const chosen = settings.attachmentFolder ?? DEFAULT_ATTACHMENT_FOLDER
  if (note === null) return chosen
  if (settings.attachmentPlace === 'beside') return dirName(note)
  if (settings.attachmentPlace !== 'under') return chosen
  // As it is typed in the settings: with slashes around it, too.
  return joinPath(dirName(note), chosen.trim().replace(/^\/+|\/+$/g, ''))
}
