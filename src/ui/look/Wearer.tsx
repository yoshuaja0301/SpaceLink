/**
 * SpaceLink — the look agreed to for the open vault, for as long as that is open.
 *
 * What was agreed to is the text. A file that has changed since, by another
 * device or by an AI, changes nothing here: somebody has to look at it first.
 */
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'

import { checkCss } from '../../core/ownCss'
import { useAppStore, whenMoved } from '../../state/store'
import { lookAtCss } from '../ask'
import { turnLookOff } from '../packs/look'
import { mark, nameOf, readAgreed, storeLook, useCssOf } from './agreed'
import type { AgreedLook } from './agreed'
import { showBar, tryLook, wear } from './wear'

const say = (message: string, kind: 'info' | 'success' | 'error'): void => useAppStore.getState().pushToast(message, kind)

/** Change what is kept beside the text, which stays what was agreed to. */
const remember = (look: AgreedLook, change: Partial<AgreedLook>): void => void storeLook(JSON.stringify({ ...look, ...change }), false)

/** `raw`: what is stored for the open vault. `safe`: this window shows the plain look, whatever is stored. */
export function Wearer({ raw, safe }: { raw: string | null; safe: boolean }): null {
  const open = useAppStore((state) => state.listsOf.length > 0)
  const look = useMemo(() => readAgreed(raw), [raw])
  const css = look?.css
  // Again at every start: what this version uses may be less than what was agreed to in another.
  const check = useMemo(() => (css === undefined ? null : checkCss(css)), [css])
  const worn = check?.ok && !safe ? check.css : null
  const why = check && !check.ok ? check.why : null

  useLayoutEffect(() => {
    wear(worn)
    return () => wear(null)
  }, [worn])

  // Somebody who came for the plain look learns that it was the plain one all the time.
  const told = useRef(false)
  useEffect(() => {
    if (!safe || !open || look || told.current) return
    told.current = true
    say('You have no look of your own in this vault.', 'info')
  }, [safe, open, look])

  useEffect(() => {
    if (!look) return undefined
    if (safe) {
      return showBar('Your own look is off in this window.', [
        ['Turn it off for good', turnLookOff],
        ['Use it again', () => void tryLook(look.path, look.css).then((tried) => 'why' in tried && say(tried.why, 'error'))],
      ])
    }
    if (why !== null) {
      return showBar(`Your own look cannot be used any more. ${why}`, [
        ['Look at the file', () => lookAtCss({ path: look.path })],
        ['Turn it off for good', turnLookOff],
      ])
    }
    return undefined
  }, [look, safe, why])

  const now = useCssOf(look?.path ?? null)
  const news = look && worn !== null && now !== null && now !== look.css && mark(now) !== look.told ? mark(now) : null
  useEffect(() => {
    if (!look || news === null) return undefined
    const heard = (): void => remember(look, { told: news })
    return showBar(`"${nameOf(look.path)}" was changed. Your look stays as it was.`, [
      ['Look at it', () => (heard(), lookAtCss({ path: look.path }))],
      ['Close', heard],
    ])
  }, [look, news])

  // Renamed here, it is still the same file.
  useEffect(
    () =>
      look
        ? whenMoved((from, to) => {
            if (from === look.path) remember(look, { path: to })
          })
        : undefined,
    [look],
  )
  return null
}

export default Wearer
