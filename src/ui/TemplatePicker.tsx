/**
 * SpaceLink — choosing a template to put into the note, at the cursor.
 */
import { useEffect, useMemo } from 'react'
import type { JSX } from 'react'
import { isolateHistory } from '@codemirror/commands'
import type { EditorView } from '@codemirror/view'

import { bodyStart, joinProperties } from '../core/compose'
import { fillTemplate } from '../core/templates'
import { basename, dirname, useAppStore } from '../state/store'
import type { TemplateRequest } from './ask'
import { Chooser } from './Chooser'
import { editorOf } from './editor/activeEditor'
import { textChanges } from './editor/textChanges'
import type { OverlayProps } from './Overlays'
import { folderName, templatesIn } from './templatesIn'

/**
 * Put `template`, filled in, where the cursor is: over what is selected, as
 * anything typed goes. Its properties join those of the note. One step to undo.
 */
export function insertTemplate(view: EditorView, template: string, title: string): void {
  const { settings, pushToast } = useAppStore.getState()
  const { templateDateFormat: dateFormat, templateTimeFormat: timeFormat } = settings
  const filled = fillTemplate(template, { title, now: new Date(), dateFormat, timeFormat })
  const text = view.state.doc.toString()
  const { from, to } = view.state.selection.main
  // Text among the properties would spoil them.
  const start = bodyStart(text)
  const [cut, end] = [Math.max(from, start), Math.max(to, start)]
  const at = bodyStart(filled)
  const body = at === 0 ? filled : filled.slice(at).replace(/^[^\S\n]*\n/, '')
  const glue = cut === start && start > 0 && !text.slice(0, start).endsWith('\n') ? '\n' : ''
  const { text: next, lost } = joinProperties(text.slice(0, cut) + glue + body + text.slice(end), filled)
  view.dispatch({
    changes: textChanges(text, next),
    selection: { anchor: next.length - (text.length - end) },
    annotations: isolateHistory.of('full'),
    userEvent: 'input.template',
    scrollIntoView: true,
  })
  if (lost.length > 0) {
    const names = lost.map((key) => `"${key}"`).join(', ')
    pushToast(`Not added, as SpaceLink cannot write it here safely: ${names}.`, 'error')
  }
}

export function TemplatePicker({ detail, onClose }: OverlayProps): JSX.Element | null {
  const { paneId } = detail as TemplateRequest
  const notes = useAppStore((state) => state.notes)
  const folder = useAppStore((state) => state.settings.templateFolder)
  const path = useAppStore((state) => {
    const pane = state.panes.find((one) => one.id === paneId)
    return pane?.tabs.find((tab) => tab.id === pane.activeTabId)?.path ?? null
  })
  const found = useMemo(() => templatesIn(folder, notes), [folder, notes])
  const there = path !== null && editorOf(paneId) !== null
  useEffect(() => {
    if (!there) onClose()
  }, [there, onClose])
  if (!there) return null

  const start = folderName(folder)
  return (
    <Chooser
      title="Insert a template"
      placeholder="Find a template…"
      notes={found}
      place={(template) => dirname(template).slice(start === '' ? 0 : start.length + 1)}
      empty={
        <>
          <p>
            There are no templates yet. Put notes in the folder "{start}", or choose another folder in the settings.
          </p>
          <button
            type="button"
            className="btn"
            onClick={() => {
              onClose()
              window.dispatchEvent(new CustomEvent('spacelink:open-settings'))
            }}
          >
            Open the settings
          </button>
        </>
      }
      actions={[
        {
          label: 'Insert',
          keys: 'Enter',
          run: (template) => {
            const text = notes.get(template)?.content
            const view = editorOf(paneId)
            onClose()
            if (text !== undefined && view && !view.state.readOnly) {
              insertTemplate(view, text, basename(path))
              view.focus()
            }
          },
        },
      ]}
      onClose={onClose}
    />
  )
}

export default TemplatePicker
