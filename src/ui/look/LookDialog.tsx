/**
 * SpaceLink — a CSS file is looked at before it is used.
 *
 * What is used is the text that was shown here, not the file: that can change
 * while somebody reads it.
 */
import type { JSX } from 'react'
import { useId, useState } from 'react'
import { createPortal } from 'react-dom'

import { checkCss } from '../../core/ownCss'
import { useAppStore } from '../../state/store'
import type { LookRequest } from '../ask'
import { DiffView } from '../DiffView'
import { Modal } from '../Modal'
import type { OverlayProps } from '../Overlays'
import { nameOf, useAgreed, useCssOf } from './agreed'
import { tryLook } from './wear'
import '../../styles/look.css'

/** `detail` is a `LookRequest`. */
export function LookDialog({ detail, onClose }: OverlayProps): JSX.Element | null {
  const { path } = detail as LookRequest
  const aboutId = useId()
  const agreed = useAgreed()
  const isThere = useAppStore((state) => state.attachments.some((file) => file.path === path))
  const now = useCssOf(path)
  const [read, setRead] = useState<string | null>(null)
  // The first text that was read stays, until somebody asks for the newer one.
  const shown = read ?? now
  if (read === null && now !== null) setRead(now)

  const before = agreed?.path === path ? agreed.css : null
  const check = shown === null ? null : checkCss(shown)
  const isSame = before !== null && before === shown
  const canUse = check?.ok === true && !isSame

  const use = async (): Promise<void> => {
    if (shown === null) return
    const tried = await tryLook(path, shown)
    if ('kept' in tried && tried.kept) onClose()
  }

  const about = ((): string => {
    if (shown === null) return isThere ? 'Reading the file…' : `There is no file "${nameOf(path)}" that you can read.`
    if (check && !check.ok) return `This file cannot be used. ${check.why}`
    if (isSame) return 'This is the look you use now.'
    if (before !== null) return 'This is what was changed since you agreed to it. Your look stays as it was until you use the new one.'
    return 'This file can change how the whole app looks on this device. It cannot ask a website for anything.'
  })()

  // On the body, or it would open behind the settings it was asked for in.
  return createPortal(
    <Modal
      open
      title={nameOf(path)}
      width={760}
      describedBy={aboutId}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn look-button" onClick={onClose}>
            {canUse ? 'Cancel' : 'Close'}
          </button>
          {canUse && (
            <button type="button" className="btn btn-primary look-button" onClick={() => void use()}>
              {before === null ? 'Use it' : 'Use the new one'}
            </button>
          )}
        </>
      }
    >
      {/* Its class says that no look is worn while this stands here (`PLAIN` of `wear.ts`). */}
      <p className={check && !check.ok ? 'look-file look-note is-refused' : 'look-file look-note'} id={aboutId} role="status">
        {about}
      </p>
      {shown !== null && now !== null && now !== shown && (
        <p className="look-note" role="status">
          The file was changed while you were looking.{' '}
          <button type="button" className="btn look-button" onClick={() => setRead(now)}>
            Show it as it is now
          </button>
        </p>
      )}
      {shown !== null && (isSame ? null : <DiffView before={before} after={shown} label={before === null ? 'The text of the file' : 'What was changed'} />)}
    </Modal>,
    document.body,
  )
}

export default LookDialog
