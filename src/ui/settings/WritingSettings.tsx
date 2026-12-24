/** SpaceLink — the settings of templates, of unique notes, and of what is left where text was taken out. */
import type { JSX } from 'react'
import { useId, useMemo } from 'react'

import { formatMoment } from '../../core/dates'
import { whyNoName } from '../../core/uniqueNote'
import { dirname, joinPath, useAppStore } from '../../state/store'
import type { Settings } from '../../types'
import { templatesIn } from '../templatesIn'
import { Row } from './parts'

type TemplateSetting = 'defaultTemplate' | 'dailyNoteTemplate' | 'uniqueNoteTemplate' | 'composerTemplate'

const TEMPLATES: readonly { setting: TemplateSetting; label: string; description: string }[] = [
  { setting: 'defaultTemplate', label: 'Template for new notes', description: 'What every new note starts with.' },
  { setting: 'dailyNoteTemplate', label: 'Template for daily notes', description: 'What the note of a day starts with.' },
  { setting: 'uniqueNoteTemplate', label: 'Template for unique notes', description: 'What a unique note starts with.' },
  {
    setting: 'composerTemplate',
    label: 'Template for text that becomes a note',
    description: '{{content}} is the text, {{fromTitle}} the note it was in and {{newTitle}} the new one.',
  },
]

const withoutExtension = (path: string): string => path.replace(/\.md$/i, '')

export function WritingSettings(): JSX.Element {
  const settings = useAppStore((state) => state.settings)
  const notes = useAppStore((state) => state.notes)
  const updateSettings = useAppStore((state) => state.updateSettings)
  const ids = useId()
  const id = (name: string): string => `${ids}-${name}`
  const now = new Date()

  const templates = useMemo(() => [...templatesIn(settings.templateFolder, notes).keys()].sort(), [settings.templateFolder, notes])
  const folders = useMemo(() => {
    const found = new Set<string>()
    for (const path of notes.keys()) for (let at = dirname(path); at !== ''; at = dirname(at)) found.add(at)
    return [...found].sort((a, b) => a.localeCompare(b))
  }, [notes])

  const wrong = whyNoName(settings.uniqueNoteFormat, now)
  const field = (setting: keyof Settings & ('templateFolder' | 'uniqueNoteFolder'), placeholder: string): JSX.Element => (
    <input
      id={id(setting)}
      className="input"
      type="text"
      list={id('folders')}
      placeholder={placeholder}
      value={settings[setting]}
      onChange={(event) => updateSettings({ [setting]: event.target.value })}
    />
  )
  const format = (setting: 'templateDateFormat' | 'templateTimeFormat' | 'uniqueNoteFormat'): JSX.Element => (
    <input
      id={id(setting)}
      className="input"
      type="text"
      spellCheck={false}
      value={settings[setting]}
      {...(setting === 'uniqueNoteFormat' && { 'aria-invalid': wrong !== null, 'aria-describedby': id('wrong') })}
      onChange={(event) => updateSettings({ [setting]: event.target.value })}
    />
  )

  return (
    <div className="writing-settings">
      <datalist id={id('folders')}>
        {folders.map((folder) => (
          <option key={folder} value={folder} />
        ))}
      </datalist>
      <Row
        label="Template folder"
        description="The notes in it are the templates. They can have {{title}}, {{date}}, {{time}} and {{date:D MMMM YYYY}}."
        htmlFor={id('templateFolder')}
      >
        {field('templateFolder', 'Vault root')}
      </Row>
      <Row
        label="Date in templates"
        description={`Today: ${formatMoment(settings.templateDateFormat, now)}`}
        htmlFor={id('templateDateFormat')}
      >
        {format('templateDateFormat')}
      </Row>
      <Row label="Time in templates" description={`Now: ${formatMoment(settings.templateTimeFormat, now)}`} htmlFor={id('templateTimeFormat')}>
        {format('templateTimeFormat')}
      </Row>
      {TEMPLATES.map(({ setting, label, description }) => {
        const written = settings[setting].trim()
        const value = templates.find((path) => path === written || withoutExtension(path) === written) ?? written
        const there = value === '' || notes.has(value) || notes.has(`${value}.md`)
        return (
          <Row key={setting} label={label} description={description} htmlFor={id(setting)}>
            <select id={id(setting)} className="select" value={value} onChange={(event) => updateSettings({ [setting]: event.target.value })}>
              <option value="">None</option>
              {/* It may be in another folder, or gone. It stays chosen until the reader says otherwise. */}
              {value !== '' && !templates.includes(value) && (
                <option value={value}>{there ? withoutExtension(value) : `${withoutExtension(value)} (not in this vault)`}</option>
              )}
              {templates.map((path) => (
                <option key={path} value={path}>
                  {withoutExtension(path)}
                </option>
              ))}
            </select>
          </Row>
        )
      })}
      <Row label="Folder for unique notes" description="Where a unique note is made." htmlFor={id('uniqueNoteFolder')}>
        {field('uniqueNoteFolder', 'Vault root')}
      </Row>
      <Row
        label="Name of unique notes"
        {...(wrong === null && {
          description: `The next one: ${joinPath(settings.uniqueNoteFolder, formatMoment(settings.uniqueNoteFormat, now))}`,
        })}
        htmlFor={id('uniqueNoteFormat')}
      >
        <div className="writing-format">
          {format('uniqueNoteFormat')}
          <p id={id('wrong')} className="writing-wrong" role="status">
            {wrong}
          </p>
        </div>
      </Row>
      <Row
        label="Where text was taken out"
        description="What stays in a note when a part of it moves to another."
        htmlFor={id('composerLeaves')}
      >
        <select
          id={id('composerLeaves')}
          className="select"
          value={settings.composerLeaves}
          onChange={(event) => updateSettings({ composerLeaves: event.target.value as Settings['composerLeaves'] })}
        >
          <option value="link">A link to it</option>
          <option value="embed">The other note, shown there</option>
          <option value="nothing">Nothing</option>
        </select>
      </Row>
    </div>
  )
}

export default WritingSettings
