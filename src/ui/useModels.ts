/**
 * SpaceLink — the AI models of the open vault's server: what it last said of
 * them. As with search by meaning, one that is out of reach says nothing.
 */
import { useEffect, useSyncExternalStore } from 'react'

import type { ModelsRefusal, ModelsState, VaultModels } from '../types'

/** How long what the server said is good enough while the app is in front, in ms. */
export const FRESH_MS = 60_000

interface Known {
  /** null: the server does not know models. undefined: it has not said yet. */
  state: ModelsState | null | undefined
  at: number
  /** The question on its way. One that is not in here any more was overtaken, and its answer is not taken. */
  asking: Promise<boolean> | null
}

const known = new WeakMap<VaultModels, Known>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

function knownOf(models: VaultModels): Known {
  let now = known.get(models)
  if (!now) known.set(models, (now = { state: undefined, at: -Infinity, asking: null }))
  return now
}

function learn(models: VaultModels, state: ModelsState | null): void {
  Object.assign(knownOf(models), { state, at: Date.now() })
  for (const listener of [...listeners]) listener()
}

/**
 * Ask the server, unless it was asked less than `fresh` ms ago. Never fails:
 * what it said last holds until it says more. False: it did not answer.
 */
export function askModels(models: VaultModels, fresh = 0): Promise<boolean> {
  const now = knownOf(models)
  if (now.asking) return now.asking
  if (Date.now() - now.at < fresh) return Promise.resolve(now.state !== undefined)
  const asking: Promise<boolean> = models
    .state()
    .then(
      (state) => {
        if (now.asking === asking) learn(models, state)
        return true
      },
      () => {
        // Asked in vain counts as well: nothing that is drawn anew asks a server that is away again and again.
        now.at = Date.now()
        return false
      },
    )
    .finally(() => {
      if (now.asking === asking) now.asking = null
    })
  now.asking = asking
  return asking
}

/** What a change of the settings gave back, so that everybody who shows it knows. */
export function learnModels(models: VaultModels, state: ModelsState): void {
  // What is still on its way was said before this, or may have been.
  knownOf(models).asking = null
  learn(models, state)
}

/** What the server last said, for whoever draws nothing. */
export const modelsState = (models: VaultModels | undefined): ModelsState | null | undefined =>
  models ? knownOf(models).state : undefined

/** What the server last said; undefined until it has, and null when it does not know models. */
export function useModelsState(models: VaultModels | undefined): ModelsState | null | undefined {
  return useSyncExternalStore(subscribe, () => modelsState(models))
}

/** The same, asked again when this comes on the screen, when the window comes to the front, and when the server is back. */
export function useAskedModels(models: VaultModels | undefined): ModelsState | null | undefined {
  useEffect(() => {
    if (!models) return undefined
    const look = (): void => void (document.visibilityState !== 'hidden' && askModels(models, FRESH_MS))
    look()
    window.addEventListener('focus', look)
    document.addEventListener('visibilitychange', look)
    // Whatever was said before it was away may not hold any more.
    const stop = models.watch?.(() => void askModels(models))
    return () => {
      window.removeEventListener('focus', look)
      document.removeEventListener('visibilitychange', look)
      stop?.()
    }
  }, [models])
  return useModelsState(models)
}

/** What the server said no to; null for any other error, such as a server out of reach. */
export function refusalOf(error: unknown): ModelsRefusal | null {
  return error instanceof Error && typeof (error as Partial<ModelsRefusal>).status === 'number' ? (error as ModelsRefusal) : null
}

/* ---- the settings ---------------------------------------------------------- */

/** Set when somebody comes to the settings for this: they are long, and it is not at the top. */
let wanted = false

/** Open the settings where the models are. */
export function openModelSettings(): void {
  wanted = true
  window.dispatchEvent(new CustomEvent('spacelink:open-settings'))
}

/** Whether the settings were opened for this. Asked once. */
export function takeWanted(): boolean {
  const was = wanted
  wanted = false
  return was
}
