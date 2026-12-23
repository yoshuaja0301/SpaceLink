/**
 * SpaceLink — a file that is neither a note, a base nor a canvas: what it is
 * called, how large it is, and a way to have it.
 */
import type { JSX } from 'react'
import { useState } from 'react'

import { plainName, reasonOf, useAppStore } from '../state/store'
import type { NotePath } from '../types'

const UNITS = ['bytes', 'KB', 'MB', 'GB']

/** `1,234` as `1.2 KB`. */
export function sizeText(bytes: number): string {
  let [size, unit] = [bytes, 0]
  // Rounded first: 1,048,575 bytes are 1 MB, and not 1,024 KB.
  while (unit < UNITS.length - 1 && Math.round(size * 10) / 10 >= 1024) {
    size /= 1024
    unit += 1
  }
  if (unit === 0) return `${bytes.toLocaleString()} ${bytes === 1 ? 'byte' : 'bytes'}`
  return `${(Math.round(size * 10) / 10).toLocaleString()} ${UNITS[unit]}`
}

/** Give `blob` to the browser to keep under `name`. False when it cannot. */
function giveFile(name: string, blob: Blob): boolean {
  let url = ''
  try {
    // Without its own type: a browser that opens a download instead of keeping
    // it must not run an HTML file at the address of the app.
    url = URL.createObjectURL(new Blob([blob], { type: 'application/octet-stream' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = name
    anchor.rel = 'noopener'
    anchor.click()
    return true
  } catch {
    return false
  } finally {
    // Let go of late: some browsers fetch it only after the click is over.
    if (url) setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }
}

export async function downloadVaultFile(path: NotePath): Promise<void> {
  const { adapter, pushToast } = useAppStore.getState()
  if (!adapter) return
  const name = plainName(path)
  let blob: Blob
  try {
    blob = await adapter.readBinary(path)
  } catch (error) {
    pushToast(`Could not download "${name}": ${reasonOf(error, adapter, 'open')}`, 'error')
    return
  }
  if (!giveFile(name, blob)) pushToast('Downloads are not available in this browser', 'error')
}

export function FileView({ path }: { path: NotePath }): JSX.Element {
  const file = useAppStore((state) => state.attachments.find((entry) => entry.path === path))
  const [busy, setBusy] = useState(false)
  const name = plainName(path)

  if (!file) {
    return (
      <div className="file-message" role="status">
        <h2>“{name}” is not in this vault any more</h2>
      </div>
    )
  }
  return (
    <div className="file-message">
      <h2>{name}</h2>
      <p>{sizeText(file.size)}</p>
      <button
        type="button"
        className="btn btn-primary"
        disabled={busy}
        onClick={() => {
          setBusy(true)
          void downloadVaultFile(path).finally(() => setBusy(false))
        }}
      >
        Download
      </button>
    </div>
  )
}

export default FileView
