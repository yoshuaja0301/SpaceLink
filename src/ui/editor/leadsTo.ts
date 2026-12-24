/**
 * SpaceLink — where a link that is clicked in the editor leads. The reading view
 * is asked, so that both open the same address: it undoes escapes and entities,
 * and writes a space or a letter as an address has to have it.
 */
import { plainAddress } from '../../core/graph/paths'
import { isInternalUrl } from '../../core/markdown/parse'
import { renderInline } from '../../core/markdown/render'

/**
 * The address on the web, or in the app, that `[…](address)` leads to; null when
 * it leads to something in the vault. Empty when the reading view makes no link
 * of it, as of `javascript:`. `address` is as it was typed, with its `<…>`.
 */
export function leadsTo(address: string): string | null {
  const box = document.createElement('template')
  box.innerHTML = renderInline(`[x](${address})`)
  // Without a link it is text, in which an address may have become another link.
  const link = [...box.content.querySelectorAll('a')].find((one) => one.textContent === 'x')
  if (link) return link.dataset.app ?? (link.classList.contains('external-link') ? (link.getAttribute('href') ?? '') : null)
  // A name with a space in it is no link there, but it is one here. The text has it as it is meant.
  const meant = (box.content.textContent ?? '').slice('[x]('.length, -1)
  return isInternalUrl(meant) && isInternalUrl(plainAddress(address)) ? null : ''
}
