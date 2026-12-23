/**
 * SpaceLink — cards that are where they were put before the note is saved.
 *
 * A card moves at once. Until the vault says so too, its place is kept here,
 * and forgotten as soon as the notes agree, or somebody else has moved it on,
 * or the change was refused: then it is back where the note says it is.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { NotePath } from '../../../types'

interface Move {
  to: string
  /** Where it was on the way here. The notes may still say any of these. */
  through: readonly string[]
  nth: number
  saved: boolean
}

/** How long a saved move waits for the view to be worked out again before the notes are believed. */
const PATIENCE = 3_000

export interface Moves {
  /** Where a card is shown, when that is not where its note says. */
  moved: ReadonlyMap<NotePath, string>
  /** Shows a card at `to` while `work` saves it. Gives what `work` gave. */
  move(path: NotePath, to: string, work: () => Promise<boolean>): Promise<boolean>
}

/** `places`: where each card is by the notes. */
export function useMoves(places: ReadonlyMap<NotePath, string>): Moves {
  const [moves, setMoves] = useState<ReadonlyMap<NotePath, Move>>(new Map())
  const count = useRef(0)
  const latest = useRef(places)
  latest.current = places
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  useEffect(() => {
    const running = timers.current
    return () => running.forEach(clearTimeout)
  }, [])

  const moved = useMemo(() => {
    const shown = new Map<NotePath, string>()
    for (const [path, { to, through, saved }] of moves) {
      const place = places.get(path)
      if (place !== undefined && place !== to && (through.includes(place) || !saved)) shown.set(path, to)
    }
    return shown
  }, [moves, places])

  const forget = useCallback((path: NotePath, nth: number): void => {
    setMoves((now) => {
      if (now.get(path)?.nth !== nth) return now
      const next = new Map(now)
      next.delete(path)
      return next
    })
  }, [])

  // The notes agree, so they are believed again: a change taken back at once would be hidden otherwise.
  useEffect(() => {
    for (const [path, { to, saved, nth }] of moves) if (saved && places.get(path) === to) forget(path, nth)
  }, [moves, places, forget])

  const move = useCallback(
    async (path: NotePath, to: string, work: () => Promise<boolean>): Promise<boolean> => {
      const nth = (count.current += 1)
      setMoves((now) => {
        const before = now.get(path)
        const place = latest.current.get(path)
        const through = [...(before ? [...before.through, before.to] : []), ...(place === undefined ? [] : [place])]
        return new Map(now).set(path, { to, through, nth, saved: false })
      })
      let done = false
      try {
        done = await work()
      } finally {
        if (!done) forget(path, nth)
      }
      if (!done) return false
      setMoves((now) => {
        const mine = now.get(path)
        return mine?.nth === nth ? new Map(now).set(path, { ...mine, saved: true }) : now
      })
      const timer = setTimeout(() => {
        timers.current.delete(timer)
        forget(path, nth)
      }, PATIENCE)
      timers.current.add(timer)
      return true
    },
    [forget],
  )

  return { moved, move }
}
