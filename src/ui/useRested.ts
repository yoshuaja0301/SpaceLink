import { useEffect, useState } from 'react'

/** How long nothing must be typed before what is slow to work out follows, in ms. */
const REST_MS = 250

/** `value` as it was when nothing had changed for a moment. For another `key` it is the new one at once. */
export function useRested<T>(value: T, key: unknown): T {
  const [rested, setRested] = useState({ value, key })
  useEffect(() => {
    const timer = setTimeout(() => setRested({ value, key }), REST_MS)
    return () => clearTimeout(timer)
  }, [value, key])
  return rested.key === key ? rested.value : value
}
