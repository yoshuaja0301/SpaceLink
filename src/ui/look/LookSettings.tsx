/** SpaceLink — the settings for a look of your own: a CSS file of the vault, on this device. */
import type { JSX } from 'react'
import { useId, useMemo, useState } from 'react'

import { useAppStore } from '../../state/store'
import { lookAtCss } from '../ask'
import { turnLookOff } from '../packs/look'
import { Row } from '../settings/parts'
import { isCss, nameOf, readCss, useAgreed, useCssOf } from './agreed'
import { tryLook } from './wear'
import '../../styles/look.css'

export function LookSettings(): JSX.Element {
  const choiceId = useId()
  const isOpen = useAppStore((state) => state.listsOf.length > 0)
  const attachments = useAppStore((state) => state.attachments)
  const files = useMemo(
    () => attachments.filter(isCss).map((file) => file.path).sort((a, b) => a.localeCompare(b)),
    [attachments],
  )
  const agreed = useAgreed()
  const [chosen, setChosen] = useState<string | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  const now = useCssOf(agreed?.path ?? null)

  const wanted = [chosen, agreed?.path].find((path) => path != null && files.includes(path)) ?? files[0]
  const isUsed = agreed !== null && wanted === agreed.path && (now === null || now === agreed.css)

  const use = async (): Promise<void> => {
    if (wanted === undefined) return
    const { vaultEpoch } = useAppStore.getState()
    setRefused(null)
    try {
      const text = await readCss(wanted)
      if (useAppStore.getState().vaultEpoch !== vaultEpoch) return
      const tried = await tryLook(wanted, text)
      if ('why' in tried) setRefused(tried.why)
    } catch (error) {
      setRefused(`"${nameOf(wanted)}" could not be read. ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const state = ((): string | null => {
    if (!agreed) return null
    const name = nameOf(agreed.path)
    if (!files.includes(agreed.path)) return `Your look comes from "${name}". The file is not there any more. The look is kept.`
    if (now !== null && now !== agreed.css) return `"${name}" was changed. Your look stays as it was.`
    return `Your look comes from "${name}".`
  })()

  return (
    <div className="look-settings">
      <Row
        label="Use a CSS file from this vault"
        description="It changes how the app looks, on this device and in this vault only. When the file changes, your look stays until you agree to the new one. Where you decide about something, the app has its plain look."
        {...(files.length > 0 ? { htmlFor: choiceId } : {})}
      >
        {files.length > 0 ? (
          <select
            id={choiceId}
            className="select look-choice"
            value={wanted}
            onChange={(event) => {
              setChosen(event.target.value)
              setRefused(null)
            }}
          >
            {files.map((path) => (
              <option key={path} value={path}>
                {path}
              </option>
            ))}
          </select>
        ) : (
          <span className="look-none">{isOpen ? 'This vault has no .css file yet.' : 'No vault is open.'}</span>
        )}
      </Row>
      <div className="look-state">
        <p className={refused === null ? 'look-note' : 'look-note is-refused'} role="status">
          {refused ?? state}
        </p>
        <div className="look-buttons">
          {wanted !== undefined && (
            <button type="button" className="btn look-button" onClick={() => lookAtCss({ path: wanted })}>
              Look at it
            </button>
          )}
          {wanted !== undefined && !isUsed && (
            <button type="button" className="btn btn-primary look-button" onClick={() => void use()}>
              Use it
            </button>
          )}
          {agreed && (
            <button type="button" className="btn look-button" onClick={turnLookOff}>
              Turn it off
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

export default LookSettings
