/**
 * SpaceLink — what the guardian found last. Part of the first download for the
 * dot in the ribbon, so it holds nothing else: the rules and the runner that
 * fills it (`useGuardian.ts`) are fetched once the browser has time.
 */
import { create } from 'zustand'

import type { Report } from '../core/guardian'

export interface ReviewState {
  /** Null until the notes have been looked at once. */
  report: Report | null
  /** When that look was done. */
  at: number
  /** Why the last look could not be finished. */
  failed: string | null
  /** Whether something is there that the person has not been shown on this device. */
  isNew: boolean
}

export const NOT_LOOKED: ReviewState = { report: null, at: 0, failed: null, isNew: false }

export const useReview = create<ReviewState>(() => NOT_LOOKED)
