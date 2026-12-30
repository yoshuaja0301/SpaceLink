/** SpaceLink — the AI models a server asks: their section of the settings, on a server that knows them. */
import { Suspense, createElement, lazy } from 'react'

import { useAppStore } from '../../state/store'
import type { Pack } from './types'

const ModelSettings = lazy(() => import('../ModelSettings'))

export const models: Pack = {
  settings: [
    {
      title: 'AI models',
      useShown: () => useAppStore((state) => state.adapter?.models !== undefined),
      view: () => createElement(Suspense, { fallback: null }, createElement(ModelSettings)),
    },
  ],
}
