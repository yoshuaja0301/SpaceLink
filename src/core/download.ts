/** Trigger a browser download of a text. Returns false when the browser refuses. */
export function downloadFile(fileName: string, content: string, mime: string): boolean {
  return downloadBlob(fileName, new Blob([content], { type: `${mime};charset=utf-8` }))
}

/** The same for what is no text. */
export function downloadBlob(fileName: string, blob: Blob): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return false
  }
  let url = ''
  try {
    url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = fileName
    anchor.rel = 'noopener'
    anchor.style.display = 'none'
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
  } catch {
    // Blob URLs can be refused outright (sandboxed frames, hardened browsers).
    return false
  } finally {
    // Revoking synchronously can cancel the download in some browsers, so it
    // waits a tick — and the check for the method belongs on the tick that
    // calls it, not on the one that schedules it.
    if (url) {
      setTimeout(() => {
        if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url)
      }, 0)
    }
  }
  return true
}
