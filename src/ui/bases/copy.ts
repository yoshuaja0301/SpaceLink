/** SpaceLink — copying from a base. */
import { copiedText } from '../../core/bases/exportView'
import type { BaseRow, PropertyId } from '../../core/bases/types'

/** Puts `text` on the clipboard. False when the browser does not let it. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // Only a page with https has that; a server at home often has none.
  }
  const before = document.activeElement
  const area = document.createElement('textarea')
  area.value = text
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.append(area)
  area.select()
  try {
    return document.execCommand?.('copy') ?? false
  } catch {
    return false
  } finally {
    area.remove()
    if (before instanceof HTMLElement) before.focus({ preventScroll: true })
  }
}

/** Cells as a spreadsheet takes them: a tab between two, and each row in one line. */
export const asCells = (rows: readonly BaseRow[], properties: readonly PropertyId[]): string =>
  rows.map((row) => properties.map((id) => copiedText(row, id).replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n')
