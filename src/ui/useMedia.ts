/** SpaceLink — whether a media query holds, now and when it changes. */
import { useEffect, useState } from 'react'

export function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia?.(query)?.matches === true)
  useEffect(() => {
    const media = window.matchMedia?.(query)
    if (!media) return undefined
    const look = (): void => setMatches(media.matches)
    look()
    media.addEventListener?.('change', look)
    return () => media.removeEventListener?.('change', look)
  }, [query])
  return matches
}
