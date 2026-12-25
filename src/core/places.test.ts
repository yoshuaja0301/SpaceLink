import { describe, expect, it } from 'vitest'

import type { Settings } from '../types'
import { attachmentFolder, newNoteFolder } from './places'

const notes = (newNotePlace: Settings['newNotePlace'], folder = 'Inbox') => ({ newNotePlace, newNoteFolder: folder })
const files = (attachmentPlace: Settings['attachmentPlace'], folder = 'attachments') => ({ attachmentPlace, attachmentFolder: folder })

describe('the place of a new note', () => {
  it('is the chosen folder, whatever is open', () => {
    expect(newNoteFolder(notes('folder'), 'Work/Plan.md')).toBe('Inbox')
    expect(newNoteFolder(notes('folder', ''), 'Work/Plan.md')).toBe('')
  })

  it('is the folder of the open file when it goes beside it', () => {
    expect(newNoteFolder(notes('beside'), 'Work/2026/Plan.md')).toBe('Work/2026')
    expect(newNoteFolder(notes('beside'), 'Plan.md')).toBe('')
  })

  it('is the chosen folder when nothing is open', () => {
    expect(newNoteFolder(notes('beside'), null)).toBe('Inbox')
  })

  it('stays the chosen folder with a value from another version', () => {
    expect(newNoteFolder({ newNoteFolder: 'Inbox', newNotePlace: 'elsewhere' as 'folder' }, 'Work/Plan.md')).toBe('Inbox')
  })
})

describe('the place of an attachment', () => {
  it('is the chosen folder, whatever note it is put into', () => {
    expect(attachmentFolder(files('folder'), 'Work/Plan.md')).toBe('attachments')
    expect(attachmentFolder(files('folder', ''), 'Work/Plan.md')).toBe('')
    expect(attachmentFolder({ attachmentPlace: 'folder' } as Settings, 'Work/Plan.md')).toBe('attachments')
  })

  it('is the folder of the note', () => {
    expect(attachmentFolder(files('beside'), 'Work/Plan.md')).toBe('Work')
    expect(attachmentFolder(files('beside'), 'Plan.md')).toBe('')
  })

  it('is a folder of that name under the folder of the note', () => {
    expect(attachmentFolder(files('under'), 'Work/Plan.md')).toBe('Work/attachments')
    expect(attachmentFolder(files('under', '/files/pictures/ '), 'Work/Plan.md')).toBe('Work/files/pictures')
    expect(attachmentFolder(files('under'), 'Plan.md')).toBe('attachments')
    expect(attachmentFolder(files('under', ''), 'Work/Plan.md')).toBe('Work')
    expect(attachmentFolder(files('under', ''), 'Plan.md')).toBe('')
  })

  it('is the chosen folder for a file that is put into no note', () => {
    expect(attachmentFolder(files('beside'), null)).toBe('attachments')
    expect(attachmentFolder(files('under'), null)).toBe('attachments')
  })
})
