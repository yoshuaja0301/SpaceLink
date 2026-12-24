/**
 * SpaceLink — search by meaning: its section of the settings, on a server that
 * knows it. What it adds to the search and to the backlinks is drawn there.
 */
import { Suspense, createElement, lazy } from 'react'

import { useAppStore } from '../../state/store'
import type { Pack } from './types'

const MeaningSettings = lazy(async () => ({ default: (await import('../meaningParts')).MeaningSettings }))

export const meaning: Pack = {
  settings: [
    {
      title: 'Search by meaning',
      useShown: () => useAppStore((state) => state.adapter?.meaning !== undefined),
      view: () => createElement(Suspense, { fallback: null }, createElement(MeaningSettings)),
    },
  ],
}
