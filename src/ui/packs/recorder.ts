/**
 * SpaceLink — recording sound. This holds the names and the ways in; what
 * records is fetched at the first press, and at the start only where something
 * was recorded before: a crash may have left it on this device.
 */
import { createElement, useEffect, useState } from 'react'

import { useAppStore } from '../../state/store'
import type { CommandSpec } from '../commands'
import { fetched } from '../lazy'
import type { Pack } from './types'

const RecorderSettings = fetched(null, () => import('../recorder/RecorderSettings'))
const RecorderBar = fetched(null, () => import('../recorder/RecorderBar'))

let loaded: typeof import('../recorder/record') | undefined
/** Mounts the bar; set by the background. */
let showBar = (): void => {}

async function record(): Promise<void> {
  try {
    loaded ??= await import('../recorder/record')
  } catch {
    useAppStore.getState().pushToast('The recorder could not be loaded. Check the connection and try again, or reload the app.', 'error')
    return
  }
  showBar()
  await loaded.record()
}

/** `RECORDED_KEY` of `recorder/record.ts`. */
function hasRecorded(): boolean {
  try {
    return localStorage.getItem('spacelink.recorded') !== null
  } catch {
    return false
  }
}

function Background() {
  const [shown, setShown] = useState(hasRecorded)
  useEffect(() => {
    showBar = () => setShown(true)
  }, [])
  return shown ? createElement(RecorderBar) : null
}

const commands = (): CommandSpec[] => [
  {
    id: 'recorder:record',
    title: 'Record sound',
    section: 'File',
    enabled: () => useAppStore.getState().adapter?.writable === true,
    run: record,
  },
  {
    id: 'recorder:stop',
    title: 'Stop and keep the recording',
    section: 'File',
    enabled: () => loaded?.isRecording() === true,
    run: () => loaded?.end(),
  },
]

export const recorder: Pack = {
  commands,
  useRibbon: () =>
    useAppStore((state) => state.settings.recordButton)
      ? [{ icon: 'microphone', label: 'Record sound', run: () => void record() }]
      : null,
  settings: [{ title: 'Recording', view: RecorderSettings }],
  background: Background,
}
