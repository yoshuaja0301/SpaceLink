/**
 * The app's own prompt/confirm.
 *
 * Native `window.prompt` and `window.confirm` are blocked outright in sandboxed
 * frames and look nothing like the rest of the app, so every question the app
 * needs answered — renaming a note, confirming a delete — goes through the
 * store's `askText`/`askConfirm` and is rendered here.
 */
import type { JSX } from 'react'
import { useId, useRef, useState } from 'react'

import { useAppStore } from '../state/store'
import { Modal } from './Modal'

export function DialogHost(): JSX.Element | null {
  const dialog = useAppStore((state) => state.dialog)
  const resolveDialog = useAppStore((state) => state.resolveDialog)
  const [asked, setAsked] = useState<typeof dialog>(null)
  const [value, setValue] = useState('')
  /** Why the text was not taken. */
  const [no, setNo] = useState<string | null>(null)
  const fieldId = useId()
  /** The question whose text was selected to be typed over. */
  const selectedFor = useRef<typeof dialog>(null)

  // Reload the field whenever a new question opens. Before it is drawn, so that
  // the text is there to be selected when the field gets the focus.
  if (asked !== dialog) {
    setAsked(dialog)
    setValue(dialog?.kind === 'prompt' ? (dialog.initial ?? '') : '')
    setNo(null)
  }

  if (!dialog) return null

  const isPrompt = dialog.kind === 'prompt'
  const confirmLabel = dialog.confirmLabel ?? (isPrompt ? 'Rename' : 'OK')
  const disabled = isPrompt && value.trim() === ''

  const accept = (): void => {
    if (disabled) return
    const why = isPrompt ? (dialog.whyNot?.(value.trim()) ?? null) : null
    if (why !== null) return setNo(why)
    resolveDialog(isPrompt ? value.trim() : true)
  }

  return (
    // By its kind: a yes or no right after a prompt takes its field away, and the focus would go with that.
    <Modal key={dialog.kind} open title={dialog.title} onClose={() => resolveDialog(isPrompt ? null : false)} width={420}>
      <form
        className="dialog-form"
        onSubmit={(event) => {
          event.preventDefault()
          accept()
        }}
      >
        {dialog.message ? <p className="dialog-message">{dialog.message}</p> : null}

        {isPrompt ? (
          <label className="dialog-field" htmlFor={fieldId}>
            <span>{dialog.inputLabel ?? 'Name'}</span>
            <input
            id={fieldId}
            className="input dialog-input"
            value={value}
            autoFocus
            onFocus={(event) => {
              // Once: the field gets the focus again when one comes back from another program.
              if (selectedFor.current === dialog) return
              selectedFor.current = dialog
              event.target.select()
            }}
            aria-invalid={no !== null}
            onChange={(event) => {
              setValue(event.target.value)
              setNo(null)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation()
                resolveDialog(null)
              }
            }}
            />
          </label>
        ) : null}
        {no !== null && (
          <p className="dialog-why" role="alert">
            {no}
          </p>
        )}

        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={() => resolveDialog(isPrompt ? null : false)}>
            Cancel
          </button>
          <button
            type="submit"
            className={dialog.danger ? 'btn btn-danger' : 'btn btn-primary'}
            disabled={disabled}
            autoFocus={!isPrompt}
          >
            {confirmLabel}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export default DialogHost
